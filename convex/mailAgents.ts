import { ConvexError, v } from 'convex/values';
import { GOAL_STEP_KEY, goalStepIdentity } from '../lib/albatross/goal-run-contract';
import { mailAddresses, type ReplyMessage } from '../lib/albatross/reply-watch';
import { planStepsForProgress } from '../lib/albatross/step-progress';
import {
  type AgentDesk,
  type AgentJob,
  type AgentStatus,
  agentDefinition,
  definitionProblem,
  matchingSender,
  needsReview,
} from '../lib/mail/agents';
import { bodyPartHash, storedBodyText } from '../lib/mail/corpus-body';
import { detectSecretShapes } from '../lib/secure/redact';
import { truncateText } from '../lib/shared/text';
import { internal } from './_generated/api';
import type { Doc, Id } from './_generated/dataModel';
import {
  internalAction,
  internalMutation,
  internalQuery,
  type MutationCtx,
  mutation,
  type QueryCtx,
  query,
} from './_generated/server';
import { enqueueWorkNotice, scheduleMailNotice } from './albatrossNotifications';
import { watchesPaused } from './albatrossReplies';
import { enqueueStepRun } from './albatrossStepRuns';
import { fanOutInternalPost, requireInternalSecret } from './lib';

const auth = { internalSecret: v.optional(v.string()), userId: v.string() };
type Agent = Doc<'mailAgents'>;
type Item = Doc<'mailAgentItems'>;
type Message = Omit<ReplyMessage, 'accountId'> & { providerMessageId: string };
async function owner(ctx: QueryCtx, args: { internalSecret?: string; userId?: string }) {
  if (args.internalSecret !== undefined) {
    requireInternalSecret(args.internalSecret);
    if (args.userId) return args.userId;
  }
  const id = (await ctx.auth.getUserIdentity())?.subject;
  if (!id) throw new ConvexError('Sign in to use agents.');
  return id;
}
async function accounts(ctx: QueryCtx, userId: string) {
  return await ctx.db
    .query('connectedAccounts')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .collect();
}
async function owned(ctx: QueryCtx, userId: string, id: Id<'mailAgents'>) {
  const agent = await ctx.db.get(id);
  if (!agent || agent.userId !== userId) throw new ConvexError('Agent unavailable.');
  return agent;
}
const runLabels = {
  queued: 'Queued',
  running: 'Working',
  done: 'Finished',
  failed: 'Needs retry',
  handed_off: 'Ready for you',
  closed: 'Closed',
  cancelled: 'Stopped',
};

async function recentWork(ctx: QueryCtx, userId: string) {
  const works = await ctx.db
    .query('albatrossIntents')
    .withIndex('by_user_assignment', (q) => q.eq('userId', userId).gt('agentAssignment.startedAt', 0))
    .order('desc')
    .take(8);
  return Promise.all(
    works
      .filter((w) => w.workState !== 'archived' && w.workState !== 'released')
      .slice(0, 4)
      .map(async (work) => {
        const run = await ctx.db
          .query('albatrossStepRuns')
          .withIndex('by_user', (q) => q.eq('userId', userId).eq('workId', work._id))
          .order('desc')
          .first();
        return {
          workId: work._id,
          title: work.title || truncateText(work.rawText, 140),
          status: run ? runLabels[run.state] : 'Open',
          summary: run?.summary,
        };
      }),
  );
}

export const desk = query({
  args: {
    internalSecret: auth.internalSecret,
    userId: v.optional(v.string()),
    agentId: v.optional(v.id('mailAgents')),
  },
  handler: async (ctx, args): Promise<AgentDesk> => {
    const userId = await owner(ctx, args);
    const { agentId } = args;
    if (agentId) await owned(ctx, userId, agentId);
    const agents = await ctx.db
      .query('mailAgents')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .order('desc')
      .collect();
    const rows = async (attention: boolean) =>
      (agentId
        ? ctx.db
            .query('mailAgentItems')
            .withIndex('by_agent_attention', (q) => q.eq('agentId', agentId).eq('attention', attention))
        : ctx.db
            .query('mailAgentItems')
            .withIndex('by_user_attention', (q) => q.eq('userId', userId).eq('attention', attention))
      )
        .order('desc')
        .take(101);
    const [review, recent] = await Promise.all([rows(true), rows(false)]);
    return {
      recentWork: agentId ? [] : await recentWork(ctx, userId),
      paused: await watchesPaused(ctx, userId),
      accounts: (await accounts(ctx, userId))
        .filter((a) => a.status === 'connected')
        .map(({ accountId, email }) => ({ accountId, email })),
      agents,
      items: [...review.slice(0, 100), ...recent.slice(0, 100)].filter((i) =>
        agents.some((a) => a._id === i.agentId),
      ),
      more: review.length > 100 || recent.length > 100,
    };
  },
});
export const count = query({
  args: {},
  handler: async (ctx) => {
    const userId = await owner(ctx, {});
    return (
      await ctx.db
        .query('mailAgentItems')
        .withIndex('by_user_attention', (q) => q.eq('userId', userId).eq('attention', true))
        .take(100)
    ).length;
  },
});

export const create = mutation({
  args: {
    ...auth,
    rule: v.object({
      name: v.string(),
      accountId: v.string(),
      sender: v.string(),
      subject: v.string(),
      instruction: v.string(),
      fields: v.array(v.string()),
      action: v.string(),
    }),
    proposed: v.boolean(),
  },
  handler: async (ctx, { internalSecret, userId, rule, proposed }) => {
    requireInternalSecret(internalSecret);
    const parsed = agentDefinition.safeParse(rule);
    if (!parsed.success) throw new ConvexError('Check the agent name, instructions and columns.');
    const problem = definitionProblem(parsed.data);
    if (problem) throw new ConvexError(problem);
    if (
      !(await accounts(ctx, userId)).some((a) => a.status === 'connected' && a.accountId === rule.accountId)
    )
      throw new ConvexError('Choose a connected mailbox.');
    const agents = await ctx.db
      .query('mailAgents')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .collect();
    if (agents.some((a) => a.name.toLowerCase() === parsed.data.name.toLowerCase()))
      throw new ConvexError('An agent already has that name.');
    if (agents.length >= 12)
      throw new ConvexError('Remove an agent before adding another. You can keep up to 12.');
    const ts = Date.now();
    return ctx.db.insert('mailAgents', {
      ...parsed.data,
      userId,
      enabledAt: ts,
      updatedAt: ts,
      status: proposed ? 'proposed' : 'active',
    });
  },
});

async function enqueue(ctx: MutationCtx, agent: Agent, messages: Message[], self: string[], scan: boolean) {
  let queued = 0;
  const latest = new Map<string, Message>();
  for (const message of messages) {
    const previous = latest.get(message.providerThreadId);
    if (!previous || previous.receivedAt < message.receivedAt) latest.set(message.providerThreadId, message);
  }
  for (const m of latest.values()) {
    if (!scan && m.receivedAt < agent.enabledAt) continue;
    const sender = matchingSender(agent, m, self);
    if (!sender) continue;
    if (
      await ctx.db
        .query('mailAgentItems')
        .withIndex('by_agent_message', (q) => q.eq('agentId', agent._id).eq('messageId', m.providerMessageId))
        .first()
    )
      continue;
    const ts = Date.now();
    await ctx.db.insert('mailAgentItems', {
      userId: agent.userId,
      agentId: agent._id,
      accountId: agent.accountId,
      messageId: m.providerMessageId,
      threadId: m.providerThreadId,
      sender,
      subject: truncateText(m.subject, 320),
      receivedAt: m.receivedAt,
      status: 'queued',
      attempts: 0,
      updatedAt: ts,
      runAt: ts,
      attention: false,
    });
    queued++;
  }
  return queued;
}
export async function queueAgentMail(
  ctx: MutationCtx,
  userId: string,
  accountId: string,
  messages: Message[],
) {
  const agents = (
    await ctx.db
      .query('mailAgents')
      .withIndex('by_user_account', (q) => q.eq('userId', userId).eq('accountId', accountId))
      .collect()
  ).filter((a) => a.status === 'active');
  if (!agents.length || (await watchesPaused(ctx, userId))) return;
  const self = (await accounts(ctx, userId)).flatMap((a) => mailAddresses(a.email));
  for (const agent of agents) await enqueue(ctx, agent, messages, self, false);
}
export const clean = internalMutation({
  args: { agentId: v.id('mailAgents') },
  handler: async (ctx, { agentId }) => {
    const batch = await ctx.db
      .query('mailAgentItems')
      .withIndex('by_agent_message', (q) => q.eq('agentId', agentId))
      .take(100);
    for (const item of batch) {
      await retireNotice(ctx, item);
      await ctx.db.delete(item._id);
    }
    if (batch.length === 100) await ctx.scheduler.runAfter(0, internal.mailAgents.clean, { agentId });
  },
});
export const control = mutation({
  args: {
    ...auth,
    agentId: v.id('mailAgents'),
    op: v.union(v.literal('pause'), v.literal('activate'), v.literal('scan'), v.literal('remove')),
  },
  handler: async (ctx, { internalSecret, userId, agentId, op }) => {
    requireInternalSecret(internalSecret);
    const agent = await owned(ctx, userId, agentId);
    if (op === 'remove') {
      await ctx.db.delete(agentId);
      await ctx.scheduler.runAfter(0, internal.mailAgents.clean, { agentId });
      return;
    }
    if (op === 'pause') return ctx.db.patch(agentId, { status: 'paused', updatedAt: Date.now() });
    const all = await accounts(ctx, userId);
    if (!all.some((a) => a.accountId === agent.accountId && a.status === 'connected'))
      throw new ConvexError('Reconnect this mailbox.');
    if (op === 'activate')
      return ctx.db.patch(agentId, { status: 'active', enabledAt: Date.now(), updatedAt: Date.now() });
    if (agent.status !== 'active' || (await watchesPaused(ctx, userId)))
      throw new ConvexError('Resume checks first.');
    const messages = await ctx.db
      .query('mailCorpusMessages')
      .withIndex('by_user_account_received', (q) => q.eq('userId', userId).eq('accountId', agent.accountId))
      .order('desc')
      .take(20);
    return {
      queued: await enqueue(
        ctx,
        agent,
        messages,
        all.flatMap((a) => mailAddresses(a.email)),
        true,
      ),
    };
  },
});

// Bind decisions to the exact message the model read, including body corrections.
// A newer reply (even one that misses the filter) invalidates the proposal.
async function source(ctx: QueryCtx, agent: Agent, item: Item) {
  const all = await accounts(ctx, item.userId);
  const account = all.find((a) => a.accountId === item.accountId && a.status === 'connected');
  if (!account) return;
  const message = await ctx.db
    .query('mailCorpusMessages')
    .withIndex('by_user_account_thread_received', (q) =>
      q.eq('userId', item.userId).eq('accountId', item.accountId).eq('providerThreadId', item.threadId),
    )
    .order('desc')
    .first();
  if (
    !message ||
    message.providerMessageId !== item.messageId ||
    message.grantId !== account.grantId ||
    matchingSender(
      agent,
      message,
      all.flatMap((a) => mailAddresses(a.email)),
    ) !== item.sender
  )
    return;
  const body = truncateText(storedBodyText(message) || message.snippet, 6000);
  const hash = bodyPartHash(
    JSON.stringify([message.from, message.subject, body, message.bodyHash, message.grantId]),
  );
  if (item.sourceHash && item.sourceHash !== hash) return;
  return { hash, body };
}
// Resolving on another device also retires the notification in the bell.
async function retireNotice(ctx: MutationCtx, item: Item) {
  if (item.status !== 'ready') return;
  const notice = await ctx.db
    .query('albatrossNotifications')
    .withIndex('by_user_dedupe', (q) =>
      q.eq('userId', item.userId).eq('dedupeKey', `agent-decision:${item._id}`),
    )
    .first();
  if (!notice || notice.status === 'dismissed') return;
  const ts = Date.now();
  await ctx.db.patch(notice._id, {
    status: 'acted',
    pushHeldUntil: undefined,
    pushHold: undefined,
    readAt: notice.readAt ?? ts,
    actedAt: ts,
    updatedAt: ts,
  });
}
async function change(ctx: MutationCtx, item: Item, status: AgentStatus, patch: Partial<Item> = {}) {
  await retireNotice(ctx, item);
  return ctx.db.patch(item._id, {
    status,
    attention: needsReview(status),
    updatedAt: Math.max(Date.now(), item.updatedAt + 1),
    runAt: undefined,
    ...patch,
  });
}
export const due = internalQuery({
  args: {},
  handler: async (ctx) =>
    (
      await ctx.db
        .query('mailAgentItems')
        .withIndex('by_run', (q) => q.gt('runAt', 0).lte('runAt', Date.now()))
        .take(32)
    ).map((item) => ({ id: item._id })),
});
export const tick = internalAction({
  args: {},
  handler: async (ctx) => {
    const url = process.env.LAB86_MAIL_PUBLIC_URL?.replace(/\/$/, '');
    const secret = process.env.LAB86_CONVEX_INTERNAL_SECRET;
    if (!url || !secret) return;
    const targets = await ctx.runQuery(internal.mailAgents.due, {});
    if (targets.length)
      await fanOutInternalPost(`${url}/api/cron/mail-agents`, secret, targets, { label: 'mail agents' });
  },
});
const worker = { internalSecret: auth.internalSecret, id: v.id('mailAgentItems') };
export const claim = mutation({
  args: worker,
  handler: async (ctx, { internalSecret, id }): Promise<AgentJob | null> => {
    requireInternalSecret(internalSecret);
    const item = await ctx.db.get(id);
    if (!item?.runAt || item.runAt > Date.now()) return null;
    if (item.status === 'executing') {
      await change(ctx, item, 'uncertain');
      return null;
    }
    const agent = await ctx.db.get(item.agentId);
    if (!agent) return null;
    if (agent.status !== 'active' || (await watchesPaused(ctx, item.userId))) {
      await change(ctx, item, 'queued', { runAt: Date.now() + 300000 });
      return null;
    }
    if (item.attempts >= 3) {
      await change(ctx, item, 'failed');
      return null;
    }
    const input = await source(ctx, agent, item);
    if (!input) {
      await change(ctx, item, 'outdated');
      return null;
    }
    const lease = Date.now() + 180000;
    await change(ctx, item, 'reading', { runAt: lease, attempts: item.attempts + 1, sourceHash: input.hash });
    return { userId: item.userId, agent, item, body: input.body, lease };
  },
});
export const finish = mutation({
  args: {
    ...worker,
    lease: v.number(),
    decision: v.optional(
      v.object({ match: v.boolean(), summary: v.string(), text: v.string(), values: v.array(v.string()) }),
    ),
  },
  handler: async (ctx, { internalSecret, id, lease, decision }) => {
    requireInternalSecret(internalSecret);
    const item = await ctx.db.get(id);
    if (!item || item.status !== 'reading' || item.runAt !== lease) return;
    const agent = await ctx.db.get(item.agentId);
    if (!agent) return;
    if (agent.status !== 'active' || (await watchesPaused(ctx, item.userId)))
      return change(ctx, item, 'queued', { attempts: item.attempts - 1, runAt: Date.now() + 60000 });
    const input = await source(ctx, agent, item);
    if (!input) return change(ctx, item, 'outdated');
    if (
      !decision ||
      (decision.match &&
        (!decision.summary.trim() ||
          decision.values.length !== agent.fields.length ||
          (agent.action !== 'track' &&
            (!decision.text.trim() ||
              decision.text.length >
                (agent.action === 'task' ? 240 : agent.action === 'research' ? 2000 : 4000)))))
    ) {
      return item.attempts >= 3
        ? change(ctx, item, 'failed')
        : change(ctx, item, 'queued', { runAt: Date.now() + item.attempts * 60000 });
    }
    if (!decision.match) return change(ctx, item, 'skipped');
    await change(ctx, item, agent.action === 'track' ? 'tracked' : 'ready', {
      excerpt: truncateText(input.body, 900),
      summary: truncateText(decision.summary.trim(), 450),
      values: decision.values.map((value) => truncateText(value.trim(), 160)),
      text: agent.action === 'track' ? '' : decision.text.trim(),
    });
    if (agent.action === 'track') return;
    const notice = await enqueueWorkNotice(ctx, {
      userId: item.userId,
      workId: id,
      agentDecision: true,
      title: 'An agent needs your review',
      body:
        agent.action === 'research'
          ? 'An investigation is ready to review.'
          : agent.action === 'reply'
            ? 'A reply is ready to review.'
            : 'A task is ready to review.',
      dedupeKey: `agent-decision:${id}`,
    });
    if (notice.created)
      return scheduleMailNotice(ctx, item.userId, notice.notificationId, item.sender, {
        account: item.accountId,
        thread: item.threadId,
        message: item.messageId,
      });
  },
});

// The assistant may propose an investigation, but only a signed-in client can
// start one. Checking the source, consuming approval and queueing the first run
// share a transaction. A lost response reopens the original conversation.
export const startWork = mutation({
  args: {
    ...auth,
    op: v.union(v.literal('delegate'), v.literal('work')),
    requestId: v.optional(v.string()),
    decision: v.optional(v.object({ itemId: v.id('mailAgentItems'), version: v.number() })),
    text: v.string(),
    goal: v.boolean(),
  },
  handler: async (ctx, { internalSecret, userId, decision, requestId, text, op, goal }) => {
    requireInternalSecret(internalSecret);
    const research = op === 'delegate';
    const request = text.trim();
    if (
      !request ||
      request.length > 2000 ||
      detectSecretShapes(request).length ||
      (research ? !decision : !requestId || !/^[a-f0-9-]{36}$/i.test(requestId))
    )
      throw new ConvexError('Check the request before starting work.');
    const ref = decision ? `${decision.itemId}:${decision.version}` : 'global';
    const externalId = decision
      ? `agent-research:${ref}${research ? '' : `:${requestId}`}`
      : `agent-work:${requestId}`;
    const prior = await ctx.db
      .query('albatrossIntents')
      .withIndex('by_user_external', (q) => q.eq('userId', userId).eq('externalId', externalId))
      .unique();
    if (prior) {
      if (prior.rawText !== request)
        throw new ConvexError('That request already started. Open the original work.');
      return { workId: prior._id, receipt: 'Work already started' };
    }
    let item: Item | null = null;
    if (decision) {
      item = await ctx.db.get(decision.itemId);
      if (
        !item ||
        item.userId !== userId ||
        item.updatedAt !== decision.version ||
        !['ready', 'tracked'].includes(item.status)
      )
        throw new ConvexError('This decision changed. Refresh before starting work.');
      const agent = await owned(ctx, userId, item.agentId);
      if (research && (agent.action !== 'research' || item.status !== 'ready'))
        throw new ConvexError('Check the proposed investigation before approving.');
      if (agent.status !== 'active' || (await watchesPaused(ctx, userId)))
        throw new ConvexError('Resume checks before starting work.');
      if (!(await source(ctx, agent, item))) {
        await change(ctx, item, 'outdated');
        return { outdated: true as const };
      }
    }

    const ts = Date.now();
    const title = truncateText(request.replace(/\s+/g, ' '), 140);
    const workId = await ctx.db.insert('albatrossIntents', {
      userId,
      externalId,
      title,
      rawText: request,
      agentAssignment: {
        mode: item ? 'research' : 'work',
        startedAt: ts,
        mail: item
          ? { account: item.accountId, threadId: item.threadId, messageId: item.messageId }
          : undefined,
      },
      source: 'chat',
      status: 'ready',
      shape: 'quick',
      workState: 'active',
      agentState: 'idle',
      lastUserTouchAt: ts,
      createdAt: ts,
      updatedAt: ts,
    });
    const action = {
      key: item ? 'investigate' : 'assignment',
      kind: item ? 'research' : 'task',
      title,
      stepMode: 'agent_does',
      doneWhen: 'Bring back the requested result with sources and flag what is still uncertain.',
    };
    const plan = { digitalActions: [action], physicalActions: [] };
    const latestPlanId = await ctx.db.insert('albatrossIntentPlans', {
      ...plan,
      userId,
      intentId: workId,
      status: 'ready',
      outcome: title,
      assumptions: [],
      sourceRefs: item ? [{ kind: 'mail_thread', accountId: item.accountId, id: item.threadId }] : [],
      createdAt: ts,
      updatedAt: ts,
    });
    await ctx.db.patch(workId, { latestPlanId, conversationId: `work_${workId}` });
    if (item) {
      await ctx.db.insert('albatrossEvidence', {
        userId,
        targetKind: 'work',
        targetId: workId,
        sourceKind: 'mail_thread',
        sourceId: item.threadId,
        accountId: item.accountId,
        title: item.subject || 'Linked email',
        claim: `Linked email from ${item.sender}`,
        limits: 'Source for this investigation. Check the thread for later replies.',
        trust: 'observed',
        weight: 1,
        confidence: 1,
        occurredAt: item.receivedAt,
        dedupeKey: `agent-source:${workId}`,
        searchText: title,
        createdAt: ts,
        updatedAt: ts,
      });
      if (research)
        await change(ctx, item, 'done', { text: request, workId, receipt: 'Investigation started' });
    }
    const [step] = planStepsForProgress(plan);
    const result = await enqueueStepRun(ctx, {
      internalSecret,
      userId,
      workId,
      stepTitle: title,
      trigger: 'user',
      goal,
      stepKey: goal ? GOAL_STEP_KEY : step.key,
      stepIdentity: goal ? goalStepIdentity(workId) : step.identity,
      resumeNote: request,
    });
    if (!result.created) throw new ConvexError('Too much work is open. Try again when a run finishes.');
    return { workId, receipt: research ? 'Investigation started' : 'Work started' };
  },
});

export const decide = mutation({
  args: {
    ...auth,
    itemId: v.id('mailAgentItems'),
    version: v.number(),
    op: v.union(v.literal('dismiss'), v.literal('approve'), v.literal('retry'), v.literal('close')),
    text: v.optional(v.string()),
  },
  handler: async (ctx, { internalSecret, userId, itemId, version, op, text }) => {
    requireInternalSecret(internalSecret);
    const item = await ctx.db.get(itemId);
    if (!item || item.userId !== userId || item.updatedAt !== version)
      throw new ConvexError('This decision changed. Refresh and check its status.');
    const agent = await owned(ctx, userId, item.agentId);
    if (op === 'close' && item.status === 'uncertain') return change(ctx, item, 'dismissed');
    if (op === 'dismiss' && ['ready', 'tracked', 'failed'].includes(item.status))
      return change(ctx, item, 'dismissed');
    if (op === 'retry' && item.status === 'failed')
      return change(ctx, item, 'queued', { attempts: 0, runAt: Date.now() });
    if (
      op !== 'approve' ||
      item.status !== 'ready' ||
      (agent.action !== 'reply' && agent.action !== 'task') ||
      !text?.trim() ||
      text.length > (agent.action === 'task' ? 240 : 4000)
    )
      throw new ConvexError('Check the proposed action before approving.');
    if (agent.status !== 'active' || (await watchesPaused(ctx, userId)))
      throw new ConvexError('Resume checks before approving.');
    if (!(await source(ctx, agent, item))) {
      await change(ctx, item, 'outdated');
      return { outdated: true as const };
    }
    await change(ctx, item, 'executing', { text: text.trim(), runAt: Date.now() + 300000 });
    return { action: agent.action, item: { ...item, text: text.trim() } };
  },
});
export const record = mutation({
  args: { ...auth, itemId: v.id('mailAgentItems'), receipt: v.optional(v.string()) },
  handler: async (ctx, { internalSecret, userId, itemId, receipt }) => {
    requireInternalSecret(internalSecret);
    const item = await ctx.db.get(itemId);
    if (item?.userId === userId && ['executing', 'uncertain'].includes(item.status))
      await change(ctx, item, receipt ? 'done' : 'uncertain', { receipt });
  },
});
