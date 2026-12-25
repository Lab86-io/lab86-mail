import { createHash } from 'node:crypto';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { getFunctionName } from 'convex/server';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from '../../../convex/_generated/api';
import schema from '../../../convex/schema';
import { briefSteeringCorrection } from '../../../lib/brief/steering';
import { defaultClassifier } from '../../../lib/classifier/catalog';
import {
  type ClassifierRequest,
  type ClassifierResponse,
  evaluateClassifier,
} from '../../../lib/classifier/client';
import { contentVersion } from '../../../lib/content/cloud-sync';
import { classifyContent } from '../../../lib/content/intelligence';
import { runContentCycle } from '../../../lib/content/sync';
import { runJevSweep } from '../../../lib/jev/service';
import { normalizeJiraIssue } from '../../../lib/mcp/atlassian';
import { normalizeGitHubIssue } from '../../../lib/mcp/github';
import { normalizeItems } from '../../../lib/mcp/servers';
import { normalizeSlackMatch } from '../../../lib/mcp/slack';
import { withOwnerFacts } from '../../../lib/mcp/sync';
import type { NeedsYouSnapshot, ObligationView } from '../../../lib/obligations/contract';
import { type EvalItem, type EvalMessage, type EvalSource, type EvalWorld, OWNER, TIMEZONE } from './types';

// Drives one invented world through the real path, in the order of time: the
// mail and connector writes, the Jev sweep, the content cycle, the calendar
// sync, the ledger sweep, and the owner's own actions. Only the two network
// edges are replaced: Convex runs in memory, and the classifier answers come
// from a recording (or from the live endpoint, with a key of the caller).

const modules = {
  '../convex/_generated/api.js': () => import('../../../convex/_generated/api.js'),
  '../convex/accounts.ts': () => import('../../../convex/accounts'),
  '../convex/albatrossIntents.ts': () => import('../../../convex/albatrossIntents'),
  '../convex/albatrossNotifications.ts': () => import('../../../convex/albatrossNotifications'),
  '../convex/albatrossStepRuns.ts': () => import('../../../convex/albatrossStepRuns'),
  '../convex/albatrossWork.ts': () => import('../../../convex/albatrossWork'),
  '../convex/albatrossWorkV2.ts': () => import('../../../convex/albatrossWorkV2'),
  '../convex/briefPreparations.ts': () => import('../../../convex/briefPreparations'),
  '../convex/calendarData.ts': () => import('../../../convex/calendarData'),
  '../convex/content.ts': () => import('../../../convex/content'),
  '../convex/dailyReports.ts': () => import('../../../convex/dailyReports'),
  '../convex/jev.ts': () => import('../../../convex/jev'),
  '../convex/mailAgents.ts': () => import('../../../convex/mailAgents'),
  '../convex/mailCorpus.ts': () => import('../../../convex/mailCorpus'),
  '../convex/mailOneTimeCodes.ts': () => import('../../../convex/mailOneTimeCodes'),
  '../convex/mcp.ts': () => import('../../../convex/mcp'),
  '../convex/narrative.ts': () => import('../../../convex/narrative'),
  '../convex/obligationViews.ts': () => import('../../../convex/obligationViews'),
  '../convex/obligations.ts': () => import('../../../convex/obligations'),
};

const SECRET = 'invented-brief-eval';
const USER = 'nora';
const WORK = 'acct-work';
const HOME = 'acct-home';
const DRIVE = 'drive-1';
const MINUTE = 60_000;
const DAY = 86_400_000;
const LABELS_VECTOR = Array.from({ length: 1536 }, () => 0);

// ---- The clock --------------------------------------------------------------

const RealDate = Date;

/** A clock that the runner moves. `setSystemTime` works only inside the test runner. */
function installClock(start: number) {
  let at = start;
  class WorldDate extends RealDate {
    constructor(...args: any[]) {
      if (args.length) super(...(args as [number]));
      else super(at);
    }
    static now() {
      return at;
    }
  }
  globalThis.Date = WorldDate as DateConstructor;
  return {
    set: (next: number) => {
      at = Math.max(at, next);
    },
    restore: () => {
      globalThis.Date = RealDate;
    },
  };
}

/** "2026-11-10T08:30" in TIMEZONE, as epoch milliseconds. November is UTC-5, October UTC-4. */
export function local(text: string): number {
  const guess = RealDate.parse(`${text.length === 10 ? `${text}T00:00` : text}:00Z`);
  for (const hours of [4, 5]) {
    const at = guess + hours * 3_600_000;
    const shown = new Intl.DateTimeFormat('sv-SE', {
      timeZone: TIMEZONE,
      dateStyle: 'short',
      timeStyle: 'short',
    }).format(new RealDate(at));
    if (shown.replace(' ', 'T') === (text.length === 10 ? `${text}T00:00` : text)) return at;
  }
  return guess + 5 * 3_600_000;
}

// ---- The classifier answers -------------------------------------------------

export class AnswerBook {
  private answers: Record<string, ClassifierResponse> = {};
  readonly used = new Set<string>();
  calls = 0;
  live = 0;
  inputTokens = 0;
  liveCostUsd = 0;
  /** Each question and answer of the run, to see why a pick is wrong. */
  readonly trace: Array<{ state: unknown; answers: ClassifierResponse['answers'] }> = [];

  constructor(
    private file: string,
    private liveKey?: string,
    /** The most that live calls may cost. */
    private budgetUsd = 1,
  ) {
    if (existsSync(file))
      for (const line of readFileSync(file, 'utf8').split('\n').filter(Boolean)) {
        const [key, answer] = JSON.parse(line) as [string, ClassifierResponse];
        this.answers[key] = answer;
      }
  }

  static key(request: Pick<ClassifierRequest, 'state' | 'questions'>) {
    return createHash('sha256')
      .update(JSON.stringify([request.state, request.questions]))
      .digest('hex')
      .slice(0, 24);
  }

  evaluate = async (request: ClassifierRequest): Promise<ClassifierResponse> => {
    const key = AnswerBook.key(request);
    this.used.add(key);
    this.calls += 1;
    let answer = this.answers[key];
    if (!answer) {
      if (!this.liveKey) throw new Error(`No recorded answer for ${key}. Run the evaluation with --live.`);
      if (this.liveCostUsd >= this.budgetUsd) throw new Error('The evaluation reached its cost limit.');
      answer = await evaluateClassifier({ ...request, apiKey: this.liveKey, timeoutMs: 30_000 });
      this.live += 1;
      // $0.042 per million input tokens, when the endpoint reports no cost.
      this.liveCostUsd += answer.usage.cost ?? (answer.usage.input_tokens * 0.042) / 1_000_000;
      this.answers[key] = answer;
    }
    this.inputTokens += answer.usage.input_tokens;
    this.trace.push({ state: request.state, answers: answer.answers });
    return structuredClone(answer);
  };

  /**
   * Writes the answers that this run used, one on each line, in a stable order.
   * `keepUnused` also keeps the answers that this run did not ask for.
   */
  save({ keepUnused = false } = {}) {
    const lines = (keepUnused ? Object.keys(this.answers) : [...this.used])
      .sort()
      .filter((key) => this.answers[key])
      .map((key) => JSON.stringify([key, compact(this.answers[key])]));
    writeFileSync(this.file, `${lines.join('\n')}\n`);
  }
}

function round(value: number) {
  return Math.round(value * 10_000) / 10_000;
}

function compact(answer: ClassifierResponse): ClassifierResponse {
  return JSON.parse(
    JSON.stringify(answer, (_key, value) => (typeof value === 'number' ? round(value) : value)),
  );
}

// ---- The world --------------------------------------------------------------

export interface WorldReading {
  world: EvalWorld;
  snapshot: NeedsYouSnapshot;
  now: number;
  /** The eval item of a ledger row, by its source key. */
  itemOf: (view: ObligationView) => EvalItem | undefined;
  /** The full source text of an eval item, for the check that a quote is real. */
  textOf: (id: string) => string;
  /** The subject and the words of one mail message, by its id. */
  messageOf: (messageId: string) => string;
}

const ownerAddress = (item: EvalItem) =>
  item.source.type === 'mail' && item.source.account === 'home' ? OWNER.home : OWNER.email;

/** The subject that the ledger reads for one message: its own, or the subject of the thread. */
function subjectOf(source: Extract<EvalSource, { type: 'mail' }>, message: EvalMessage, index: number) {
  return message.subject ?? (index ? `Re: ${source.subject}` : source.subject);
}

function mailRow(item: EvalItem, message: EvalMessage, index: number) {
  if (item.source.type !== 'mail') throw new Error('Not a mail item.');
  const own = message.from === 'me';
  const self = `${OWNER.name} <${ownerAddress(item)}>`;
  const counterpart = item.source.messages.find((entry) => entry.from !== 'me')?.from;
  return {
    providerMessageId: `${item.id}-m${index + 1}`,
    providerThreadId: item.id,
    subject: subjectOf(item.source, message, index),
    from: own ? self : message.from,
    to: message.to ?? (own ? counterpart || '' : self),
    ...(message.cc ? { cc: message.cc } : {}),
    receivedAt: local(message.at),
    snippet: message.body.replace(/\s+/g, ' ').slice(0, 200),
    textBody: message.body,
    searchText: message.body,
    labels: own ? ['SENT'] : ['INBOX', 'UNREAD'],
    ...(message.headers ? { headers: message.headers } : {}),
  };
}

function connectorItem(item: EvalItem) {
  const { source } = item;
  const url = (path: string) => `https://${source.type}.test/${path}`;
  if (source.type === 'slack')
    return normalizeSlackMatch(
      {
        ts: String(local(source.at) / 1000),
        team: 'T1',
        username: source.author,
        text: source.text
          .replaceAll(`@${OWNER.name}`, `<@U0NORA|${OWNER.name}>`)
          .replaceAll('@channel', '<!channel>'),
        permalink: url(item.id),
        channel: source.channel
          ? { id: `C-${source.channel}`, name: source.channel }
          : { id: `D-${item.id}`, is_im: true },
      } as any,
      { workspaceName: 'Fernhill', teamId: 'T1', state: source.channel ? 'mentioned you' : 'direct message' },
    );
  if (source.type === 'jira')
    return normalizeJiraIssue(
      {
        id: item.id,
        key: source.key,
        fields: {
          summary: source.summary,
          description: source.description,
          status: { name: source.status ?? 'To Do', statusCategory: { key: source.done ? 'done' : 'new' } },
          project: { key: source.key.split('-')[0], name: 'Fernhill site' },
          issuetype: { name: 'Task' },
          priority: source.priority ? { name: source.priority } : undefined,
          ...(source.due ? { duedate: source.due } : {}),
          updated: new RealDate(local(source.at)).toISOString(),
        },
      } as any,
      { id: 'site-1', name: 'Fernhill', url: 'https://fernhill.atlassian.test' } as any,
      { assigned: source.assigned },
    );
  if (source.type === 'github') {
    const kind = source.kind ?? 'pull_request';
    const row = normalizeGitHubIssue(
      {
        id: source.number,
        number: source.number,
        title: source.title,
        body: source.body,
        html_url: `https://github.test/fernhill/site/pull/${source.number}`,
        repository_url: 'https://api.github.test/repos/fernhill/site',
        state: source.state ?? 'open',
        user: { login: source.author },
        updated_at: new RealDate(local(source.at)).toISOString(),
      } as any,
      'noracastell',
      kind,
      source.state === 'merged' ? 'merged' : undefined,
    );
    if (!row) return null;
    return withOwnerFacts([row], new Map([[row.externalId, (source.facts ?? []) as any]]))[0];
  }
  if (source.type === 'granola') {
    const [row] = normalizeItems({ tool: 'get_meetings', args: {}, kind: 'meeting' } as any, {
      structuredContent: [
        {
          id: item.id,
          title: source.title,
          notes: source.notes,
          date: source.at,
          updated_at: new RealDate(local(source.at)).toISOString(),
          url: url(item.id),
        },
      ],
    });
    return row ?? null;
  }
  return null;
}

function eventRow(item: EvalItem) {
  if (item.source.type !== 'event') throw new Error('Not an event.');
  const { source } = item;
  return {
    providerEventId: item.id,
    providerCalendarId: 'cal-1',
    title: source.title,
    ...(source.description ? { description: source.description } : {}),
    status: source.status ?? 'confirmed',
    startAt: local(source.start),
    endAt: local(source.end),
    busy: true,
    participants: [
      ...(source.people ?? []),
      { name: OWNER.name, email: OWNER.email, status: source.mine ?? 'yes' },
    ],
    organizer: source.organizer ?? { name: OWNER.name, email: OWNER.email },
    htmlLink: `https://calendar.test/${item.id}`,
  };
}

const SERVER = { slack: 'slack', jira: 'jira', github: 'github', granola: 'granola' } as const;

/** Runs the scheduled functions, and the functions that they schedule. */
async function drain(t: TestConvex<typeof schema>) {
  for (let pass = 0; pass < 10; pass++) {
    await new Promise((resolve) => setTimeout(resolve, 0));
    await t.finishAllScheduledFunctions(() => {});
    const waiting: Array<{ state: { kind: string }; scheduledTime: number }> = await t.run((ctx) =>
      (ctx.db as any).system.query('_scheduled_functions').collect(),
    );
    if (
      !waiting.some(
        (job) =>
          (job.state.kind === 'pending' && job.scheduledTime <= Date.now()) ||
          job.state.kind === 'inProgress',
      )
    )
      return;
  }
}

export async function runWorld(world: EvalWorld, book: AnswerBook): Promise<WorldReading> {
  const previous = process.env.LAB86_CONVEX_INTERNAL_SECRET;
  process.env.LAB86_CONVEX_INTERNAL_SECRET = SECRET;
  const now = local(world.now);
  const clock = installClock(now - 40 * DAY);
  try {
    const t = convexTest(schema, modules);
    await seed(t);
    const mutate = (ref: any, args: any) => t.mutation(ref, { internalSecret: SECRET, ...args }) as any;
    const query = async (ref: any, args: any) => {
      // The mail labels only link an Albatross, and these worlds have none.
      if (getFunctionName(ref) === 'content:mailChanges')
        return { items: [], attachments: [], watermark: { updatedAt: 0, creationTime: 0 }, more: false };
      return t.query(ref, { internalSecret: SECRET, ...args }) as any;
    };
    const runtime = {
      userId: USER,
      source: 'lab86' as const,
      apiKey: 'recorded',
      model: defaultClassifier(),
    };
    const inference = {
      resolveClassifierRuntime: async () => runtime,
      resolveOpenRouterUtilityRuntime: async () => runtime,
      evaluateClassifier: book.evaluate,
      recordClassifierUsage: async () => undefined,
    } as any;
    const policy = async () => ({ preferences: { enabled: true }, corrections: [] }) as any;
    const jevSweep = async () => {
      await runJevSweep(USER, {
        ...inference,
        loadJevPolicy: policy,
        convexMutation: mutate,
        needsYouFor: () => true,
      });
      await drain(t);
    };
    const contentCycle = async () => {
      await runContentCycle(USER, {
        convexMutation: mutate,
        convexQuery: query as any,
        syncCloudContent: async () => undefined as any,
        syncMcpContent: async () => undefined,
        syncMailAttachments: async () => undefined as any,
        prepareBriefWork: async () => undefined as any,
        loadJevPolicy: policy,
        classifyContent: ((userId: string, item: any, works: any) =>
          classifyContent(userId, item, works, inference)) as any,
        embedContent: (async (_userId: string, chunks: string[]) => chunks.map(() => LABELS_VECTOR)) as any,
        needsYouFor: () => true,
        deliverObligations: async () => undefined,
      });
      await drain(t);
    };

    // Every step of the world, in the order of time.
    const steps: Array<{ at: number; run: () => Promise<unknown> }> = [];
    for (const item of world.items) {
      const { source } = item;
      if (source.type === 'mail') {
        const rows = source.messages.map((message, index) => mailRow(item, message, index));
        const batches = source.bulk ? [rows] : rows.map((row) => [row]);
        const account = source.account === 'home' ? HOME : WORK;
        for (const batch of batches)
          steps.push({
            at: Math.max(...batch.map((row) => row.receivedAt)) + MINUTE,
            run: async () => {
              await mutate((api as any).mailCorpus.upsertCorpusBatch, {
                userId: USER,
                accountId: account,
                grantId: `grant-${account}`,
                provider: 'google',
                threads: [],
                messages: batch,
              });
              await jevSweep();
            },
          });
      } else if (source.type === 'event') {
        steps.push({
          at: source.at ? local(source.at) : Math.min(now - 2 * MINUTE, local(source.start) - 3 * DAY),
          run: async () => {
            await mutate((api as any).calendarData.upsertEventBatch, {
              userId: USER,
              accountId: WORK,
              grantId: `grant-${WORK}`,
              provider: 'google',
              events: [eventRow(item)],
            });
            await drain(t);
          },
        });
      } else if (source.type === 'drive') {
        steps.push({
          at: local(source.at) + MINUTE,
          run: async () => {
            await mutate((api as any).content.upsert, {
              userId: USER,
              items: [
                {
                  source: 'google_drive',
                  connectionId: DRIVE,
                  externalId: item.id,
                  title: source.title,
                  text: source.text,
                  url: `https://drive.test/${item.id}`,
                  modifiedAt: local(source.at),
                  version: contentVersion([source.title, source.text]),
                },
              ],
            });
            await contentCycle();
          },
        });
      } else {
        const row = connectorItem(item);
        if (!row) throw new Error(`The connector gave no item for ${item.id}.`);
        steps.push({
          at: local(source.at) + MINUTE,
          run: async () => {
            await mutate((api as any).mcp.upsertItems, {
              userId: USER,
              connectionId: `conn-${source.type}`,
              server: SERVER[source.type],
              items: [JSON.parse(JSON.stringify(row))],
            });
            await contentCycle();
          },
        });
      }
    }
    for (const act of world.acts ?? [])
      steps.push({
        at: local(act.at),
        run: async () => {
          const rows = await openRows(t);
          for (const row of rows.filter((entry: any) => keyMatches(entry, act.item)))
            await mutate((api as any).obligations.act, {
              userId: USER,
              id: String(row._id),
              action: act.action,
              // Not mine on a mail stores the correction that the Node route builds.
              ...(act.action === 'not_mine' && row.source === 'mail'
                ? {
                    correction: briefSteeringCorrection(
                      { mode: 'not_for_me', account: row.accountId!, threadId: row.threadId! },
                      null,
                    ),
                  }
                : {}),
            });
        },
      });
    steps.sort((a, b) => a.at - b.at);
    let swept = 0;
    for (const step of steps.filter((entry) => entry.at <= now)) {
      clock.set(step.at);
      if (step.at - swept > DAY) {
        await t.mutation((internal as any).obligations.sweep, {});
        await drain(t);
        swept = step.at;
      }
      await step.run();
    }
    clock.set(now - MINUTE);
    // The last passes before the reading: the prepare question, then the sweep.
    await jevSweep();
    await contentCycle();
    await t.mutation((internal as any).obligations.sweep, {});
    await drain(t);
    clock.set(now);
    const snapshot = (await t
      .withIdentity({ subject: USER })
      .query((api as any).obligations.needsYou, {})) as NeedsYouSnapshot;
    const texts = new Map(world.items.map((item) => [item.id, sourceText(item)]));
    const messages = messageTexts(world.items);
    return {
      world,
      snapshot,
      now,
      itemOf: (view) =>
        world.items.find(
          (item) =>
            view.threadId === item.id ||
            view.eventId === item.id ||
            (view.url ? urlOf(item) === view.url : false),
        ),
      textOf: (id) => texts.get(id) ?? '',
      messageOf: (messageId) => messages.get(messageId) ?? '',
    };
  } finally {
    clock.restore();
    if (previous === undefined) delete process.env.LAB86_CONVEX_INTERNAL_SECRET;
    else process.env.LAB86_CONVEX_INTERNAL_SECRET = previous;
  }
}

function openRows(t: TestConvex<typeof schema>) {
  return t.run((ctx) =>
    ctx.db
      .query('obligations')
      .withIndex('by_user_state', (q) => q.eq('userId', USER).eq('state', 'open'))
      .collect(),
  );
}

const keyMatches = (row: any, id: string) =>
  row.threadId === id || row.eventId === id || String(row.url ?? '').endsWith(id);

function urlOf(item: EvalItem): string | undefined {
  if (item.source.type === 'drive') return `https://drive.test/${item.id}`;
  if (item.source.type === 'mail' || item.source.type === 'event') return undefined;
  return connectorItem(item)?.url;
}

/** The subject and the words of each mail message, by its id. */
export function messageTexts(items: readonly EvalItem[]): Map<string, string> {
  return new Map(
    items.flatMap(({ id, source }) =>
      source.type === 'mail'
        ? source.messages.map((entry, index): [string, string] => [
            `${id}-m${index + 1}`,
            `${subjectOf(source, entry, index)}\n${entry.body}`,
          ])
        : [],
    ),
  );
}

export function sourceText(item: EvalItem): string {
  const { source } = item;
  if (source.type === 'mail')
    return source.messages
      .flatMap((entry, index) => [subjectOf(source, entry, index), entry.body])
      .join('\n');
  if (source.type === 'event') return [source.title, source.description ?? ''].join('\n');
  if (source.type === 'drive') return [source.title, source.text].join('\n');
  const row = connectorItem(item);
  return [row?.title, row?.summary, row?.searchText].filter(Boolean).join('\n');
}

async function seed(t: TestConvex<typeof schema>) {
  const { OBLIGATION_RULES_VERSION } = await import('../../../convex/obligations');
  const at = Date.now();
  await t.run(async (ctx) => {
    await ctx.db.insert('users', {
      clerkUserId: USER,
      name: OWNER.name,
      email: OWNER.email,
      createdAt: at,
      updatedAt: at,
    } as any);
    for (const [accountId, email] of [
      [WORK, OWNER.email],
      [HOME, OWNER.home],
    ])
      await ctx.db.insert('connectedAccounts', {
        userId: USER,
        accountId,
        email,
        provider: 'google',
        grantId: `grant-${accountId}`,
        status: 'connected',
        scopes: [],
        createdAt: at,
        updatedAt: at,
      });
    for (const server of ['slack', 'jira', 'github', 'granola'] as const)
      await ctx.db.insert('mcpConnections', {
        userId: USER,
        connectionId: `conn-${server}`,
        server,
        serverUrl: `https://${server}.test`,
        authKind: 'oauth',
        status: 'connected',
        scopes: [],
        includeInBrief: true,
        includeInSearch: true,
        createdAt: at,
        updatedAt: at,
      });
    await ctx.db.insert('cloudFileConnections', {
      userId: USER,
      connectionId: DRIVE,
      provider: 'google_drive',
      accountKey: 'nora',
      status: 'connected',
      scopes: [],
      createdAt: at,
      updatedAt: at,
    });
    await ctx.db.insert('albatrossNotificationPreferences', {
      userId: USER,
      timezone: TIMEZONE,
      eveningCheckinEnabled: true,
      eveningCheckinLocalTime: '19:00',
      inAppEnabled: true,
      webPushEnabled: false,
      emailFallbackEnabled: false,
      emailFallbackDelayMinutes: 90,
      createdAt: at,
      updatedAt: at,
    });
    await ctx.db.insert('userDocs', {
      userId: USER,
      kind: 'needsYouFlag',
      key: 'default',
      doc: { rulesVersion: OBLIGATION_RULES_VERSION, enabled: true },
      createdAt: at,
      updatedAt: at,
    });
  });
}
