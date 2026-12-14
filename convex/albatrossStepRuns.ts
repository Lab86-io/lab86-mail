import { type ObjectType, v } from 'convex/values';
import { conductorMayMove } from '../lib/albatross/conductor-quiet';
import {
  appendRunMessage,
  cleanChecklist,
  cleanHandoffItems,
  cleanUnsure,
} from '../lib/albatross/goal-run-contract';
import { cleanGoalUpdate, goalContractWatch, mergeGoalContract } from '../lib/albatross/goal-runs';
import { applyRunLogOps, closeRunLog, RUN_LIVE_TEXT_MAX } from '../lib/albatross/run-live';
import { shapePlans } from '../lib/albatross/shape-policy';
import { CHAT_ANSWER_PREFIX } from '../lib/albatross/thread-contract';
import { isTerminalWork } from '../lib/albatross/work-lifecycle';
import { classifyOpsError } from '../lib/ops/health';
import { truncateText } from '../lib/shared/text';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { internalAction, internalMutation, internalQuery, mutation, query } from './_generated/server';
import {
  checklistItemValidator,
  handoffItemValidator,
  runArtifactKindValidator,
  runFileReviewsValidator,
  runMessageValidator,
} from './goalRunSchema';
import { fanOutInternalPost, now, requireInternalSecret } from './lib';
import { recordOpsHealth } from './opsHealth';
import { recordRunLatency } from './speedRollups';

// Step runs. The agent works one plan step as far as it can and stops with
// one next action for the user: approve a draft, sign in on a page, answer a
// question, or do an offline step. One row is both the job (a renewable lease
// and an attempt count, as for brief jobs) and the handoff record that the
// web, iOS, and macOS clients read.
//
// The run itself executes in the app (lib/albatross/step-runner.ts), because
// it needs the tool registry, the model gateway, and the shared browser.
// Convex owns the queue: enqueue, claim with a token, heartbeat, settle.

/** A renewable ownership lease, never a run deadline (the run meter owns that). */
export const STEP_RUN_LEASE_MS = 120_000;
/**
 * A running row is not due until this much later. The lease lives in
 * albatrossStepRunLive, so a heartbeat does not write the run row, and a time
 * budget ends long before this.
 */
export const STEP_RUN_HORIZON_MS = 6 * 60 * 60_000;
/** A lost lease (a deploy, a crash) gets one more attempt; then the run fails. */
export const STEP_RUN_MAX_ATTEMPTS = 2;
const LOG_MAX = 30;
const ARTIFACT_MAX = 20;
/**
 * Runs that work at once for one user (docs/albatross-threads.md, owner
 * decision 1). A run past this waits as "Starts soon" and starts when a slot
 * frees. USER_OPEN_MAX bounds the runs that wait, as a guard.
 */
export const USER_RUNNING_MAX = 10;
export const USER_OPEN_MAX = 30;
/** A run that waits for a slot tries again after this. */
const WAIT_RETRY_MS = 20_000;
/** Automatic runs (the Brief, the conductor) open at most this many at once. */
const AUTO_ACTIVE_MAX = 1;
/** A handoff older than this leaves the Brief list; the Work page keeps it. */
export const HANDOFF_VISIBLE_MS = 14 * 24 * 60 * 60_000;

const callerArgs = {
  internalSecret: v.optional(v.string()),
  userId: v.optional(v.string()),
};

async function resolveUserId(
  ctx: QueryCtx | MutationCtx,
  args: { internalSecret?: string; userId?: string },
): Promise<string> {
  if (args.internalSecret) {
    requireInternalSecret(args.internalSecret);
    if (!args.userId) throw new Error('userId required with internal secret.');
    return args.userId;
  }
  const identity = await ctx.auth.getUserIdentity();
  if (!identity?.subject) throw new Error('Not authenticated');
  return identity.subject;
}

const triggerValidator = v.union(
  v.literal('user'),
  v.literal('brief'),
  v.literal('conductor'),
  v.literal('resume'),
);

const outcomeValidator = v.union(
  v.literal('done'),
  v.literal('ready_for_you'),
  v.literal('your_turn'),
  v.literal('needs_answer'),
  v.literal('stopped'),
);

/** The handoff's blanks: trimmed, short, unique, at most six. */
export function cleanBlanks(blanks: readonly string[] | undefined): string[] {
  const out: string[] = [];
  for (const blank of blanks || []) {
    const name = truncateText(blank.replace(/\s+/g, ' ').trim(), 40);
    if (name && !out.some((other) => other.toLowerCase() === name.toLowerCase())) out.push(name);
    if (out.length === 6) break;
  }
  return out;
}

const nextValidator = v.object({
  kind: v.union(
    v.literal('review_draft'),
    v.literal('review_document'),
    v.literal('approve'),
    v.literal('sign_in'),
    v.literal('finish_on_page'),
    v.literal('answer'),
    v.literal('do_offline'),
    v.literal('review'),
    v.literal('continue'),
    v.literal('allow_secure'),
  ),
  label: v.string(),
  detail: v.string(),
  blanks: v.optional(v.array(v.string())),
  doneLabel: v.optional(v.string()),
  allow: v.optional(
    v.object({
      itemId: v.string(),
      kind: v.union(
        v.literal('sign_in'),
        v.literal('id_number'),
        v.literal('date_of_birth'),
        v.literal('api_key'),
      ),
      itemLabel: v.string(),
      fieldLabels: v.array(v.string()),
      site: v.string(),
      host: v.string(),
    }),
  ),
  saveSignIn: v.optional(v.object({ site: v.string() })),
  target: v.optional(
    v.object({
      kind: v.union(
        v.literal('draft'),
        v.literal('document'),
        v.literal('approval'),
        v.literal('session'),
        v.literal('question'),
        v.literal('url'),
        v.literal('card'),
        v.literal('event'),
        v.literal('secure'),
      ),
      id: v.optional(v.string()),
      url: v.optional(v.string()),
      accountId: v.optional(v.string()),
    }),
  ),
});

const artifactValidator = v.object({
  kind: runArtifactKindValidator,
  id: v.optional(v.string()),
  title: v.string(),
  url: v.optional(v.string()),
  accountId: v.optional(v.string()),
});

const budgetValidator = v.object({
  timeMs: v.number(),
  costUsd: v.number(),
  inputTokens: v.number(),
  outputTokens: v.number(),
  calls: v.number(),
  exhausted: v.optional(v.union(v.literal('time'), v.literal('cost'))),
});

type RunDoc = Doc<'albatrossStepRuns'>;

/**
 * What every client reads. The lease token, the attempt count, and the cost
 * stay on the server; the client gets the state, the log, and the handoff.
 */
export function stepRunView(run: RunDoc) {
  return {
    id: String(run._id),
    workId: run.workId,
    stepKey: run.stepKey,
    stepIdentity: run.stepIdentity,
    stepTitle: run.stepTitle,
    state: run.state,
    trigger: run.trigger,
    outcome: run.outcome ?? null,
    summary: run.summary ?? null,
    log: run.log.map(({ at, text }) => ({ at, text })),
    next: run.next
      ? {
          kind: run.next.kind,
          label: run.next.label,
          detail: run.next.detail,
          blanks: run.next.blanks ?? [],
          doneLabel: run.next.doneLabel ?? null,
          target: run.next.target ?? null,
          allow: run.next.allow ?? null,
          saveSignIn: run.next.saveSignIn ?? null,
          allowAnswer: run.next.allowAnswer ?? null,
        }
      : null,
    artifacts: run.artifacts,
    // Goal runs (docs/albatross-goal-runs.md). Old rows read as empty.
    goal: run.goal ?? false,
    messages: run.messages ?? [],
    checklist: run.checklist ?? [],
    items: run.items ?? [],
    unsure: run.unsure ?? [],
    browserSessionId: run.browserSessionId ?? null,
    parentRunId: run.parentRunId ? String(run.parentRunId) : null,
    // The user's own notes to the run, with read times, for their receipts (T7, T9).
    notes: (run.steer || []).map((note) => ({
      id: note.id ?? null,
      at: note.at,
      text: note.text,
      readAt: note.readAt ?? null,
    })),
    stoppedBy: run.budget?.exhausted ?? null,
    error: run.error ?? null,
    createdAt: run.createdAt,
    // When the run began work: a redirect note was read then (T8).
    startedAt: run.startedAt ?? null,
    ...(run.firstVisibleAt ? { firstVisibleAt: run.firstVisibleAt } : {}),
    updatedAt: run.updatedAt,
    finishedAt: run.finishedAt ?? null,
  };
}
export type StepRunView = ReturnType<typeof stepRunView>;

/** The newest run of each step, newest first. */
export function latestRunPerStep(rows: readonly RunDoc[]): RunDoc[] {
  const seen = new Set<string>();
  const latest: RunDoc[] = [];
  for (const row of [...rows].sort((a, b) => b.createdAt - a.createdAt)) {
    if (seen.has(row.stepKey)) continue;
    seen.add(row.stepKey);
    latest.push(row);
  }
  return latest;
}

/**
 * The failure alarm and the latency rows of a run that ended. `firstVisibleAt`
 * comes from the runner when the run has it; the row reads the first log line
 * if not. A run that the user stopped does not come here.
 */
async function recordRunEnd(ctx: MutationCtx, run: RunDoc, ok: boolean, at: number, error?: string) {
  await recordOpsHealth(ctx, {
    kind: 'run',
    ok,
    ...(ok ? {} : { errorClass: classifyOpsError(error) }),
    at,
  });
  await recordRunLatency(ctx, {
    createdAt: run.createdAt,
    ...(run.startedAt === undefined ? {} : { startedAt: run.startedAt }),
    finishedAt: at,
    log: run.log,
    firstVisibleAt: (run as { firstVisibleAt?: unknown }).firstVisibleAt,
    logLimit: LOG_MAX,
  });
}

async function workRow(ctx: QueryCtx | MutationCtx, userId: string, workId: string) {
  const id = ctx.db.normalizeId('albatrossIntents', workId);
  const work = id ? await ctx.db.get(id) : null;
  return work && work.userId === userId ? work : null;
}

async function activeRuns(ctx: QueryCtx | MutationCtx, userId: string) {
  return ctx.db
    .query('albatrossStepRuns')
    .withIndex('by_user_active', (q) => q.eq('userId', userId).eq('active', true))
    .take(USER_OPEN_MAX + 10);
}

/** The oldest run that waits for a slot, so a run that ends lets it start at once. */
async function startNextWaiting(ctx: MutationCtx, userId: string) {
  const open = await activeRuns(ctx, userId);
  if (open.filter((row) => row.state === 'running').length >= USER_RUNNING_MAX) return;
  const waiting = open
    .filter((row) => row.state === 'queued' && row.attempts === 0)
    .sort((a, b) => a.createdAt - b.createdAt)[0];
  if (!waiting) return;
  await ctx.db.patch(waiting._id, { availableAt: now() });
  await ctx.scheduler.runAfter(0, internal.albatrossStepRuns.deliver, { ids: [waiting._id] });
}

/** Steer notes that a run did not read, for the next run of the same step. */
function unreadNotes(
  run: { steer?: Array<{ at: number; text: string; readAt?: number; id?: string }> } | null,
) {
  return (run?.steer || [])
    .filter((note) => !note.readAt)
    .map(({ at, text, id }) => ({ at, text, ...(id ? { id } : {}) }));
}

/**
 * Queue one run. One open run per Work. An automatic trigger (the Brief or the
 * conductor) runs a step at most once: after any earlier run of the same step,
 * only the user starts it again.
 */
const enqueueArgs = {
  ...callerArgs,
  workId: v.string(),
  stepKey: v.string(),
  stepIdentity: v.string(),
  stepTitle: v.string(),
  trigger: triggerValidator,
  parentRunId: v.optional(v.id('albatrossStepRuns')),
  resumeNote: v.optional(v.string()),
  browserSessionId: v.optional(v.string()),
  // A goal run (docs/albatross-goal-runs.md) and the checklist it starts with.
  goal: v.optional(v.boolean()),
  checklist: v.optional(v.array(checklistItemValidator)),
};
export const enqueue = mutation({ args: enqueueArgs, handler: enqueueStepRun });

// Also used when an explicit handoff creates the Work and queues its first run
// in one transaction. A full queue must roll back both the Work and approval.
export async function enqueueStepRun(ctx: MutationCtx, args: ObjectType<typeof enqueueArgs>) {
  // Only the server queues runs: the app route checks the switches, the
  // standing order, and the step mode before it calls this.
  if (!args.internalSecret) throw new Error('Only the server queues a step run.');
  const userId = await resolveUserId(ctx, args);
  const work = await workRow(ctx, userId, args.workId);
  if (!work) throw new Error('Work not found.');
  if (isTerminalWork(work)) return { runId: null, created: false, reason: 'closed' as const };
  const open = await activeRuns(ctx, userId);
  const sameWork = open.find((row) => row.workId === args.workId);
  if (sameWork) return { runId: String(sameWork._id), created: false, reason: 'active' as const };
  const automatic = args.trigger === 'brief' || args.trigger === 'conductor';
  // Past the running cap a user run waits ("Starts soon"); only the guard refuses.
  if (open.length >= USER_OPEN_MAX) return { runId: null, created: false, reason: 'busy' as const };
  if (
    automatic &&
    open.filter((row) => row.trigger === 'brief' || row.trigger === 'conductor').length >= AUTO_ACTIVE_MAX
  )
    return { runId: null, created: false, reason: 'busy' as const };
  if (automatic) {
    const earlier = await ctx.db
      .query('albatrossStepRuns')
      .withIndex('by_user_step', (q) =>
        q.eq('userId', userId).eq('workId', args.workId).eq('stepIdentity', args.stepIdentity),
      )
      .first();
    if (earlier) return { runId: String(earlier._id), created: false, reason: 'already_ran' as const };
  }
  let carried: ReturnType<typeof unreadNotes> = [];
  let fileReviews: RunDoc['fileReviews'];
  if (args.parentRunId) {
    const parent = await ctx.db.get(args.parentRunId);
    if (!parent || parent.userId !== userId || parent.workId !== args.workId)
      throw new Error('Run not found.');
    // A note the earlier run did not read is never lost (T9).
    carried = unreadNotes(parent);
    // Checkpoints belong to one run. Only outstanding reviews cross into a
    // new run. Keep the editor link without duplicating the parent's artifacts.
    fileReviews = parent.fileReviews
      ?.filter((review) => review.warning || review.unpublished)
      .map((review) => {
        const url = parent.artifacts.find(
          (artifact) =>
            artifact.id === review.id && (artifact.kind === 'document' || artifact.kind === 'deck'),
        )?.url;
        return url ? { ...review, url } : review;
      });
  }
  const ts = now();
  const checklist = args.goal ? cleanChecklist(args.checklist) : [];
  const runId = await ctx.db.insert('albatrossStepRuns', {
    userId,
    workId: args.workId,
    stepKey: truncateText(args.stepKey, 300),
    stepIdentity: truncateText(args.stepIdentity, 500),
    stepTitle: truncateText(args.stepTitle, 200),
    trigger: args.trigger,
    state: 'queued',
    active: true,
    availableAt: ts,
    attempts: 0,
    ...(args.parentRunId ? { parentRunId: args.parentRunId } : {}),
    ...(args.resumeNote?.trim() ? { resumeNote: truncateText(args.resumeNote.trim(), 2_000) } : {}),
    ...(args.browserSessionId ? { browserSessionId: args.browserSessionId } : {}),
    ...(carried.length ? { steer: carried.slice(-STEER_MAX) } : {}),
    ...(fileReviews?.length ? { fileReviews } : {}),
    ...(args.goal ? { goal: true } : {}),
    ...(checklist.length ? { checklist } : {}),
    log: [],
    artifacts: [],
    createdAt: ts,
    updatedAt: ts,
  });
  await ctx.scheduler.runAfter(0, internal.albatrossStepRuns.deliver, { ids: [runId] });
  return { runId: String(runId), created: true, reason: null };
}

const fenceArgs = {
  internalSecret: v.string(),
  userId: v.string(),
  id: v.id('albatrossStepRuns'),
  token: v.string(),
};

async function ownedRun(
  ctx: MutationCtx,
  args: { internalSecret: string; userId: string; id: Id<'albatrossStepRuns'>; token: string },
) {
  requireInternalSecret(args.internalSecret);
  const run = await ctx.db.get(args.id);
  if (!run || run.userId !== args.userId || run.state !== 'running' || run.token !== args.token) return null;
  return run;
}

async function liveRow(ctx: QueryCtx | MutationCtx, runId: Id<'albatrossStepRuns'>) {
  return ctx.db
    .query('albatrossStepRunLive')
    .withIndex('by_run', (q) => q.eq('runId', runId))
    .first();
}

/**
 * Renew the lease on the small row, and change its text when `text` is given.
 * A row that a process before this change claimed moves its due time once.
 */
async function renewLease(ctx: MutationCtx, run: RunDoc, token: string, ts: number, text?: string | null) {
  const textPatch =
    text === undefined
      ? {}
      : text
        ? { text: truncateText(text, RUN_LIVE_TEXT_MAX), textAt: ts }
        : { text: undefined, textAt: undefined };
  const row = await liveRow(ctx, run._id);
  if (row) await ctx.db.patch(row._id, { token, leaseUntil: ts + STEP_RUN_LEASE_MS, ...textPatch });
  else
    await ctx.db.insert('albatrossStepRunLive', {
      userId: run.userId,
      runId: run._id,
      token,
      leaseUntil: ts + STEP_RUN_LEASE_MS,
      ...textPatch,
    });
  if (run.availableAt < ts + STEP_RUN_LEASE_MS)
    await ctx.db.patch(run._id, { availableAt: ts + STEP_RUN_HORIZON_MS });
}

async function dropLive(ctx: MutationCtx, runId: Id<'albatrossStepRuns'>) {
  const row = await liveRow(ctx, runId);
  if (row) await ctx.db.delete(row._id);
}

/** The run row without its open rows, when it has any. */
function closedLogPatch(run: RunDoc) {
  return run.log.some((row) => row.key) ? { log: closeRunLog(run.log) } : {};
}

export const claim = mutation({
  args: fenceArgs,
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const run = await ctx.db.get(args.id);
    const ts = now();
    if (!run || run.userId !== args.userId || !run.active || run.availableAt > ts) return null;
    // A live lease: the process that owns the run still works on it.
    const live = await liveRow(ctx, run._id);
    if (run.state === 'running' && live && live.leaseUntil > ts) return null;
    const work = await workRow(ctx, run.userId, run.workId);
    if (!work || isTerminalWork(work)) {
      await ctx.db.patch(run._id, {
        state: 'cancelled',
        active: false,
        token: undefined,
        error: 'The Albatross is closed.',
        finishedAt: ts,
        updatedAt: ts,
      });
      return null;
    }
    // Every slot works: the run waits ("Starts soon") and tries again soon.
    if (run.state === 'queued') {
      const running = (await activeRuns(ctx, run.userId)).filter(
        (row) => row.state === 'running' && row._id !== run._id,
      ).length;
      if (running >= USER_RUNNING_MAX) {
        await ctx.db.patch(run._id, { availableAt: ts + WAIT_RETRY_MS, updatedAt: ts });
        return null;
      }
    }
    const patch = {
      state: 'running' as const,
      token: args.token,
      availableAt: ts + STEP_RUN_HORIZON_MS,
      attempts: run.attempts + 1,
      startedAt: run.startedAt ?? ts,
      updatedAt: ts,
    };
    await ctx.db.patch(run._id, patch);
    const claimed = { ...run, ...patch };
    await renewLease(ctx, claimed, args.token, ts, null);
    return { ...claimed, _id: String(run._id) };
  },
});

/** Renews the lease. False means the run was stopped or lost: the runner must stop at once. */
export const heartbeat = mutation({
  args: fenceArgs,
  handler: async (ctx, args) => {
    const run = await ownedRun(ctx, args);
    if (!run) return false;
    await renewLease(ctx, run, args.token, now());
    return true;
  },
});

/**
 * Lines of the live log, and optionally one artifact or the shared browser. A
 * goal run also writes its messages and its checklist here. `liveText` is the
 * model's text so far. It goes only to the small live row, so a stream of text
 * does not re-run the queries that read the run row. A message takes its place.
 */
export const progress = mutation({
  args: {
    ...fenceArgs,
    line: v.optional(v.string()),
    lines: v.optional(
      v.array(
        v.object({
          key: v.optional(v.string()),
          text: v.optional(v.string()),
          open: v.optional(v.boolean()),
        }),
      ),
    ),
    liveText: v.optional(v.union(v.string(), v.null())),
    artifact: v.optional(artifactValidator),
    fileReviews: runFileReviewsValidator,
    browserSessionId: v.optional(v.string()),
    message: v.optional(runMessageValidator),
    checklist: v.optional(v.array(checklistItemValidator)),
  },
  handler: async (ctx, args) => {
    const run = await ownedRun(ctx, args);
    if (!run) return false;
    const ts = now();
    await renewLease(ctx, run, args.token, ts, args.message ? null : args.liveText);
    const ops = [...(args.line?.trim() ? [{ text: args.line }] : []), ...(args.lines ?? [])];
    const log = ops.length ? applyRunLogOps(run.log, ops, ts, LOG_MAX) : run.log;
    let artifacts = run.artifacts;
    if (args.artifact) {
      const entry = {
        ...args.artifact,
        title: truncateText(args.artifact.title, 200),
        ...(args.artifact.url ? { url: truncateText(args.artifact.url, 2_000) } : {}),
      };
      artifacts = [
        ...artifacts.filter((row) => !(row.kind === entry.kind && entry.id && row.id === entry.id)),
        entry,
      ].slice(-ARTIFACT_MAX);
    }
    const checklist = args.checklist ? cleanChecklist(args.checklist) : null;
    const visible = Boolean(ops.some((op) => op.text?.trim()) || args.message || args.liveText);
    const firstVisible = visible && !run.firstVisibleAt ? { firstVisibleAt: ts } : {};
    const rowChanges =
      ops.length ||
      args.artifact ||
      args.fileReviews ||
      args.browserSessionId ||
      args.message ||
      checklist?.length;
    if (rowChanges)
      await ctx.db.patch(run._id, {
        log,
        artifacts,
        ...(args.fileReviews ? { fileReviews: args.fileReviews } : {}),
        ...(args.browserSessionId ? { browserSessionId: args.browserSessionId } : {}),
        ...(args.message ? { messages: appendRunMessage(run.messages || [], args.message) } : {}),
        ...(checklist?.length ? { checklist } : {}),
        ...firstVisible,
        updatedAt: ts,
      });
    else if (visible && !run.firstVisibleAt) await ctx.db.patch(run._id, firstVisible);
    return true;
  },
});

/**
 * A goal run changes what done means for its Work (goal_update): the outcome,
 * the proofs, or both. A proof with the same words keeps its settled state.
 */
export const updateGoal = mutation({
  args: {
    ...fenceArgs,
    outcome: v.optional(v.string()),
    proofs: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const run = await ownedRun(ctx, args);
    if (!run || !(run.goal || run.stepKey === 'goal')) return { ok: false, message: 'The run is not open.' };
    const work = await workRow(ctx, run.userId, run.workId);
    if (!work || isTerminalWork(work)) return { ok: false, message: 'This Albatross is closed.' };
    const update = cleanGoalUpdate({ outcome: args.outcome, proofs: args.proofs });
    if (!update) return { ok: false, message: 'Send outcome, proofs, or both.' };
    const ts = now();
    const contract = mergeGoalContract(work.contract, update, work, ts);
    await ctx.db.patch(work._id, { contract, updatedAt: ts });
    await ctx.db.patch(run._id, { updatedAt: ts });
    await renewLease(ctx, run, args.token, ts);
    return {
      ok: true,
      outcome: contract.outcome,
      proofs: contract.proofs.map((proof) => ({ what: proof.what, settled: Boolean(proof.satisfiedAt) })),
    };
  },
});

/**
 * End one attempt. A retryable error queues the run again until it has used
 * its attempts; anything else is final. A final run keeps its handoff.
 */
export const settle = mutation({
  args: {
    ...fenceArgs,
    outcome: v.optional(outcomeValidator),
    summary: v.optional(v.string()),
    next: v.optional(nextValidator),
    budget: v.optional(budgetValidator),
    error: v.optional(v.string()),
    retryable: v.optional(v.boolean()),
    fileReviews: runFileReviewsValidator,
    // Goal runs (docs/albatross-goal-runs.md, G3): the package and the doubts.
    items: v.optional(v.array(handoffItemValidator)),
    unsure: v.optional(v.array(v.string())),
  },
  handler: async (ctx, args) => {
    const run = await ownedRun(ctx, args);
    if (!run) return { state: null };
    const ts = now();
    const blanks = cleanBlanks(args.next?.blanks);
    const items = cleanHandoffItems(args.items);
    const unsure = cleanUnsure(args.unsure);
    await dropLive(ctx, run._id);
    if (args.error && args.retryable && run.attempts < STEP_RUN_MAX_ATTEMPTS) {
      const retryAt = ts + 15_000 * run.attempts;
      await ctx.db.patch(run._id, {
        state: 'queued',
        token: undefined,
        availableAt: retryAt,
        ...(args.fileReviews ? { fileReviews: args.fileReviews } : {}),
        error: truncateText(args.error, 300),
        ...closedLogPatch(run),
        ...(args.budget ? { budget: args.budget } : {}),
        updatedAt: ts,
      });
      await ctx.scheduler.runAt(retryAt, internal.albatrossStepRuns.deliver, { ids: [run._id] });
      return { state: 'queued' as const };
    }
    const state = args.error && !args.outcome ? 'failed' : args.outcome === 'done' ? 'done' : 'handed_off';
    await ctx.db.patch(run._id, {
      state,
      active: false,
      token: undefined,
      ...closedLogPatch(run),
      ...(args.fileReviews ? { fileReviews: args.fileReviews } : {}),
      ...(args.outcome ? { outcome: args.outcome } : {}),
      ...(args.summary?.trim() ? { summary: truncateText(args.summary.trim(), 800) } : {}),
      ...(args.next
        ? {
            next: {
              kind: args.next.kind,
              label: truncateText(args.next.label, 48),
              detail: truncateText(args.next.detail, 500),
              ...(blanks.length ? { blanks } : {}),
              ...(args.next.doneLabel?.trim()
                ? { doneLabel: truncateText(args.next.doneLabel.trim(), 32) }
                : {}),
              ...(args.next.allow
                ? {
                    allow: {
                      itemId: truncateText(args.next.allow.itemId, 64),
                      kind: args.next.allow.kind,
                      itemLabel: truncateText(args.next.allow.itemLabel, 80),
                      fieldLabels: args.next.allow.fieldLabels
                        .slice(0, 4)
                        .map((label) => truncateText(label, 40)),
                      site: truncateText(args.next.allow.site, 253),
                      host: truncateText(args.next.allow.host, 253),
                    },
                  }
                : {}),
              ...(args.next.saveSignIn
                ? { saveSignIn: { site: truncateText(args.next.saveSignIn.site, 253) } }
                : {}),
              ...(args.next.target
                ? {
                    target: {
                      kind: args.next.target.kind,
                      ...(args.next.target.id ? { id: truncateText(args.next.target.id, 300) } : {}),
                      ...(args.next.target.url ? { url: truncateText(args.next.target.url, 2_000) } : {}),
                      ...(args.next.target.accountId
                        ? { accountId: truncateText(args.next.target.accountId, 300) }
                        : {}),
                    },
                  }
                : {}),
            },
          }
        : {}),
      ...(items.length ? { items } : {}),
      ...(unsure.length ? { unsure } : {}),
      ...(args.budget ? { budget: args.budget } : {}),
      ...(args.error ? { error: truncateText(args.error, 300) } : { error: undefined }),
      finishedAt: ts,
      updatedAt: ts,
    });
    await recordRunEnd(ctx, run, state !== 'failed', ts, args.error);
    // A goal Work is watched against its contract from its first handoff on,
    // so it closes when the user sends the mail, with no other run.
    if (run.goal || run.stepKey === 'goal') {
      const work = await workRow(ctx, run.userId, run.workId);
      if (work && !work.mailWatchAt && !isTerminalWork(work) && goalContractWatch(work))
        await ctx.db.patch(work._id, { mailWatchAt: ts });
    }
    // A slot is free: a run that waits for one starts now.
    await startNextWaiting(ctx, run.userId);
    return { state };
  },
});

/** The user stops a run, or takes over the page. The runner sees it at its next heartbeat. */
export const cancel = mutation({
  args: { ...callerArgs, id: v.id('albatrossStepRuns') },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const run = await ctx.db.get(args.id);
    if (!run || run.userId !== userId) throw new Error('Run not found.');
    if (!run.active) return { cancelled: false, browserSessionId: run.browserSessionId ?? null };
    const ts = now();
    await dropLive(ctx, run._id);
    await ctx.db.patch(run._id, {
      state: 'cancelled',
      active: false,
      token: undefined,
      ...closedLogPatch(run),
      finishedAt: ts,
      updatedAt: ts,
    });
    await startNextWaiting(ctx, userId);
    return { cancelled: true, browserSessionId: run.browserSessionId ?? null };
  },
});

/**
 * Close the handoff of a step the user finished another way (the step was
 * checked, or the user dismissed the handoff). The record stays for history.
 */
export const dismissHandoff = mutation({
  args: { ...callerArgs, id: v.id('albatrossStepRuns') },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const run = await ctx.db.get(args.id);
    if (!run || run.userId !== userId) throw new Error('Run not found.');
    if (run.state !== 'handed_off') return { dismissed: false };
    await ctx.db.patch(run._id, { state: 'closed', updatedAt: now() });
    return { dismissed: true };
  },
});

/**
 * Close the open handoffs of one step. completeStep calls this, so a step the
 * user checked never leaves a "Ready for you" row behind.
 */
export async function closeHandoffsForStep(
  ctx: MutationCtx,
  userId: string,
  workId: string,
  stepIdentity: string,
) {
  const rows = await ctx.db
    .query('albatrossStepRuns')
    .withIndex('by_user_step', (q) =>
      q.eq('userId', userId).eq('workId', workId).eq('stepIdentity', stepIdentity),
    )
    .take(20);
  const ts = now();
  for (const row of rows)
    if (row.state === 'handed_off') await ctx.db.patch(row._id, { state: 'closed', updatedAt: ts });
}

/**
 * What a decision on an approval means for the run that queued it: the run,
 * and how many of its approvals still wait or went ahead. The step runner
 * stores its run id as the approval's batch id.
 */
export const approvalRunState = query({
  args: { ...callerArgs, runId: v.string() },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const id = ctx.db.normalizeId('albatrossStepRuns', args.runId);
    const run = id ? await ctx.db.get(id) : null;
    if (!run || run.userId !== userId) return null;
    const approvals = await ctx.db
      .query('albatrossApprovals')
      .withIndex('by_user_batch', (q) => q.eq('userId', userId).eq('operationBatchId', args.runId))
      .take(RUN_APPROVALS_COUNT_MAX);
    return {
      run: stepRunView(run),
      open: approvals.filter((row) => row.status === 'pending' || row.status === 'claiming').length,
      approved: approvals.filter((row) => row.status === 'approved').length,
    };
  },
});

/** The Work page's subscription: the newest run of each step. */
export const runsForWork = query({
  args: { ...callerArgs, workId: v.string() },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const rows = await ctx.db
      .query('albatrossStepRuns')
      .withIndex('by_user', (q) => q.eq('userId', userId).eq('workId', args.workId))
      .order('desc')
      .take(40);
    return latestRunPerStep(rows).map(stepRunView);
  },
});

/**
 * One decision settles a run. Two approvals decided at the same time both see no
 * open approval, and only the first may continue the run.
 */
export const claimApprovalSettlement = mutation({
  args: { ...callerArgs, runId: v.id('albatrossStepRuns') },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const run = await ctx.db.get(args.runId);
    if (!run || run.userId !== userId || run.approvalSettledAt) return false;
    if (run.state !== 'handed_off') return false;
    // The check and the mark are one transaction: an approval that waits blocks the claim.
    const approvals = await ctx.db
      .query('albatrossApprovals')
      .withIndex('by_user_batch', (q) => q.eq('userId', userId).eq('operationBatchId', String(run._id)))
      .take(RUN_APPROVALS_COUNT_MAX);
    if (approvals.some((row) => row.status === 'pending' || row.status === 'claiming')) return false;
    await ctx.db.patch(run._id, { approvalSettledAt: now() });
    return true;
  },
});

/** A settlement that failed gives its claim back. The handoff keeps Dismiss for the user. */
export const releaseApprovalSettlement = mutation({
  args: { ...callerArgs, runId: v.id('albatrossStepRuns') },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const run = await ctx.db.get(args.runId);
    if (!run || run.userId !== userId || run.state !== 'handed_off') return false;
    await ctx.db.patch(run._id, { approvalSettledAt: undefined });
    return true;
  },
});

/** True when the run queued an approval: its next action, its artifacts, or its package say so. */
function runMadeApproval(run: RunDoc): boolean {
  return (
    run.next?.kind === 'approve' ||
    run.artifacts.some((artifact) => artifact.kind === 'approval') ||
    Boolean(run.items?.some((item) => item.kind === 'approval'))
  );
}

/**
 * The text the model writes now, for the open thread. It reads one small row,
 * and a heartbeat does not change its answer, so the client gets no update.
 */
export const liveText = query({
  args: { ...callerArgs, id: v.id('albatrossStepRuns') },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const row = await liveRow(ctx, args.id);
    if (!row || row.userId !== userId || !row.text) return null;
    return { text: row.text, at: row.textAt ?? null };
  },
});

/** Steer notes a run keeps. */
const STEER_MAX = 10;
const STEER_TEXT_MAX = 2_000;
/** Runs the thread shows, newest last. */
const THREAD_RUNS_MAX = 30;
/** Approvals the thread reads for one run. */
const RUN_APPROVALS_MAX = 20;
/** The settlement counts all of them: one that waits must not fall out of the count. */
const RUN_APPROVALS_COUNT_MAX = 500;

/**
 * Every run of a Work for the thread (docs/albatross-thread.md), oldest
 * first, with the question each waiting run asked.
 */
export const runsForWorkHistory = query({
  args: { ...callerArgs, workId: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const limit = Math.max(1, Math.min(THREAD_RUNS_MAX, Math.floor(args.limit ?? THREAD_RUNS_MAX)));
    const rows = await ctx.db
      .query('albatrossStepRuns')
      .withIndex('by_user', (q) => q.eq('userId', userId).eq('workId', args.workId))
      .order('desc')
      .take(limit);
    // One bounded read for each run that made an approval: a cap across the Work
    // could leave out an older approval that still waits.
    const approvals = (
      await Promise.all(
        rows.filter(runMadeApproval).map((run) =>
          ctx.db
            .query('albatrossApprovals')
            .withIndex('by_user_batch', (q) => q.eq('userId', userId).eq('operationBatchId', String(run._id)))
            .order('desc')
            .take(RUN_APPROVALS_MAX),
        ),
      )
    ).flat();
    const views = await Promise.all(
      rows.reverse().map(async (run) => {
        const view = stepRunView(run);
        const questionId =
          run.next?.target?.kind === 'question' && run.next.target.id
            ? ctx.db.normalizeId('albatrossWorkQuestions', run.next.target.id)
            : null;
        const question = questionId ? await ctx.db.get(questionId) : null;
        return {
          ...view,
          // Oldest first. The thread decides these in place (docs/albatross-step-runner.md).
          approvals: approvals
            .filter((approval) => approval.operationBatchId === String(run._id))
            .reverse()
            .map((approval) => ({
              id: String(approval._id),
              kind: approval.kind,
              status: approval.status,
              title: approval.title,
              detail: approval.detail ?? null,
              ...(approval.staleClaimAt ? { staleClaim: true } : {}),
            })),
          question:
            question && question.userId === userId
              ? {
                  id: String(question._id),
                  form: question.form ?? null,
                  prompt: question.prompt,
                  reason: question.reason ?? null,
                  options: question.options ?? null,
                  status: question.status,
                  answer: question.status === 'answered' ? (question.answer ?? null) : null,
                  answeredIn:
                    question.status !== 'answered'
                      ? null
                      : String(question.answer || '').startsWith(CHAT_ANSWER_PREFIX)
                        ? ('chat' as const)
                        : ('form' as const),
                }
              : null,
        };
      }),
    );
    return views;
  },
});

/**
 * A note from the user to a run that works now. Returns false when the run is
 * not open; the caller then resumes or starts a run with the note instead.
 */
export const steer = mutation({
  args: {
    ...callerArgs,
    id: v.id('albatrossStepRuns'),
    text: v.string(),
    /** The thread message id of the note, for its receipt (T7). */
    noteId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const run = await ctx.db.get(args.id);
    if (!run || run.userId !== userId) throw new Error('Run not found.');
    if (run.state !== 'queued' && run.state !== 'running') return false;
    const text = truncateText(args.text.trim(), STEER_TEXT_MAX);
    if (!text) return false;
    const noteId = args.noteId?.trim() ? truncateText(args.noteId.trim(), 120) : undefined;
    // A retry of the same note does not add it twice.
    if (noteId && (run.steer || []).some((note) => note.id === noteId)) return true;
    const steer = [...(run.steer || []), { at: now(), text, ...(noteId ? { id: noteId } : {}) }].slice(
      -STEER_MAX,
    );
    await ctx.db.patch(run._id, { steer, updatedAt: now() });
    return true;
  },
});

/**
 * The user's answer to an allow_secure handoff (docs/albatross-secure-store.md).
 * Only the first answer counts: a second tap or a second device gets false.
 */
export const answerAllow = mutation({
  args: {
    ...callerArgs,
    id: v.id('albatrossStepRuns'),
    scope: v.union(v.literal('once'), v.literal('always'), v.literal('deny')),
  },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const run = await ctx.db.get(args.id);
    if (!run || run.userId !== userId) throw new Error('Run not found.');
    if (run.state !== 'handed_off' || run.next?.kind !== 'allow_secure' || run.next.allowAnswer) return false;
    const ts = now();
    await ctx.db.patch(run._id, {
      next: { ...run.next, allowAnswer: { scope: args.scope, at: ts } },
      updatedAt: ts,
    });
    return true;
  },
});

/**
 * The runner takes the notes it has not read yet, and marks them read (fenced).
 * Null means the run was stopped or lost: the runner stops at its next model
 * step, not only at its next heartbeat.
 */
export const takeSteerNotes = mutation({
  args: fenceArgs,
  handler: async (ctx, args) => {
    const run = await ownedRun(ctx, args);
    if (!run) return null;
    if (!run.steer?.length) return [];
    const unread = run.steer.filter((note) => !note.readAt);
    if (!unread.length) return [];
    const ts = now();
    await ctx.db.patch(run._id, {
      steer: run.steer.map((note) => (note.readAt ? note : { ...note, readAt: ts })),
    });
    return unread.map((note) => ({ at: note.at, text: note.text }));
  },
});

/** One run, for the runner and the resume route. */
export const get = query({
  args: { ...callerArgs, id: v.id('albatrossStepRuns') },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const run = await ctx.db.get(args.id);
    if (!run || run.userId !== userId) return null;
    return {
      ...stepRunView(run),
      attempts: run.attempts,
      resumeNote: run.resumeNote ?? null,
      parentRunId: run.parentRunId ? String(run.parentRunId) : null,
      budget: run.budget ?? null,
    };
  },
});

/**
 * The Brief's "Ready for you" list: open handoffs and runs at work, newest
 * first, one per Work. A handoff leaves the list when its step is done, when
 * a newer run replaces it, or after two weeks.
 */
export const openHandoffs = query({
  args: { ...callerArgs, limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const limit = Math.min(Math.max(args.limit ?? 8, 1), 20);
    const since = now() - HANDOFF_VISIBLE_MS;
    const working = await activeRuns(ctx, userId);
    const recent = await ctx.db
      .query('albatrossStepRuns')
      .withIndex('by_user_active', (q) => q.eq('userId', userId).eq('active', false))
      .order('desc')
      .take(60);
    const byWork = new Map<string, RunDoc>();
    for (const row of [...working, ...recent].sort((a, b) => b.updatedAt - a.updatedAt)) {
      if (byWork.has(row.workId)) continue;
      byWork.set(row.workId, row);
    }
    const rows = [...byWork.values()].filter(
      (row) => row.active || (row.state === 'handed_off' && row.updatedAt >= since),
    );
    const items = [];
    for (const row of rows.slice(0, limit)) {
      const work = await workRow(ctx, userId, row.workId);
      if (!work || isTerminalWork(work)) continue;
      items.push({ workId: row.workId, workTitle: work.title || work.rawText, run: stepRunView(row) });
    }
    return items;
  },
});

/**
 * Work the conductor may start a run on: open, planned, touched recently or
 * woken, and with no open run. The app reads each candidate's current step
 * and decides; this query only bounds the set. The check time rotates the
 * set so every Work gets its turn.
 */
export const autoCandidates = internalQuery({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const ts = now();
    const limit = Math.min(Math.max(args.limit ?? 6, 1), 20);
    // Least recently checked first, so a checked Work moves to the back and
    // every Work gets its turn. The window is wide enough that Work the filter
    // refuses (no plan, open questions, untouched) does not hide the rest.
    const rows = await ctx.db
      .query('albatrossIntents')
      .withIndex('by_work_state_step_check', (q) => q.eq('workState', 'active'))
      .take(500);
    const open = rows
      .filter((row) => {
        if ((row.workState || 'active') !== 'active') return false;
        if (!row.latestPlanId || row.planError || row.status === 'planning') return false;
        if ((row.questions || []).some((question) => !question.answer)) return false;
        if (shapePlans(row.shape) === 'no') return false;
        if (['researching', 'applying'].includes(row.agentState || '')) return false;
        if (row.lastStepRunCheckAt && row.lastStepRunCheckAt > ts - 60 * 60_000) return false;
        return conductorMayMove(row, 'conductor', ts);
      })
      .sort((a, b) => (a.lastStepRunCheckAt ?? 0) - (b.lastStepRunCheckAt ?? 0));
    const picked: Array<{ userId: string; workId: string }> = [];
    for (const row of open) {
      if (picked.length >= limit) break;
      const running = await ctx.db
        .query('albatrossStepRuns')
        .withIndex('by_user_active', (q) => q.eq('userId', row.userId).eq('active', true))
        .take(5);
      if (running.length >= AUTO_ACTIVE_MAX) continue;
      picked.push({ userId: row.userId, workId: String(row._id) });
    }
    return picked;
  },
});

export const markAutoChecked = internalMutation({
  args: { workIds: v.array(v.id('albatrossIntents')) },
  handler: async (ctx, args) => {
    const ts = now();
    for (const workId of args.workIds.slice(0, 20)) {
      const work = await ctx.db.get(workId);
      if (work) await ctx.db.patch(workId, { lastStepRunCheckAt: ts });
    }
  },
});

/** The conductor's step-run tick: post the candidates to the app, which checks each step. */
export const autoTick = internalAction({
  args: {},
  handler: async (ctx) => {
    const appUrl = (process.env.LAB86_MAIL_PUBLIC_URL || '').replace(/\/$/, '');
    const secret = process.env.LAB86_CONVEX_INTERNAL_SECRET || '';
    if (!appUrl || !secret) return;
    const candidates = await ctx.runQuery(internal.albatrossStepRuns.autoCandidates, {});
    if (!candidates.length) return;
    await ctx.runMutation(internal.albatrossStepRuns.markAutoChecked, {
      workIds: candidates.map((row) => row.workId as Id<'albatrossIntents'>),
    });
    await fanOutInternalPost(`${appUrl}/api/cron/step-runs`, secret, [{ candidates }], {
      label: 'step-run candidates',
      timeoutMs: 60_000,
      concurrency: 1,
    });
  },
});

export const due = internalQuery({
  args: {},
  handler: (ctx) =>
    ctx.db
      .query('albatrossStepRuns')
      .withIndex('by_active_available', (q) => q.eq('active', true).lte('availableAt', now()))
      .take(50),
});

export const targets = internalQuery({
  args: { ids: v.array(v.id('albatrossStepRuns')) },
  handler: async (ctx, args) =>
    (await Promise.all(args.ids.map((id) => ctx.db.get(id))))
      .filter((run) => run?.active && run.availableAt <= now())
      .map((run) => ({ id: String(run!._id), userId: run!.userId })),
});

/**
 * Lost leases: a run whose app process died (a deploy restarts the server)
 * stops renewing its lease. Recovery queues it again while it has attempts,
 * and fails it after that, so no run stays "working" forever. The lease rows
 * find the runs. The due scan finds a row with no live lease, which a process
 * before the lease table claimed.
 */
export const expireLost = internalMutation({
  args: {},
  handler: async (ctx) => {
    const ts = now();
    const expire = async (run: RunDoc) => {
      await dropLive(ctx, run._id);
      if (run.attempts >= STEP_RUN_MAX_ATTEMPTS) {
        await ctx.db.patch(run._id, {
          state: 'failed',
          active: false,
          token: undefined,
          ...closedLogPatch(run),
          error: 'The run stopped before it finished. Start it again.',
          finishedAt: ts,
          updatedAt: ts,
        });
        await recordRunEnd(ctx, run, false, ts);
      } else {
        await ctx.db.patch(run._id, {
          state: 'queued',
          token: undefined,
          availableAt: ts,
          ...closedLogPatch(run),
          updatedAt: ts,
        });
      }
    };
    const ended = await ctx.db
      .query('albatrossStepRunLive')
      .withIndex('by_lease', (q) => q.lte('leaseUntil', ts))
      .take(50);
    for (const row of ended) {
      const run = await ctx.db.get(row.runId);
      if (run?.state === 'running' && run.token === row.token) await expire(run);
      else await ctx.db.delete(row._id);
    }
    const due = await ctx.db
      .query('albatrossStepRuns')
      .withIndex('by_active_available', (q) => q.eq('active', true).lte('availableAt', ts))
      .take(50);
    for (const run of due) {
      if (run.state !== 'running') continue;
      const live = await liveRow(ctx, run._id);
      if (!live || live.leaseUntil <= ts) await expire(run);
    }
  },
});

export const deliver = internalAction({
  args: { ids: v.array(v.id('albatrossStepRuns')) },
  handler: async (ctx, args) => {
    const url = process.env.LAB86_MAIL_PUBLIC_URL?.replace(/\/$/, '');
    const secret = process.env.LAB86_CONVEX_INTERNAL_SECRET;
    if (!url || !secret) return;
    const runs = await ctx.runQuery(internal.albatrossStepRuns.targets, args);
    // This short request only acknowledges a durable run; it never waits for the agent.
    if (runs.length)
      await fanOutInternalPost(`${url}/api/cron/step-run`, secret, runs, { label: 'step runs' });
  },
});

export const recover = internalAction({
  args: {},
  handler: async (ctx) => {
    await ctx.runMutation(internal.albatrossStepRuns.expireLost, {});
    const runs = await ctx.runQuery(internal.albatrossStepRuns.due, {});
    if (runs.length)
      await ctx.runAction(internal.albatrossStepRuns.deliver, { ids: runs.map((run) => run._id) });
  },
});

// ---------------------------------------------------------------------------
// Saved sign-ins: one Browserbase context per user.
// ---------------------------------------------------------------------------

/** A shared browser lives one hour; the writer lease never outlives it. */
export const CONTEXT_WRITER_LEASE_MS = 70 * 60_000;

async function contextRow(ctx: QueryCtx | MutationCtx, userId: string) {
  return ctx.db
    .query('albatrossBrowserContexts')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .first();
}

export const browserContext = query({
  args: callerArgs,
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const row = await contextRow(ctx, userId);
    return row ? { contextId: row.contextId, createdAt: row.createdAt, lastUsedAt: row.lastUsedAt } : null;
  },
});

export const saveBrowserContext = mutation({
  args: { ...callerArgs, contextId: v.string() },
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    if (!args.internalSecret) throw new Error('Only the server saves a sign-in context.');
    const ts = now();
    const row = await contextRow(ctx, userId);
    if (row) {
      await ctx.db.patch(row._id, { lastUsedAt: ts });
      // Two first sessions can create two contexts at once. The first saved
      // one stays; the other is recorded for deletion, so no cookies of the
      // user stay at Browserbase without a record.
      if (row.contextId !== args.contextId) await recordContextDeletion(ctx, args.contextId);
      return { contextId: row.contextId, created: false };
    }
    await ctx.db.insert('albatrossBrowserContexts', {
      userId,
      contextId: args.contextId,
      createdAt: ts,
      lastUsedAt: ts,
    });
    return { contextId: args.contextId, created: true };
  },
});

async function recordContextDeletion(ctx: MutationCtx, contextId: string) {
  const pending = await ctx.db
    .query('albatrossContextDeletions')
    .withIndex('by_context', (q) => q.eq('contextId', contextId))
    .first();
  if (!pending)
    await ctx.db.insert('albatrossContextDeletions', { contextId, requestedAt: now(), attempts: 0 });
}

/**
 * Claim the one writer place of the user's context. Atomic: of two sessions
 * that start at the same time, one gets persist and the other only reads.
 */
export const claimContextWriter = mutation({
  args: { ...callerArgs, token: v.string() },
  handler: async (ctx, args) => {
    if (!args.internalSecret) throw new Error('Only the server claims a sign-in context.');
    const userId = await resolveUserId(ctx, args);
    const row = await contextRow(ctx, userId);
    if (!row) return null;
    const ts = now();
    const free = !row.writerToken || (row.writerUntil ?? 0) <= ts;
    if (!free) return { contextId: row.contextId, persist: false };
    await ctx.db.patch(row._id, {
      writerToken: args.token,
      writerSessionId: undefined,
      writerUntil: ts + CONTEXT_WRITER_LEASE_MS,
      lastUsedAt: ts,
    });
    return { contextId: row.contextId, persist: true };
  },
});

/** Tie the claimed writer place to the session that got it. */
export const bindContextWriter = mutation({
  args: { ...callerArgs, token: v.string(), sessionId: v.string() },
  handler: async (ctx, args) => {
    if (!args.internalSecret) throw new Error('Only the server binds a sign-in context.');
    const userId = await resolveUserId(ctx, args);
    const row = await contextRow(ctx, userId);
    if (!row || row.writerToken !== args.token) return false;
    await ctx.db.patch(row._id, { writerSessionId: args.sessionId });
    return true;
  },
});

/** Give the writer place back (the session did not start). */
export const releaseContextWriter = mutation({
  args: { ...callerArgs, token: v.string() },
  handler: async (ctx, args) => {
    if (!args.internalSecret) throw new Error('Only the server releases a sign-in context.');
    const userId = await resolveUserId(ctx, args);
    const row = await contextRow(ctx, userId);
    if (!row || row.writerToken !== args.token) return false;
    await ctx.db.patch(row._id, {
      writerToken: undefined,
      writerSessionId: undefined,
      writerUntil: undefined,
    });
    return true;
  },
});

/** A session ended: its writer place is free. Called where session rows end. */
export async function releaseContextWriterForSession(ctx: MutationCtx, userId: string, sessionId: string) {
  const row = await contextRow(ctx, userId);
  if (row?.writerSessionId === sessionId)
    await ctx.db.patch(row._id, {
      writerToken: undefined,
      writerSessionId: undefined,
      writerUntil: undefined,
    });
}

/**
 * Forget the saved sign-ins. The context rows go at once, so no new session
 * uses them; a deletion record (without a userId, so it outlives the account
 * cascade) keeps each id until Browserbase confirms the delete.
 */
export const forgetBrowserContext = mutation({
  args: callerArgs,
  handler: async (ctx, args) => {
    const userId = await resolveUserId(ctx, args);
    const rows = await ctx.db
      .query('albatrossBrowserContexts')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .take(5);
    for (const row of rows) {
      await recordContextDeletion(ctx, row.contextId);
      await ctx.db.delete(row._id);
    }
    return { contextIds: rows.map((row) => row.contextId) };
  },
});

/** Browserbase confirmed the delete (or the context was already gone). */
export const completeContextDeletion = mutation({
  args: { internalSecret: v.string(), contextId: v.string() },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const rows = await ctx.db
      .query('albatrossContextDeletions')
      .withIndex('by_context', (q) => q.eq('contextId', args.contextId))
      .take(5);
    for (const row of rows) await ctx.db.delete(row._id);
    return rows.length;
  },
});

export const failContextDeletion = mutation({
  args: { internalSecret: v.string(), contextId: v.string(), error: v.string() },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const row = await ctx.db
      .query('albatrossContextDeletions')
      .withIndex('by_context', (q) => q.eq('contextId', args.contextId))
      .first();
    if (row)
      await ctx.db.patch(row._id, { attempts: row.attempts + 1, lastError: truncateText(args.error, 300) });
  },
});

export const pendingContextDeletions = internalQuery({
  args: {},
  handler: async (ctx) => {
    const rows = await ctx.db.query('albatrossContextDeletions').withIndex('by_requested').take(50);
    return rows.map((row) => row.contextId);
  },
});

/** Hourly: retry the Browserbase deletes that did not finish. */
export const contextDeletionTick = internalAction({
  args: {},
  handler: async (ctx) => {
    const appUrl = (process.env.LAB86_MAIL_PUBLIC_URL || '').replace(/\/$/, '');
    const secret = process.env.LAB86_CONVEX_INTERNAL_SECRET || '';
    if (!appUrl || !secret) return;
    const contextIds = await ctx.runQuery(internal.albatrossStepRuns.pendingContextDeletions, {});
    if (!contextIds.length) return;
    await fanOutInternalPost(`${appUrl}/api/cron/browser-contexts`, secret, [{ contextIds }], {
      label: 'saved sign-in deletions',
      timeoutMs: 60_000,
      concurrency: 1,
    });
  },
});
