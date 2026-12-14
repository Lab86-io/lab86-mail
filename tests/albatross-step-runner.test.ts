import { afterEach, beforeEach, describe, expect, mock, spyOn, test } from 'bun:test';
import { getFunctionName } from 'convex/server';
import { z } from 'zod';
import * as execution from '../lib/ai/execution';
import { liftToolsForAgent } from '../lib/ai/loop';
import type { AgentConnector, AgentPage } from '../lib/albatross/browser-agent';
import { RunModelStepStall } from '../lib/albatross/run-model-stream';
import {
  approvalKey,
  fallbackHandoff,
  isRetryableRunError,
  normalizeHandoff,
  RUN_MODEL_STEP_TIMEOUT_MS,
  runStepRun,
  STEP_CHECK_COPY,
  type StepRunnerDependencies,
} from '../lib/albatross/step-runner';
import type { SecureItemView } from '../lib/secure/contract';
import { createSecureRunAccess, type SecureRunAccess } from '../lib/secure/runner-access';
import type { SecureInventoryEntry } from '../lib/secure/store';
import * as registry from '../lib/tools/registry';

// The runner end to end, with a fake model that calls the run's tools the way
// a real model would. Convex, the gateway, and the browser are fakes.

/** The finished lines that the live writer sent. */
const loggedLines = (calls: any[]): string[] =>
  calls.flatMap((args) => (args.lines ?? []).flatMap((op: any) => (op.text && !op.open ? [op.text] : [])));

const name = (fn: any) => getFunctionName(fn);

const step = {
  key: 'step-1',
  identity: 'step:document:write the proposal',
  title: 'Write the proposal',
  detail: 'A one-page proposal for Dana.',
  url: 'https://venue.example/book',
  kind: 'document',
  stepMode: 'agent_does',
  doneWhen: 'The proposal document exists.',
  done: false,
};

const detail = {
  work: { _id: 'work-1', title: 'Proposal', rawText: 'Send the proposal to Dana' },
  plan: { outcome: 'Dana has the proposal' },
  execution: { guideSteps: [step], currentStep: step },
};

function claimedRun(overrides: Record<string, unknown> = {}) {
  return {
    _id: 'run-1',
    userId: 'user-1',
    workId: 'work-1',
    stepKey: 'step-1',
    stepIdentity: step.identity,
    stepTitle: step.title,
    trigger: 'user',
    attempts: 1,
    log: [],
    artifacts: [],
    ...overrides,
  };
}

interface Harness {
  deps: Partial<StepRunnerDependencies>;
  mutations: Array<{ fn: string; args: any }>;
  settled: () => any;
  calls: (fn: string) => any[];
  generateOptions: () => any;
}

type Behaviour = (options: any) => Promise<any>;

function harness(
  behaviour: Behaviour,
  options: {
    run?: Record<string, unknown> | null;
    detail?: any;
    verdict?: { satisfies: boolean; reason: string; unavailable?: boolean };
    pageVerdict?: { satisfies: boolean; reason: string; unavailable?: boolean };
    browser?: boolean;
    selection?: { account: string; threadId: string }[];
    monitoring?: boolean;
    heartbeatOk?: boolean;
    failReviewCheckpoint?: boolean;
    parent?: any;
    liveSession?: any;
    runtimes?: any[];
    page?: Partial<AgentPage>;
    steerNotes?: Array<Array<{ text: string }> | null>[] | Array<Array<{ text: string }> | null>;
    details?: any[];
    notes?: string[];
    secure?: SecureRunAccess | null;
    inventory?: SecureInventoryEntry[];
  } = {},
): Harness {
  const steerQueue = [...(options.steerNotes || [])];
  const mutations: Array<{ fn: string; args: any }> = [];
  let generateOptions: any;
  const page: AgentPage = {
    goto: async () => undefined,
    url: () => 'https://venue.example/book',
    title: async () => 'Book a room',
    snapshot: async () => '- heading "Book a room" [ref=e1]\n- button "Sign in" [ref=e2]',
    click: async () => undefined,
    fill: async () => undefined,
    select: async () => undefined,
    press: async () => undefined,
    back: async () => undefined,
    wait: async () => undefined,
    inputKind: async () => null,
    text: async () => 'Your booking reference is BK-42.',
    ...options.page,
  };
  const closed = mock(async () => undefined);
  const connector: AgentConnector = async () => ({ page: async () => page, close: closed });
  const deps: Partial<StepRunnerDependencies> = {
    convexMutation: (async (fn: any, args: any) => {
      const fnName = name(fn);
      mutations.push({ fn: fnName, args });
      switch (fnName) {
        case 'albatrossStepRuns:claim':
          return options.run === null ? null : claimedRun(options.run || {});
        case 'albatrossStepRuns:progress':
          if (args.fileReviews && options.failReviewCheckpoint) throw Error('offline');
          return true;
        case 'albatrossStepRuns:heartbeat':
          return options.heartbeatOk ?? true;
        case 'albatrossStepRuns:settle':
          return {
            state: args.error && !args.outcome ? 'failed' : args.outcome === 'done' ? 'done' : 'handed_off',
          };
        case 'albatrossWork:enqueueApproval':
          return 'approval-1';
        case 'albatrossWorkV2:upsertQuestion':
          return 'question-1';
        case 'albatrossNotifications:queueStepRunHandoff':
          return { created: true, notificationId: 'note-1' };
        case 'albatrossStepRuns:takeSteerNotes': {
          const next = steerQueue.shift();
          return next === null ? null : next || [];
        }
        default:
          return true;
      }
    }) as any,
    convexQuery: (async (fn: any) => {
      switch (name(fn)) {
        case 'mailAgents:selectionForRun':
          return options.selection
            ? { threads: options.selection, monitoring: options.monitoring ?? false }
            : null;
        case 'albatrossWorkV2:workDetail':
          return options.detail === undefined ? detail : options.detail;
        case 'albatrossStepRuns:get':
          return options.parent ?? null;
        case 'albatrossBrowserSessions:activeSessionForWork':
          return options.liveSession ?? null;
        default:
          return null;
      }
    }) as any,
    resolveAgentRuntimes: (async () =>
      options.runtimes || [
        { provider: 'openrouter', modelName: 'openai/gpt-5.5', model: {}, source: 'lab86' },
      ]) as any,
    generateText: (async (opts: any) => {
      generateOptions = opts;
      return behaviour(opts);
    }) as any,
    liftTools: (() => ({
      read_thread: {
        description: 'Read the source',
        inputSchema: z.object({}),
        execute: async (args: any) =>
          options.selection ? { ...args, messages: [{ messageId: 'e', body: 'Price $10' }] } : { ok: true },
      },
      save_draft: {
        description: 'Save a draft',
        inputSchema: z.object({}).passthrough(),
        execute: async (args: any) => ({
          ok: true,
          draft: { id: 'draft-1', subject: args.subject, account: 'acct-1' },
        }),
      },
      word_document_create: {
        description: 'Create a Word document',
        inputSchema: z.object({}).passthrough(),
        execute: async (args: any) => ({
          ok: true,
          documentId: 'word-1',
          title: args.title,
          sourceRefs: args.sourceRefs,
        }),
      },
      document_create: {
        description: 'Create a document',
        inputSchema: z.object({}).passthrough(),
        execute: async (args: any) => ({
          ok: true,
          documentId: 'doc-1',
          title: args.title,
          openPath: '/documents/doc-1',
        }),
      },
      calendar_create_event: {
        description: 'Create an event',
        inputSchema: z.object({}).passthrough(),
        execute: async () => ({ ok: true, eventId: 'event-1' }),
      },
      archive_thread: {
        description: 'not for runs',
        inputSchema: z.object({}),
        execute: async () => ({ ok: true }),
      },
    })) as any,
    pausedRisks: (async () => new Set()) as any,
    resolveTimezone: (async () => 'America/New_York') as any,
    evidenceSatisfies: (async (input: any) =>
      input.source !== 'run' && options.pageVerdict
        ? options.pageVerdict
        : options.verdict || { satisfies: true, reason: 'The document exists.' }) as any,
    completeWorkStep: mock(async () => ({ ok: true })) as any,
    browserConfigured: () => options.browser === true,
    createBrowserSession: (async () => ({
      sessionId: 'bb-1',
      connectUrl: 'wss://x',
      liveViewUrl: 'https://live',
      replayUrl: 'https://replay',
    })) as any,
    sessionOptions: (async () => ({ contextId: 'ctx-1', persist: true, writerToken: 'writer-1' })) as any,
    bindWriter: mock(async () => true) as any,
    releaseWriter: mock(async () => undefined) as any,
    releaseBrowserSession: mock(async () => undefined) as any,
    connectUrl: (id: string) => `wss://connect/${id}`,
    connector,
    notify: mock(async () => ({ ok: true })),
    recordUsage: mock(async () => undefined) as any,
    heartbeatMs: 60_000,
    reportError: mock(() => undefined),
    readUser: async () => ({ name: 'Sam Rivera', email: 'sam.rivera@example.com' }),
    listDetails: (async () => options.details ?? []) as any,
    readThreadNotes: async () => options.notes ?? [],
    secureAccess: () => options.secure ?? null,
    secureInventory: async () => options.inventory ?? [],
  };
  return {
    deps,
    mutations,
    settled: () => mutations.filter((entry) => entry.fn === 'albatrossStepRuns:settle').at(-1)?.args,
    calls: (fn: string) => mutations.filter((entry) => entry.fn === fn).map((entry) => entry.args),
    generateOptions: () => generateOptions,
  };
}

const usage = { inputTokens: 100, outputTokens: 50 };

const savedEnv: Record<string, string | undefined> = {};
beforeEach(() => {
  for (const key of ['LAB86_STEP_RUNS', 'LAB86_STEP_RUN_COST_BUDGET_USD', 'LAB86_STEP_RUN_TIME_BUDGET_MS'])
    savedEnv[key] = process.env[key];
  delete process.env.LAB86_STEP_RUNS;
  delete process.env.LAB86_STEP_RUN_COST_BUDGET_USD;
  delete process.env.LAB86_STEP_RUN_TIME_BUDGET_MS;
});
afterEach(() => {
  for (const [key, value] of Object.entries(savedEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe('runStepRun', () => {
  test('a lost claim does nothing', async () => {
    const h = harness(async () => ({}), { run: null });
    expect(await runStepRun('user-1', 'run-1', h.deps)).toEqual({ state: null });
    expect(h.settled()).toBeUndefined();
  });

  test('a switched-off feature, a missing step, and a done step settle at once', async () => {
    process.env.LAB86_STEP_RUNS = 'off';
    const off = harness(async () => ({}));
    await runStepRun('user-1', 'run-1', off.deps);
    expect(off.settled()).toMatchObject({ error: 'Step runs are off.' });
    delete process.env.LAB86_STEP_RUNS;

    const missing = harness(async () => ({}), {
      detail: { work: detail.work, execution: { guideSteps: [] } },
    });
    await runStepRun('user-1', 'run-1', missing.deps);
    expect(missing.settled()).toMatchObject({ error: 'This step is no longer in the plan.' });

    const done = harness(async () => ({}), {
      detail: { ...detail, execution: { guideSteps: [{ ...step, done: true }] } },
    });
    await runStepRun('user-1', 'run-1', done.deps);
    expect(done.settled()).toMatchObject({ outcome: 'done', summary: 'The step was already done.' });
  });

  test('selected mail is checked at execution and a partial read cannot close the assignment', async () => {
    const pair = { account: 'one', threadId: 'thread' };
    const selected = {
      ...detail,
      work: {
        ...detail.work,
        nextSelectionCheck: 1234,
        agentAssignment: { mode: 'research', selection: { threads: [pair] } },
      },
    };
    const gone = harness(
      async () => {
        throw Error('must not run');
      },
      { detail: selected },
    );
    await runStepRun('user-1', 'run-1', gone.deps);
    expect(gone.settled().error).toContain('selected mail changed');
    for (const complete of [false, true]) {
      const h = harness(
        async (opts) => {
          expect(opts.system).toContain('Read every selected thread');
          expect(opts.tools.save_draft).toBeUndefined();
          expect(await opts.tools.read_thread.execute({ ...pair, account: 'other' })).toMatchObject({
            ok: false,
          });
          if (complete)
            expect(await opts.tools.read_thread.execute(pair)).toMatchObject({ incomplete: false });
          await opts.tools.step_handoff.execute({ outcome: 'done', summary: 'Costs $10' });
          return { text: 'Costs $10', usage, totalUsage: usage };
        },
        { detail: selected, selection: [pair], monitoring: true },
      );
      await runStepRun('user-1', 'run-1', h.deps);
      expect(h.settled().outcome).toBe(complete ? 'ready_for_you' : 'your_turn');
      expect(h.settled().summary).toContain(complete ? 'Costs' : 'could not be fully checked');
    }
  });
  test('losing access after the last read suppresses the proposed result and its notification', async () => {
    const pair = { account: 'primary', threadId: 'quote' };
    let available = true;
    const h = harness(
      async ({ tools }) => {
        expect(await tools.read_thread.execute(pair)).toMatchObject({ incomplete: false });
        await tools.step_handoff.execute({ outcome: 'done', summary: 'The quoted price is $10.' });
        // The filing moves while the model is finishing its response.
        available = false;
        return { text: '', usage, totalUsage: usage };
      },
      {
        run: { trigger: 'conductor' },
        get selection() {
          return available ? [pair] : undefined;
        },
        detail: {
          ...detail,
          work: {
            ...detail.work,
            agentAssignment: { mode: 'research', selection: { threads: [pair] } },
          },
        },
      },
    );
    expect(await runStepRun('user-1', 'run-1', h.deps)).toEqual({ state: 'failed' });
    expect(h.settled().error).toContain('selected mail is no longer available');
    expect(h.settled().summary).toBeUndefined();
    expect(h.deps.completeWorkStep).not.toHaveBeenCalled();
    expect(h.calls('albatrossNotifications:queueStepRunHandoff')).toHaveLength(0);
    expect(h.deps.notify).not.toHaveBeenCalled();
  });

  test('only opted-in investigations consult related mail and prepare new private files, never on a recheck', async () => {
    const pair = { account: 'primary', threadId: 'thread' };
    const other = { account: 'secondary', threadId: 'thread' };
    for (const automatic of [false, true]) {
      const h = harness(
        async (opts) => {
          expect(opts.tools.save_draft).toBeUndefined();
          expect(opts.tools.calendar_create_event).toBeUndefined();
          expect(await opts.tools.read_thread.execute(other)).toMatchObject({ ok: false });
          await opts.tools.read_thread.execute(pair);
          expect(await opts.tools.read_thread.execute(other)).toMatchObject(other);
          if (automatic) expect(opts.tools.document_create).toBeUndefined();
          else {
            expect(
              await opts.tools.document_create.execute({ title: 'private', publishToGoogle: true }),
            ).toMatchObject({ ok: false });
            expect(await opts.tools.document_create.execute({ title: 'Report' })).toMatchObject({ ok: true });
            expect(
              await opts.tools.word_document_create.execute({ title: 'Report', sourceRefs: [other] }),
            ).toMatchObject({
              ok: true,
              sourceRefs: [{ kind: 'mail', accountId: pair.account, id: pair.threadId }],
            });
          }
          await opts.tools.step_handoff.execute({
            outcome: 'your_turn',
            summary: automatic ? 'No material change.' : 'Prepared the report.',
            next: { kind: 'review', label: 'Review', detail: 'Review findings.' },
          });
          return { text: '', usage, totalUsage: usage };
        },
        {
          selection: [pair],
          run: { trigger: automatic ? 'conductor' : 'user' },
          detail: {
            ...detail,
            work: {
              ...detail.work,
              agentAssignment: {
                mode: 'research',
                selection: { threads: [pair], related: true, prepare: true, budget: 1 },
              },
            },
          },
        },
      );
      await runStepRun('user-1', 'run-1', h.deps);
      expect(h.settled().summary).toBe(automatic ? 'No material change.' : 'Prepared the report.');
      if (automatic) expect(h.calls('albatrossNotifications:queueStepRunHandoff')).toHaveLength(0);
    }
  });
  test('a partial handoff retains the findings, next action and named missing evidence', async () => {
    const pair = { account: 'one', threadId: 'thread' };
    const other = { ...pair, threadId: 'unavailable' };
    const next = { kind: 'review', label: 'Check attachment', detail: 'Open the missing terms.' };
    for (const warning of [undefined, 'The saved contract has unfilled fields.']) {
      const h = harness(
        async ({ tools }) => {
          await tools.read_thread.execute(pair);
          const partial = {
            outcome: 'your_turn',
            summary: 'The quote is $10.',
            next,
            unsure: ['Missing terms.pdf'],
          };
          expect(await tools.step_handoff.execute(partial)).toEqual({ ok: true });
          return { text: '', usage, totalUsage: usage };
        },
        {
          selection: [pair, other],
          run: warning
            ? {
                attempts: 2,
                fileReviews: [
                  {
                    id: 'contract',
                    revision: 1,
                    warning,
                    unpublished: false,
                    url: '/?view=files&office=contract',
                  },
                ],
              }
            : {},
          detail: {
            ...detail,
            work: {
              ...detail.work,
              agentAssignment: { mode: 'research', selection: { threads: [pair, other] } },
            },
          },
        },
      );
      await runStepRun('user-1', 'run-1', h.deps);
      expect(h.settled().summary).toBe('The quote is $10.');
      if (warning) {
        expect(h.settled()).toMatchObject({
          outcome: 'ready_for_you',
          next: {
            kind: 'review_document',
            detail: warning,
            target: { id: 'contract', url: '/?view=files&office=contract' },
          },
        });
        expect(h.settled().unsure).toContain(warning);
        expect(h.deps.completeWorkStep).not.toHaveBeenCalled();
      } else {
        expect(h.settled()).toMatchObject({ outcome: 'your_turn', next });
      }
      expect(h.settled().unsure).toContain('Missing terms.pdf');
      expect(h.settled().unsure.join(' ')).toContain('could not be fully checked');
    }
  });

  test('settlement uses current monitoring status and only quiets accepted no-change handoffs', async () => {
    const pair = { account: 'one', threadId: 'thread' };
    for (const state of ['stopped', 'watching', 'uncertain', 'fallback'] as const) {
      let watching = true;
      const h = harness(
        async ({ tools }) => {
          await tools.read_thread.execute(pair);
          const summary = state === 'stopped' ? 'Terms changed.' : 'No material change.';
          if (state !== 'fallback')
            await tools.step_handoff.execute({
              outcome: 'done',
              summary,
              ...(state === 'uncertain'
                ? { unsure: ['  Calendar unavailable  ', 'Calendar unavailable'] }
                : {}),
            });
          watching = state !== 'stopped';
          return { text: summary, usage, totalUsage: usage };
        },
        {
          selection: [pair],
          get monitoring() {
            return watching;
          },
          run: { trigger: 'conductor' },
          detail: {
            ...detail,
            work: {
              ...detail.work,
              nextSelectionCheck: 1234,
              agentAssignment: { mode: 'research', selection: { threads: [pair] } },
            },
          },
        },
      );
      if (state === 'uncertain')
        h.deps.notify = async () => {
          throw Error('offline');
        };
      await runStepRun('user-1', 'run-1', h.deps);
      const monitoring = state === 'watching' || state === 'uncertain';
      if (state === 'uncertain') {
        expect(h.settled().unsure).toEqual(['Calendar unavailable']);
        expect(h.deps.reportError).toHaveBeenCalledWith(
          '[step-runner] handoff notice failed',
          'run-1',
          expect.anything(),
        );
        expect(h.calls('albatrossStepRuns:settle')).toHaveLength(1);
      }
      expect(h.settled().outcome).toBe(
        state === 'fallback' ? 'stopped' : monitoring ? 'ready_for_you' : 'done',
      );
      expect(h.settled().next?.detail?.includes('Monitoring is still active') ?? false).toBe(monitoring);
      expect(h.calls('albatrossNotifications:queueStepRunHandoff')).toHaveLength(
        state === 'watching' ? 0 : 1,
      );
    }
  });

  test('a lifted write reads the saved revision and blocks completion on a broken spreadsheet', async () => {
    const h = harness(async ({ tools }) => {
      const written = await tools.document_create.execute({ kind: 'sheet', title: 'Budget' });
      expect(written.reviewWarning).toContain('spreadsheet');
      await tools.step_handoff.execute({ outcome: 'done', summary: 'All done' });
      return { text: '', usage, totalUsage: usage };
    });
    h.deps.liftTools = liftToolsForAgent;
    const checkpoint = spyOn(execution, 'executeCheckpointedTool').mockImplementation((_input, invoke) =>
      invoke('test-key'),
    );
    const tool = spyOn(registry, 'invokeTool').mockImplementation(async (t) => {
      if (t.name === 'document_create')
        return { ok: true, documentId: 'sheet', title: 'Budget', kind: 'sheet', revision: 1 };
      if (t.name === 'document_get')
        return { text: '#DIV/0!', document: { kind: 'sheet', documentId: 'sheet', currentRevision: 1 } };
      throw Error('Unexpected tool');
    });
    try {
      await runStepRun('user-1', 'run-1', h.deps);
      expect(tool.mock.calls.map(([t]) => t.name)).toEqual(['document_create', 'document_get']);
      expect(tool.mock.calls[1][1]).toEqual({ documentId: 'sheet' });
      expect(h.settled()).toMatchObject({
        outcome: 'ready_for_you',
        next: { kind: 'review_document', target: { id: 'sheet' } },
      });
      expect(h.settled().summary).toContain('spreadsheet');
      expect(h.deps.completeWorkStep).not.toHaveBeenCalled();
      const updates = h.calls('albatrossStepRuns:progress').filter((row) => row.fileReviews);
      expect(updates[0].fileReviews[0].warning).toContain('Could not verify');
      expect(updates.at(-1).fileReviews[0].warning).toContain('spreadsheet');
      expect(h.settled().fileReviews).toEqual(updates.at(-1).fileReviews);

      // Lose the progress write as well as the provider response. The retry
      // still has to carry the warning through settlement.
      const first = harness(
        async ({ tools }) => {
          await tools.document_create.execute({ kind: 'sheet', title: 'Budget' });
          throw Object.assign(Error('upstream'), { statusCode: 503 });
        },
        { failReviewCheckpoint: true },
      );
      first.deps.liftTools = liftToolsForAgent;
      await runStepRun('user-1', 'run-1', first.deps);
      expect(first.settled().retryable).toBe(true);
      const fileReviews = first.settled().fileReviews;
      expect(fileReviews).toEqual(updates.at(-1).fileReviews);
      expect(first.deps.reportError).toHaveBeenCalledWith(
        '[step-runner] file review checkpoint failed',
        'run-1',
        expect.anything(),
      );
      for (const done of [false, true]) {
        const retry = harness(
          async ({ tools }) => {
            await tools.step_handoff.execute({ outcome: 'done', summary: 'All done' });
            return { text: '', usage, totalUsage: usage };
          },
          {
            run: {
              attempts: 2,
              fileReviews,
              artifacts: [{ kind: 'document', id: 'sheet', title: 'Budget', url: '/budget' }],
            },
            detail: { ...detail, execution: { ...detail.execution, guideSteps: [{ ...step, done }] } },
          },
        );
        await runStepRun('user-1', 'run-1', retry.deps);
        expect(retry.settled()).toMatchObject({
          outcome: 'ready_for_you',
          next: { kind: 'review_document', target: { id: 'sheet', url: '/budget' } },
        });
        expect(retry.settled().summary).toContain('spreadsheet');
        expect(retry.deps.completeWorkStep).not.toHaveBeenCalled();
      }
    } finally {
      tool.mockRestore();
      checkpoint.mockRestore();
    }
  });

  test('mail investigations can read sources and hand off, even on resume, without write tools', async () => {
    for (const goal of [false, true]) {
      const h = harness(
        async (opts) => {
          expect(opts.system).toContain('Read-only mail investigation');
          expect(opts.tools.read_thread).toBeDefined();
          expect(opts.tools.step_handoff).toBeDefined();
          for (const key of [
            'browser_open',
            'secure_fetch',
            'save_draft',
            'calendar_create_event',
            'document_create',
            'goal_update',
          ]) {
            expect(opts.tools[key]).toBeUndefined();
          }
          await opts.tools.step_handoff.execute({
            outcome: 'your_turn',
            summary: 'Two options',
            next: { kind: 'review', label: 'Review', detail: 'Choose between them.' },
          });
          return { text: '', usage, totalUsage: usage };
        },
        {
          detail: { ...detail, work: { ...detail.work, agentAssignment: { mode: 'research' } } },
          run: claimedRun(goal ? { goal: true, stepKey: 'goal', trigger: 'resume' } : {}),
          browser: true,
        },
      );
      expect(await runStepRun('user-1', 'run-1', h.deps)).toEqual({ state: 'handed_off' });
      expect(h.settled().summary).toBe('Two options');
    }
  });

  test('a draft becomes a ready-for-you handoff that opens the draft', async () => {
    const h = harness(async (opts) => {
      expect(Object.keys(opts.tools)).not.toContain('archive_thread');
      expect(Object.keys(opts.tools)).not.toContain('browser_open');
      await opts.tools.save_draft.execute({ subject: 'The proposal', to: 'dana@example.test', body: 'Hi' });
      await opts.tools.step_handoff.execute({
        outcome: 'ready_for_you',
        summary: 'I wrote the proposal and saved a draft to Dana.',
        next: { kind: 'review_draft', label: 'Read and send', detail: 'Read the draft and send it.' },
      });
      opts.onStepFinish?.({ usage });
      return { text: '', usage, totalUsage: usage };
    });
    const result = await runStepRun('user-1', 'run-1', h.deps);
    expect(result).toEqual({ state: 'handed_off' });
    const settled = h.settled();
    expect(settled).toMatchObject({
      outcome: 'ready_for_you',
      next: {
        kind: 'review_draft',
        label: 'Read and send',
        target: { kind: 'draft', id: 'draft-1', accountId: 'acct-1' },
      },
    });
    expect(settled.budget.calls).toBe(1);
    expect(settled.budget.costUsd).toBeGreaterThan(0);
    const lines = loggedLines(h.calls('albatrossStepRuns:progress'));
    expect(lines).toContain('Started on the step.');
    expect(lines).toContain('Saved a draft: “The proposal”.');
    expect(h.calls('albatrossStepRuns:progress').some((args) => args.artifact?.kind === 'draft')).toBe(true);
    expect(h.deps.recordUsage).toHaveBeenCalled();
    // A quick user run does not notify.
    expect(h.calls('albatrossNotifications:queueStepRunHandoff')).toEqual([]);
    expect(h.generateOptions().system).toContain('[THIS STEP] Write the proposal');
  });

  test('an automatic run notifies at its handoff', async () => {
    const h = harness(
      async (opts) => {
        await opts.tools.step_handoff.execute({
          outcome: 'your_turn',
          summary: 'I found the form.',
          next: { kind: 'do_offline', label: 'Sign it', detail: 'Sign the form and mail it.' },
        });
        return { text: '', usage };
      },
      { run: { trigger: 'conductor' } },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.calls('albatrossNotifications:queueStepRunHandoff')[0]).toMatchObject({
      workId: 'work-1',
      runId: 'run-1',
      title: 'Sign it: Write the proposal',
    });
    expect(h.deps.notify).toHaveBeenCalledWith('user-1', 'note-1');
  });

  test('done passes the proof check, attaches the proof, and checks the step', async () => {
    const h = harness(async (opts) => {
      await opts.tools.document_create.execute({ title: 'Proposal for Dana' });
      await opts.tools.step_handoff.execute({
        outcome: 'done',
        summary: 'I wrote the proposal.',
        evidence: 'The document "Proposal for Dana" exists.',
      });
      return { text: '', usage };
    });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.calls('albatrossWorkV2:attachProof')[0]).toMatchObject({
      sourceKind: 'step_run',
      sourceId: 'run-1',
      trust: 'inferred',
      stepIdentity: step.identity,
      // The agent's own account checks the step but never closes the Work.
      settleContract: false,
    });
    expect(h.deps.completeWorkStep).toHaveBeenCalledWith({
      userId: 'user-1',
      workId: 'work-1',
      stepKey: 'step-1',
      source: 'evidence',
    });
    expect(h.settled()).toMatchObject({ outcome: 'done' });
  });

  test('a done claim the gate refuses becomes "Check the result"', async () => {
    const h = harness(
      async (opts) => {
        await opts.tools.document_create.execute({ title: 'Proposal for Dana' });
        await opts.tools.step_handoff.execute({ outcome: 'done', summary: 'I wrote it.' });
        return { text: '', usage };
      },
      { verdict: { satisfies: false, reason: 'No proof.' } },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.calls('albatrossWorkV2:attachProof')).toEqual([]);
    expect(h.deps.completeWorkStep).not.toHaveBeenCalled();
    expect(h.settled()).toMatchObject({
      outcome: 'ready_for_you',
      next: {
        kind: 'review_document',
        label: 'Check the result',
        target: { kind: 'document', id: 'doc-1', url: '/documents/doc-1' },
      },
    });
  });

  test('a question becomes a Work question that the handoff points at', async () => {
    const h = harness(async (opts) => {
      await opts.tools.step_handoff.execute({
        outcome: 'needs_answer',
        summary: 'I found two venues.',
        question: {
          prompt: 'Which venue?',
          options: [
            { id: 'a', label: 'Hall A' },
            { id: 'b', label: 'Hall B' },
          ],
        },
      });
      return { text: '', usage };
    });
    // next is required by the tool for every outcome but done; a missing one is refused.
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toMatchObject({ outcome: 'stopped' });

    const answered = harness(async (opts) => {
      await opts.tools.step_handoff.execute({
        outcome: 'needs_answer',
        summary: 'I found two venues.',
        next: { kind: 'answer', label: 'Answer', detail: 'Pick one.' },
        question: { prompt: 'Which venue?', options: [{ id: 'a', label: 'Hall A' }] },
      });
      return { text: '', usage };
    });
    await runStepRun('user-1', 'run-1', answered.deps);
    expect(answered.calls('albatrossWorkV2:upsertQuestion')[0]).toMatchObject({
      workId: 'work-1',
      kind: 'clarification',
      prompt: 'Which venue?',
      options: [{ id: 'a', label: 'Hall A' }],
    });
    expect(answered.settled()).toMatchObject({
      outcome: 'needs_answer',
      next: { kind: 'answer', target: { kind: 'question', id: 'question-1' } },
    });
  });

  test('an invite with attendees waits in the approval queue', async () => {
    const h = harness(async (opts) => {
      const result = await opts.tools.calendar_create_event.execute({
        account: 'acct-1',
        title: 'Review with Dana',
        attendees: [{ email: 'dana@example.test' }],
      });
      expect(result).toMatchObject({ status: 'queued_for_approval', approvalId: 'approval-1' });
      await opts.tools.step_handoff.execute({
        outcome: 'ready_for_you',
        summary: 'I prepared the invite.',
        next: {
          kind: 'approve',
          label: 'Approve the invite',
          detail: 'Approve it and Dana gets the invite.',
        },
      });
      return { text: '', usage };
    });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.calls('albatrossWork:enqueueApproval')[0]).toMatchObject({
      kind: 'calendar_invite',
      intentId: 'work-1',
      toolName: 'calendar_create_event',
      operationBatchId: 'run-1',
      artifactKind: 'step_run',
    });
    // Who gets it, next to where it came from, so the row can be decided as it stands.
    expect(h.calls('albatrossWork:enqueueApproval')[0].detail).toMatch(/^To .+\. .*From the step "[^"]+"\.$/);
    expect(h.settled().next.target).toEqual({ kind: 'approval', id: 'approval-1' });
  });

  test('no handoff call falls back to the work it made', async () => {
    const h = harness(async () => ({ text: 'I looked at the venues.', usage }));
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toMatchObject({
      outcome: 'stopped',
      summary: 'I looked at the venues.',
      next: { kind: 'continue', label: 'Continue' },
    });
  });

  test('the cost limit stops the run with "Continue"', async () => {
    process.env.LAB86_STEP_RUN_COST_BUDGET_USD = '0.000001';
    const h = harness(async (opts) => {
      opts.onStepFinish?.({ usage: { inputTokens: 100_000, outputTokens: 10_000 } });
      opts.abortSignal.throwIfAborted();
      return { text: '', usage };
    });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toMatchObject({
      outcome: 'stopped',
      next: { kind: 'continue' },
      budget: { exhausted: 'cost' },
    });
  });

  test('the time limit stops the run with "Continue"', async () => {
    process.env.LAB86_STEP_RUN_TIME_BUDGET_MS = '1';
    const h = harness(
      (opts) =>
        new Promise((_, reject) => {
          opts.abortSignal.addEventListener('abort', () => reject(opts.abortSignal.reason));
        }),
    );
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toMatchObject({ outcome: 'stopped', budget: { exhausted: 'time' } });
  });

  test('a cancelled run stops at its next heartbeat and settles nothing', async () => {
    const h = harness(
      (opts) =>
        new Promise((_, reject) => {
          opts.abortSignal.addEventListener('abort', () => reject(opts.abortSignal.reason));
        }),
      { heartbeatOk: false },
    );
    h.deps.heartbeatMs = 5;
    expect(await runStepRun('user-1', 'run-1', h.deps)).toEqual({ state: 'cancelled' });
    expect(h.settled()).toBeUndefined();
  });

  test('a provider failure before any work fails over; a later failure settles retryable', async () => {
    const calls: string[] = [];
    const failover = harness(
      async (opts) => {
        calls.push(opts.model.id);
        if (opts.model.id === 'primary') throw Object.assign(new Error('upstream'), { statusCode: 503 });
        await opts.tools.step_handoff.execute({
          outcome: 'ready_for_you',
          summary: 'Done on the fallback.',
          next: { kind: 'review', label: 'Open', detail: 'Open it.' },
        });
        return { text: '', usage };
      },
      {
        runtimes: [
          { provider: 'openrouter', modelName: 'openai/gpt-5.5', model: { id: 'primary' }, source: 'lab86' },
          {
            provider: 'openrouter',
            modelName: 'anthropic/claude-sonnet-4.6',
            model: { id: 'fallback' },
            source: 'lab86',
          },
        ],
      },
    );
    await runStepRun('user-1', 'run-1', failover.deps);
    expect(calls).toEqual(['primary', 'fallback']);
    expect(failover.settled()).toMatchObject({ outcome: 'ready_for_you' });

    const failing = harness(async (opts) => {
      await opts.tools.save_draft.execute({ subject: 'x' });
      throw Object.assign(new Error('upstream'), { statusCode: 503 });
    });
    await runStepRun('user-1', 'run-1', failing.deps);
    expect(failing.settled()).toMatchObject({ error: 'The run failed. Try again.', retryable: true });
  });

  test('no model access settles with the gateway message and no retry', async () => {
    const h = harness(async () => ({}));
    h.deps.resolveAgentRuntimes = (async () => {
      throw Object.assign(new Error('This month’s Intelligence chat budget is used up.'), {
        name: 'AiAccessError',
      });
    }) as any;
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toEqual(
      expect.objectContaining({ error: 'This month’s Intelligence chat budget is used up.' }),
    );
    expect(h.settled().retryable).toBeUndefined();
  });

  test('the shared browser opens with saved sign-ins and goes to the user at sign-in', async () => {
    const h = harness(
      async (opts) => {
        const opened = await opts.tools.browser_open.execute({ url: 'https://venue.example/book' });
        expect(opened).toMatchObject({ ok: true, title: 'Book a room' });
        const refused = await opts.tools.browser_click.execute({ ref: 'e1' });
        expect(refused).toMatchObject({ ok: true });
        await opts.tools.step_handoff.execute({
          outcome: 'your_turn',
          summary: 'I opened the booking page.',
          next: { kind: 'sign_in', label: 'Sign in', detail: 'Sign in on the page, then press Continue.' },
        });
        return { text: '', usage };
      },
      { browser: true },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.calls('albatrossBrowserSessions:openSession')[0]).toMatchObject({
      workId: 'work-1',
      sessionId: 'bb-1',
      stepKey: 'step-1',
    });
    expect(h.calls('albatrossStepRuns:progress').some((args) => args.browserSessionId === 'bb-1')).toBe(true);
    const statuses = h.calls('albatrossBrowserSessions:setSessionStatus');
    expect(statuses[0]).toMatchObject({ status: 'agent' });
    expect(statuses.at(-1)).toMatchObject({
      status: 'user',
      statusDetail: 'Sign in on the page, then press Continue.',
    });
    expect(h.settled().next.target).toEqual({ kind: 'session', id: 'bb-1' });
  });

  test('Continue cannot report done while the parent file still needs publishing', async () => {
    const fileReviews = [{ id: 'deck', revision: 2, unpublished: true, url: '/?view=files&document=deck' }];
    const h = harness(
      async ({ tools }) => {
        await tools.step_handoff.execute({ outcome: 'done', summary: 'Published.' });
        return { text: '', usage };
      },
      {
        run: { trigger: 'resume', parentRunId: 'parent', fileReviews },
        parent: { summary: 'Paused at the cost limit.', artifacts: [] },
      },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toMatchObject({
      outcome: 'ready_for_you',
      fileReviews,
      next: { kind: 'review_document', target: { id: 'deck', url: fileReviews[0].url } },
    });
    expect(h.settled().summary).toContain('Publishing did not finish');
    expect(h.deps.completeWorkStep).not.toHaveBeenCalled();
  });

  test('a resumed run reads the earlier run and keeps its open browser', async () => {
    const h = harness(
      async (opts) => {
        await opts.tools.step_handoff.execute({
          outcome: 'ready_for_you',
          summary: 'I finished the form.',
          next: {
            kind: 'finish_on_page',
            label: 'Check and submit',
            detail: 'Check the form and submit it.',
          },
        });
        return { text: '', usage };
      },
      {
        browser: true,
        run: {
          trigger: 'resume',
          parentRunId: 'run-0',
          browserSessionId: 'bb-9',
          resumeNote: 'I signed in.',
        },
        parent: {
          summary: 'I opened the booking page.',
          log: [{ text: 'Opened venue.example.' }],
          next: { kind: 'sign_in', label: 'Sign in', detail: 'Sign in.' },
          artifacts: [],
        },
        liveSession: { sessionId: 'bb-9', status: 'user' },
      },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    const system = h.generateOptions().system;
    expect(system).toContain('The earlier run on this step');
    expect(system).toContain('I opened the booking page.');
    expect(system).toContain('I signed in.');
    expect(system).toContain('The shared browser is open from the earlier run.');
    expect(h.generateOptions().messages[0].content).toContain('Continue the step');
    expect(h.settled().next.target).toEqual({ kind: 'session', id: 'bb-9' });
  });
});

describe('review fixes', () => {
  test('a step that stays with the user is refused at run time', async () => {
    const h = harness(async () => ({}), {
      detail: { ...detail, execution: { guideSteps: [{ ...step, stepMode: 'you_do_offline' }] } },
    });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toMatchObject({ error: 'This step stays with you.' });
    expect(h.generateOptions()).toBeUndefined();
  });

  test('a retried attempt sees what the first attempt did', async () => {
    const h = harness(
      async (opts) => {
        await opts.tools.step_handoff.execute({
          outcome: 'ready_for_you',
          summary: 'Done.',
          next: { kind: 'review', label: 'Open', detail: 'Open it.' },
        });
        return { text: '', usage };
      },
      {
        run: {
          attempts: 2,
          log: [{ at: 1, text: 'Saved a draft: “The proposal”.' }],
          artifacts: [{ kind: 'draft', id: 'draft-1', title: 'The proposal' }],
        },
      },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    const system = h.generateOptions().system;
    expect(system).toContain('An earlier attempt of this run stopped before it finished.');
    expect(system).toContain('Saved a draft: “The proposal”.');
    expect(system).toContain('draft: The proposal (id draft-1)');
  });

  test('an invite approval carries a dedupe key built from the call', async () => {
    const args = { account: 'acct-1', title: 'Review', attendees: [{ email: 'dana@example.test' }] };
    const h = harness(async (opts) => {
      await opts.tools.calendar_create_event.execute(args);
      await opts.tools.step_handoff.execute({
        outcome: 'ready_for_you',
        summary: 'I prepared the invite.',
        next: { kind: 'approve', label: 'Approve the invite', detail: 'Approve it.' },
      });
      return { text: '', usage };
    });
    await runStepRun('user-1', 'run-1', h.deps);
    const call = h.calls('albatrossWork:enqueueApproval')[0];
    expect(call.dedupe).toBe(true);
    expect(call.artifactId).toBe(`run-1:${approvalKey('calendar_create_event', args)}`);
  });

  test('approvalKey ignores key order and changes with the arguments', () => {
    expect(approvalKey('t', { a: 1, b: [{ c: 2, d: 3 }] })).toBe(
      approvalKey('t', { b: [{ d: 3, c: 2 }], a: 1 }),
    );
    expect(approvalKey('t', { a: 1 })).not.toBe(approvalKey('t', { a: 2 }));
    expect(approvalKey('t', { a: 1 })).not.toBe(approvalKey('u', { a: 1 }));
    expect(approvalKey('t', { a: 1 })).toMatch(/^[0-9a-f]{8}$/);
  });

  test('a run that lost its lease checks nothing off and tells nobody', async () => {
    const h = harness(
      async (opts) => {
        await opts.tools.step_handoff.execute({ outcome: 'done', summary: 'I wrote it.' });
        return { text: '', usage };
      },
      { heartbeatOk: false, run: { trigger: 'conductor' } },
    );
    expect(await runStepRun('user-1', 'run-1', h.deps)).toEqual({ state: 'cancelled' });
    expect(h.deps.completeWorkStep).not.toHaveBeenCalled();
    expect(h.calls('albatrossWorkV2:attachProof')).toEqual([]);
    expect(h.calls('albatrossNotifications:queueStepRunHandoff')).toEqual([]);
    expect(h.settled()).toBeUndefined();
  });

  test('"Verified on the page" needs the page alone to pass', async () => {
    const pageDone = (pageVerdict: { satisfies: boolean; reason: string }) =>
      harness(
        async (opts) => {
          await opts.tools.browser_open.execute({ url: 'https://venue.example/book' });
          await opts.tools.step_handoff.execute({
            outcome: 'done',
            summary: 'I booked the room.',
            evidence: 'Reference BK-42.',
          });
          return { text: '', usage };
        },
        { browser: true, pageVerdict },
      );
    const shown = pageDone({ satisfies: true, reason: 'The page shows BK-42.' });
    await runStepRun('user-1', 'run-1', shown.deps);
    expect(shown.calls('albatrossWorkV2:attachProof')[0]).toMatchObject({
      sourceKind: 'browser_session',
      sourceId: 'bb-1',
      trust: 'observed',
      settleContract: true,
    });
    expect(shown.deps.bindWriter).toHaveBeenCalledWith(
      'user-1',
      { contextId: 'ctx-1', persist: true, writerToken: 'writer-1' },
      'bb-1',
    );

    const notShown = pageDone({ satisfies: false, reason: 'No reference on the page.' });
    await runStepRun('user-1', 'run-1', notShown.deps);
    expect(notShown.calls('albatrossWorkV2:attachProof')[0]).toMatchObject({
      sourceKind: 'step_run',
      trust: 'inferred',
      settleContract: false,
    });
  });

  test('a session that fails to start gives the writer place back', async () => {
    const h = harness(
      async (opts) => {
        const opened = await opts.tools.browser_open.execute({ url: 'https://venue.example/book' });
        expect(opened).toMatchObject({ ok: false });
        await opts.tools.step_handoff.execute({
          outcome: 'your_turn',
          summary: 'The browser did not open.',
          next: { kind: 'do_offline', label: 'Book it', detail: 'Book the room yourself.' },
        });
        return { text: '', usage };
      },
      { browser: true },
    );
    h.deps.createBrowserSession = (async () => {
      throw new Error('Browserbase is down');
    }) as any;
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.deps.releaseWriter).toHaveBeenCalledWith('user-1', {
      contextId: 'ctx-1',
      persist: true,
      writerToken: 'writer-1',
    });
    expect(h.deps.bindWriter).not.toHaveBeenCalled();
  });
});

describe('review round two', () => {
  test('parallel browser calls in one step share one session', async () => {
    let sessions = 0;
    const h = harness(
      async (opts) => {
        const [a, b] = await Promise.all([
          opts.tools.browser_open.execute({ url: 'https://venue.example/a' }),
          opts.tools.browser_open.execute({ url: 'https://venue.example/b' }),
        ]);
        expect(a).toMatchObject({ ok: true });
        expect(b).toMatchObject({ ok: true });
        await opts.tools.step_handoff.execute({
          outcome: 'your_turn',
          summary: 'I opened the pages.',
          next: { kind: 'sign_in', label: 'Sign in', detail: 'Sign in, then press Continue.' },
        });
        return { text: '', usage };
      },
      { browser: true },
    );
    h.deps.createBrowserSession = (async () => {
      sessions += 1;
      return {
        sessionId: `bb-${sessions}`,
        connectUrl: 'wss://x',
        liveViewUrl: 'https://live',
        replayUrl: 'r',
      };
    }) as any;
    await runStepRun('user-1', 'run-1', h.deps);
    expect(sessions).toBe(1);
    expect(h.calls('albatrossBrowserSessions:openSession')).toHaveLength(1);
  });

  test('a failed bind rolls the new browser back', async () => {
    const h = harness(
      async (opts) => {
        expect(await opts.tools.browser_open.execute({ url: 'https://venue.example/a' })).toMatchObject({
          ok: false,
        });
        await opts.tools.step_handoff.execute({
          outcome: 'your_turn',
          summary: 'The browser did not open.',
          next: { kind: 'do_offline', label: 'Book it', detail: 'Book it yourself.' },
        });
        return { text: '', usage };
      },
      { browser: true },
    );
    h.deps.bindWriter = mock(async () => false) as any;
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.deps.releaseBrowserSession).toHaveBeenCalledWith('bb-1');
    expect(h.deps.releaseWriter).toHaveBeenCalled();
    expect(h.calls('albatrossBrowserSessions:openSession')).toEqual([]);
  });

  test('a heartbeat that fails twice is not a cancel: nothing is checked off, the handoff is kept', async () => {
    const h = harness(
      async (opts) => {
        await opts.tools.step_handoff.execute({ outcome: 'done', summary: 'I wrote it.' });
        return { text: '', usage };
      },
      { run: { trigger: 'conductor' } },
    );
    const base = h.deps.convexMutation!;
    h.deps.convexMutation = (async (fn: any, args: any) => {
      if (getFunctionName(fn) === 'albatrossStepRuns:heartbeat') throw new Error('Convex blinked');
      return (base as any)(fn, args);
    }) as any;
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.deps.completeWorkStep).not.toHaveBeenCalled();
    expect(h.calls('albatrossNotifications:queueStepRunHandoff')).toEqual([]);
    expect(h.settled()).toMatchObject({ outcome: 'ready_for_you', next: { label: 'Check the result' } });
  });

  test('one failed heartbeat call is retried', async () => {
    const h = harness(async (opts) => {
      await opts.tools.document_create.execute({ title: 'Proposal' });
      await opts.tools.step_handoff.execute({ outcome: 'done', summary: 'I wrote it.' });
      return { text: '', usage };
    });
    const base = h.deps.convexMutation!;
    let failures = 0;
    h.deps.convexMutation = (async (fn: any, args: any) => {
      if (getFunctionName(fn) === 'albatrossStepRuns:heartbeat' && failures === 0) {
        failures += 1;
        throw new Error('Convex blinked');
      }
      return (base as any)(fn, args);
    }) as any;
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.deps.completeWorkStep).toHaveBeenCalled();
    expect(h.settled()).toMatchObject({ outcome: 'done' });
  });
});

describe('a run shows its work as it happens', () => {
  const progress = (h: Harness) => h.calls('albatrossStepRuns:progress');
  const handOff = async (opts: any) => {
    await opts.tools.step_handoff.execute({
      outcome: 'ready_for_you',
      summary: 'I made a start.',
      next: { kind: 'review', label: 'Check', detail: 'Check it.' },
    });
    return { text: '', usage, totalUsage: usage };
  };

  test('the first line goes out right after the claim, before any read', async () => {
    const order: string[] = [];
    const h = harness(handOff);
    const mutate = h.deps.convexMutation as any;
    const read = h.deps.convexQuery as any;
    h.deps.convexMutation = (async (fn: any, args: any) => {
      order.push(name(fn));
      return mutate(fn, args);
    }) as any;
    // A read takes time: the line goes out while the first read still waits.
    h.deps.convexQuery = (async (fn: any, args: any) => {
      await new Promise((resolve) => setTimeout(resolve, 1));
      order.push(name(fn));
      return read(fn, args);
    }) as any;
    await runStepRun('user-1', 'run-1', h.deps);
    expect(order.slice(0, 3)).toEqual([
      'albatrossStepRuns:claim',
      'albatrossStepRuns:progress',
      'albatrossWorkV2:workDetail',
    ]);
    expect(progress(h)[0].lines).toEqual([{ text: 'Started on the step.' }]);
  });

  test('a retry of a run with earlier work says it continues', async () => {
    const h = harness(handOff, {
      run: { attempts: 2, log: [{ at: 1, text: 'Saved a draft: “The proposal”.' }] },
    });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(progress(h)[0].lines).toEqual([{ text: 'Continued the step.' }]);
  });

  test('a retry after a first call that did nothing starts fresh, not as a continuation', async () => {
    const h = harness(handOff, {
      run: { attempts: 2, log: [{ at: 1, text: 'Started on the step.' }] },
    });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(progress(h)[0].lines).toEqual([{ text: 'Started on the step.' }]);
    expect(h.generateOptions().system).not.toContain('An earlier attempt of this run stopped');
  });

  test('a tool at work has an open row, and its own line takes that place', async () => {
    let clock = 10_000;
    const h = harness(async (opts) => {
      // Past the write window, so the open row goes out at once.
      clock += 5_000;
      await opts.tools.document_create.execute({ title: 'The proposal' }, { toolCallId: 'call-1' });
      return handOff(opts);
    });
    await runStepRun('user-1', 'run-1', { ...h.deps, now: () => clock });
    const ops = progress(h).flatMap((args) => args.lines ?? []);
    expect(ops).toContainEqual({ key: 'call-1', text: 'Writes “The proposal”.', open: true });
    expect(ops).toContainEqual({ key: 'call-1', text: 'Wrote “The proposal”.' });
  });

  test('a failed tool puts its failure in the place of its open row', async () => {
    let clock = 10_000;
    const h = harness(async (opts) => {
      clock += 5_000;
      await opts.tools.calendar_create_event.execute({}, { toolCallId: 'quiet' }).catch(() => undefined);
      return handOff(opts);
    });
    const lifted = (h.deps.liftTools as any)();
    await runStepRun('user-1', 'run-1', {
      ...h.deps,
      now: () => clock,
      liftTools: (() => ({
        ...lifted,
        calendar_create_event: {
          ...lifted.calendar_create_event,
          execute: async () => {
            clock += 5_000;
            throw new Error('The calendar did not answer.');
          },
        },
      })) as any,
    });
    const ops = progress(h).flatMap((args) => args.lines ?? []);
    expect(ops).toContainEqual({ key: 'quiet', text: 'Adds a hold to your calendar.', open: true });
    expect(ops).toContainEqual({ key: 'quiet', text: 'Could not add the hold to your calendar.' });
  });

  test('the words of a tool call pass through redaction before they show', async () => {
    let clock = 10_000;
    const h = harness(async (opts) => {
      clock += 5_000;
      await opts.tools.save_draft.execute(
        { subject: 'Use {{secure:abc.number}} here' },
        { toolCallId: 'call-1' },
      );
      return handOff(opts);
    });
    await runStepRun('user-1', 'run-1', { ...h.deps, now: () => clock });
    const open = progress(h)
      .flatMap((args) => args.lines ?? [])
      .find((op) => op.open);
    expect(open.text).toBe('Saves a draft: “Use [saved value] here”.');
  });

  test('the text of a step run shows while it comes, and goes when the step ends', async () => {
    let clock = 10_000;
    const h = harness(async (opts) => {
      clock += 5_000;
      opts.onActivity?.();
      opts.onTextDelta?.('I look for the form. ');
      opts.onStepFinish?.({ usage, text: 'I look for the form.' });
      clock += 5_000;
      return handOff(opts);
    });
    await runStepRun('user-1', 'run-1', { ...h.deps, now: () => clock });
    const texts = progress(h).flatMap((args) => (args.liveText !== undefined ? [args.liveText] : []));
    expect(texts).toEqual(['I look for the form.', null]);
    expect(progress(h).some((args) => args.message)).toBe(false);
  });

  test('a saved value in the streamed text never leaves the runner', async () => {
    const secret = 'SSN-112233';
    let clock = 10_000;
    const h = harness(
      async (opts) => {
        clock += 5_000;
        opts.onTextDelta?.(`Your number is ${secret} on file. `);
        return handOff(opts);
      },
      {
        secure: {
          cleanText: (text: string) => text.replaceAll(secret, '[saved value]'),
          pendingAllow: () => null,
          signInOffer: async () => null,
        } as unknown as SecureRunAccess,
      },
    );
    await runStepRun('user-1', 'run-1', { ...h.deps, now: () => clock });
    const texts = progress(h).flatMap((args) => (args.liveText ? [args.liveText] : []));
    expect(texts.join(' ')).not.toContain(secret);
    expect(texts[0]).toContain('[saved value]');
  });

  test('a first call that stalls moves to the next runtime', async () => {
    const seen: string[] = [];
    const stalled = (opts: any) =>
      new Promise<never>((_, reject) => {
        opts.abortSignal.addEventListener('abort', () => reject(opts.abortSignal.reason), { once: true });
      });
    const h = harness(
      async (opts) => {
        seen.push(String(opts.model.name));
        if (opts.model.name === 'slow') return stalled(opts);
        return handOff(opts);
      },
      {
        runtimes: [
          { provider: 'openrouter', modelName: 'slow', model: { name: 'slow' }, source: 'lab86' },
          { provider: 'openrouter', modelName: 'next', model: { name: 'next' }, source: 'lab86' },
        ],
      },
    );
    await runStepRun('user-1', 'run-1', { ...h.deps, firstStepTimeoutMs: 5 });
    expect(seen).toEqual(['slow', 'next']);
    expect(h.settled()).toMatchObject({ outcome: 'ready_for_you' });
  });

  test('a first call that stalls with no other runtime ends the attempt and may retry', async () => {
    const h = harness(
      (opts) =>
        new Promise<never>((_, reject) => {
          opts.abortSignal.addEventListener('abort', () => reject(opts.abortSignal.reason), { once: true });
        }),
    );
    await runStepRun('user-1', 'run-1', { ...h.deps, firstStepTimeoutMs: 5 });
    expect(h.settled()).toMatchObject({ error: 'The run failed. Try again.', retryable: true });
  });

  test('a first chunk ends the stall limit: a slow step after that keeps its time', async () => {
    const h = harness(async (opts) => {
      opts.onActivity?.();
      await new Promise((resolve) => setTimeout(resolve, 30));
      expect(opts.abortSignal.aborted).toBe(false);
      return handOff(opts);
    });
    await runStepRun('user-1', 'run-1', { ...h.deps, firstStepTimeoutMs: 5 });
    expect(h.settled()).toMatchObject({ outcome: 'ready_for_you' });
  });

  test('the stall error may retry', () => {
    expect(isRetryableRunError(Object.assign(new Error('x'), { name: 'RunFirstStepStall' }))).toBe(true);
    expect(isRetryableRunError(new RunModelStepStall(1000))).toBe(true);
  });

  test('a run gives each model call the step limit', async () => {
    let limit: unknown;
    const h = harness(async (opts) => {
      limit = opts.stepTimeoutMs;
      return handOff(opts);
    });
    await runStepRun('user-1', 'run-1', { ...h.deps, modelStepTimeoutMs: 77 });
    expect(limit).toBe(77);
    expect(RUN_MODEL_STEP_TIMEOUT_MS).toBe(180_000);
  });

  test('a stalled model step before any work goes to the next runtime', async () => {
    const seen: string[] = [];
    const h = harness(
      async (opts) => {
        seen.push(String(opts.model.name));
        if (opts.model.name === 'slow') throw new RunModelStepStall(1000);
        return handOff(opts);
      },
      {
        runtimes: [
          { provider: 'openrouter', modelName: 'slow', model: { name: 'slow' }, source: 'lab86' },
          { provider: 'openrouter', modelName: 'next', model: { name: 'next' }, source: 'lab86' },
        ],
      },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    expect(seen).toEqual(['slow', 'next']);
    expect(h.settled()).toMatchObject({ outcome: 'ready_for_you' });
  });

  test('a stalled model step with no other runtime ends the attempt and may retry', async () => {
    const h = harness(async () => {
      throw new RunModelStepStall(1000);
    });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toMatchObject({ error: 'The run failed. Try again.', retryable: true });
  });
});

describe('runner helpers', () => {
  test('fallbackHandoff prefers a draft, then a document, then Continue', () => {
    expect(fallbackHandoff('', [{ kind: 'draft', id: 'd', title: 'D', accountId: 'a' }])).toMatchObject({
      outcome: 'ready_for_you',
      summary: 'I worked on the step but did not finish it.',
      next: { kind: 'review_draft', target: { kind: 'draft', id: 'd', accountId: 'a' } },
    });
    expect(
      fallbackHandoff('Text', [{ kind: 'document', id: 'x', title: 'X', url: '/documents/x' }]),
    ).toMatchObject({
      next: { kind: 'review_document', target: { kind: 'document', id: 'x', url: '/documents/x' } },
    });
    expect(fallbackHandoff('Text', [])).toMatchObject({ outcome: 'stopped', next: { kind: 'continue' } });
  });

  test('normalizeHandoff fills targets from what the run made', () => {
    const artifacts = [
      { kind: 'document' as const, id: 'doc', title: 'Doc', url: '/documents/doc' },
      { kind: 'approval' as const, id: 'ap', title: 'Invite' },
    ];
    expect(
      normalizeHandoff(
        {
          outcome: 'ready_for_you',
          summary: 's',
          next: { kind: 'review_document', label: 'Open', detail: 'd' },
        },
        { artifacts },
      ).next?.target,
    ).toEqual({ kind: 'document', id: 'doc', url: '/documents/doc' });
    expect(
      normalizeHandoff(
        { outcome: 'ready_for_you', summary: 's', next: { kind: 'approve', label: 'Approve', detail: 'd' } },
        { artifacts },
      ).next?.target,
    ).toEqual({ kind: 'approval', id: 'ap' });
    expect(
      normalizeHandoff(
        {
          outcome: 'your_turn',
          summary: 's',
          next: { kind: 'sign_in', label: 'Sign in', detail: 'd', target: { kind: 'url', url: 'https://x' } },
        },
        { artifacts, sessionId: 'bb' },
      ).next?.target,
    ).toEqual({ kind: 'session', id: 'bb' });
    expect(
      normalizeHandoff(
        {
          outcome: 'ready_for_you',
          summary: 's',
          next: {
            kind: 'review',
            label: 'Read result',
            detail: 'd',
            target: { kind: 'url', url: 'https://x.example', accountId: '' },
          },
        },
        { artifacts },
      ).next?.target,
    ).toEqual({ kind: 'url', url: 'https://x.example' });
    expect(
      normalizeHandoff(
        {
          outcome: 'ready_for_you',
          summary: 's',
          next: {
            kind: 'review_document',
            label: 'Open',
            detail: 'd',
            target: { kind: 'document', id: ' ' },
          },
        },
        { artifacts },
      ).next?.target,
    ).toEqual({ kind: 'document', id: 'doc', url: '/documents/doc' });
    expect(normalizeHandoff({ outcome: 'done', summary: 's' }, { artifacts })).toEqual({
      outcome: 'done',
      summary: 's',
    });
  });

  test('a resumed run that hands off a document an earlier run made gets its link', () => {
    // The id alone opens nothing: the client reads a bare id as an Albatross document.
    const known = [
      {
        kind: 'document' as const,
        id: 'office-1',
        title: 'Invoice.docx',
        url: '/?view=files&office=office-1',
      },
    ];
    const handoff: Parameters<typeof normalizeHandoff>[0] = {
      outcome: 'ready_for_you',
      summary: 's',
      next: {
        kind: 'review_document',
        label: 'Open the invoice',
        detail: 'd',
        target: { kind: 'document', id: 'office-1' },
      },
    };
    expect(normalizeHandoff(handoff, { artifacts: [], known }).next?.target).toEqual({
      kind: 'document',
      id: 'office-1',
      url: '/?view=files&office=office-1',
    });
    // An id that no run made keeps its id only.
    expect(normalizeHandoff(handoff, { artifacts: [], known: [] }).next?.target).toEqual({
      kind: 'document',
      id: 'office-1',
    });
  });

  test('isRetryableRunError keeps retries for transient failures only', () => {
    expect(isRetryableRunError(Object.assign(new Error('x'), { statusCode: 429 }))).toBe(true);
    expect(isRetryableRunError(new Error('socket hang up'))).toBe(true);
    expect(isRetryableRunError(new Error('Invalid args for save_draft'))).toBe(false);
  });
});

describe('the thread round (docs/albatross-thread.md)', () => {
  test('a note the user writes while the run works reaches the next model step and stays', async () => {
    let injected: any;
    let second: any;
    const h = harness(
      async (opts) => {
        injected = await opts.prepareStep({ messages: [{ role: 'user', content: 'Work on the step.' }] });
        second = await opts.prepareStep({
          messages: [
            { role: 'user', content: 'Work on the step.' },
            { role: 'assistant', content: 'Opened the page.' },
          ],
        });
        await opts.tools.step_handoff.execute({ outcome: 'done', summary: 'Wrote it.', evidence: 'doc-1' });
        return { text: '', usage };
      },
      { steerNotes: [[{ text: 'Use the Monday class.' }]] },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    expect(injected.messages.at(-1)).toEqual({
      role: 'user',
      content: expect.stringContaining('The user says while you work:\n- Use the Monday class.'),
    });
    // The next step still has the note, at the point where it arrived.
    expect(second.messages.map((message: any) => message.role)).toEqual(['user', 'user', 'assistant']);
    expect(second.messages[1].content).toContain('Use the Monday class.');
    expect(
      loggedLines(h.calls('albatrossStepRuns:progress')).filter(
        (line) => line === 'Read your note: Use the Monday class.',
      ),
    ).toHaveLength(1);
  });

  test('a form question is stored with the form and the run id as its salt', async () => {
    const form = {
      title: 'Which class?',
      detail: 'All three are 4-hour Zoom sessions.',
      fields: [
        {
          id: 'class',
          label: 'Class',
          kind: 'choice',
          options: [
            { id: 'mon', label: 'Monday, October 19', recommended: 'Matches what you said' },
            { id: 'wed', label: 'Wednesday, October 21' },
          ],
        },
        { id: 'phone', label: 'Phone', kind: 'phone', detailKey: 'phone' },
      ],
    };
    const h = harness(async (opts) => {
      const result = await opts.tools.step_handoff.execute({
        outcome: 'needs_answer',
        summary: 'Found three classes.',
        next: { kind: 'answer', label: 'Answer', detail: 'Pick a class.' },
        question: { form },
      });
      expect(result).toEqual({ ok: true });
      return { text: '', usage };
    });
    await runStepRun('user-1', 'run-1', h.deps);
    const [question] = h.calls('albatrossWorkV2:upsertQuestion');
    expect(question).toMatchObject({
      prompt: 'Which class?',
      reason: form.detail,
      form,
      dedupeSalt: 'run-1',
    });
    expect(question.options).toBeUndefined();
  });

  test('a needs_answer without a form or a prompt is refused', async () => {
    const h = harness(async (opts) => {
      const refused = await opts.tools.step_handoff.execute({
        outcome: 'needs_answer',
        summary: 'Need a fact.',
        next: { kind: 'answer', label: 'Answer', detail: 'x' },
        question: {},
      });
      expect(refused.ok).toBe(false);
      return { text: '', usage };
    });
    await runStepRun('user-1', 'run-1', h.deps);
  });

  test('the run context names the user, the saved details, and what the user said in the thread', async () => {
    const h = harness(
      async (opts) => {
        await opts.tools.step_handoff.execute({ outcome: 'done', summary: 'Done.', evidence: 'doc-1' });
        return { text: '', usage };
      },
      {
        details: [
          {
            key: 'name',
            label: 'Name',
            value: {},
            display: 'Sam Rivera',
            source: 'settings',
            saved: true,
            updatedAt: 1,
          },
          {
            key: 'phone',
            label: 'Phone',
            value: '+15555550100',
            display: '(555) 555-0100',
            source: 'chat',
            saved: true,
            updatedAt: 1,
          },
        ],
        notes: ['A Monday or a Wednesday would be best.'],
      },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    const system = h.generateOptions().system as string;
    expect(system).toContain('## About the user');
    expect(system).toContain('Name: Sam Rivera');
    expect(system).not.toContain('555');
    expect(system).toContain(
      '## What the user said in the thread (oldest first)\n- A Monday or a Wednesday would be best.',
    );
    expect(system).toContain('Choices that belong to the user');
    // The chat's own rules (its tools) stay out of the run.
    expect(system).not.toContain('albatross_handle_step');
  });

  test('a finish_on_page handoff keeps its done label', async () => {
    const h = harness(async (opts) => {
      await opts.tools.step_handoff.execute({
        outcome: 'your_turn',
        summary: 'Filled the form.',
        next: { kind: 'finish_on_page', label: 'Check and pay', detail: 'Pay the fee.', doneLabel: 'I paid' },
      });
      return { text: '', usage };
    });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toMatchObject({ next: { kind: 'finish_on_page', doneLabel: 'I paid' } });
  });
});

describe('runner reads for the thread', () => {
  test('readUserProfile returns the account name and email, or nulls', async () => {
    const { readUserProfile } = await import('../lib/albatross/step-runner');
    expect(
      await readUserProfile('user-1', (async () => ({
        name: 'Sam Rivera',
        email: 'sam.rivera@example.com',
      })) as any),
    ).toEqual({ name: 'Sam Rivera', email: 'sam.rivera@example.com' });
    expect(await readUserProfile('user-1', (async () => null) as any)).toEqual({ name: null, email: null });
    expect(
      await readUserProfile('user-1', (async () => {
        throw new Error('down');
      }) as any),
    ).toEqual({ name: null, email: null });
  });

  test('readThreadUserNotes reads the user lines of the canonical thread', async () => {
    const { readThreadUserNotes } = await import('../lib/albatross/step-runner');
    const { runWithAiRequestContext } = await import('../lib/ai/context');
    const { saveChatSession } = await import('../lib/store/chat-sessions');
    const userId = `runner-notes-${Date.now()}`;
    await runWithAiRequestContext({ userId, agent: 'user' }, () =>
      saveChatSession(
        'work-k5abc',
        [
          {
            id: 'u1',
            role: 'user',
            parts: [{ type: 'text', text: 'A Monday or a Wednesday would be best.' }],
          },
          { id: 'a1', role: 'assistant', parts: [{ type: 'text', text: 'Noted.' }] },
        ],
        undefined,
        { kind: 'work', workId: 'k5abc' },
      ),
    );
    expect(await readThreadUserNotes(userId, 'k5abc')).toEqual(['A Monday or a Wednesday would be best.']);
    expect(await readThreadUserNotes(userId, 'k6none')).toEqual([]);
  });
});

describe('steerPrepareStep', () => {
  test('notes keep their place between complete steps across later steps', async () => {
    const { steerPrepareStep } = await import('../lib/albatross/step-runner');
    const queue = [[{ text: 'First note' }], [], [{ text: 'Second note' }], []];
    const received: string[] = [];
    const prepare = steerPrepareStep({
      received,
      initialCount: 1,
      take: async () => queue.shift() || [],
      log: async () => {},
    });
    const base = [{ role: 'user', content: 'Task' }] as any[];
    const step1 = await prepare({ messages: base });
    expect(step1?.messages.map((message: any) => message.content)).toEqual([
      'Task',
      expect.stringContaining('First note'),
    ]);
    const afterStep1 = [...base, { role: 'assistant', content: 'A1' }] as any[];
    const step2 = await prepare({ messages: afterStep1 });
    expect(step2?.messages.map((message: any) => message.content)).toEqual([
      'Task',
      expect.stringContaining('First note'),
      'A1',
    ]);
    const afterStep2 = [...afterStep1, { role: 'assistant', content: 'A2' }] as any[];
    const step3 = await prepare({ messages: afterStep2 });
    expect(step3?.messages.map((message: any) => message.content)).toEqual([
      'Task',
      expect.stringContaining('First note'),
      'A1',
      'A2',
      expect.stringContaining('Second note'),
    ]);
    expect(received).toEqual(['First note', 'Second note']);
  });

  test('no notes, no change; a failover attempt gets the notes read before it', async () => {
    const { steerPrepareStep } = await import('../lib/albatross/step-runner');
    const quiet = steerPrepareStep({
      received: [],
      initialCount: 1,
      take: async () => [],
      log: async () => {},
    });
    expect(await quiet({ messages: [{ role: 'user', content: 'Task' }] as any })).toBeUndefined();
    const again = steerPrepareStep({
      received: ['Use Monday'],
      initialCount: 1,
      take: async () => [],
      log: async () => {},
    });
    const step = await again({ messages: [{ role: 'user', content: 'Task' }] as any });
    expect(step?.messages.map((message: any) => message.content)).toEqual([
      'Task',
      expect.stringContaining('Use Monday'),
    ]);
  });
});

describe('Passwords and IDs in a run', () => {
  const LICENSE: SecureItemView = {
    id: 'si_licen00000000000000000',
    kind: 'id_number',
    label: "Driver's license",
    sites: [],
    hints: {},
    facts: { type: 'drivers_license' },
    createdAt: 1,
    updatedAt: 1,
    lastUsedAt: null,
  };
  const license = 'D1234821';
  const dmvPage: Partial<AgentPage> = {
    url: () => 'https://dmv.ny.gov/renew',
    snapshot: async () => '- textbox "Driver license ID" [ref=e1]\n- paragraph: Enter your license.',
    inputKind: async () => ({ type: 'text', autocomplete: '', documentUrl: 'https://dmv.ny.gov/renew' }),
  };
  const access = () =>
    createSecureRunAccess({
      userId: 'user-1',
      runId: 'run-1',
      workId: 'work-1',
      stepKey: 'step-1',
      log: async () => undefined,
      deps: {
        openItems: async () => [{ item: LICENSE, values: { number: license } }],
        recordUse: async () => undefined,
        hasGrant: async () => false,
      },
    });

  test('an ID on a new site ends in an allow handoff with the server copy and a private notice', async () => {
    const h = harness(
      async (opts) => {
        expect(Object.keys(opts.tools)).toContain('secure_fetch');
        const opened = await opts.tools.browser_open.execute({ url: 'https://dmv.ny.gov/renew' });
        expect(opened.snapshot).not.toContain(license);
        const typed = await opts.tools.browser_type.execute({
          ref: 'e1',
          text: `{{secure:${LICENSE.id}.number}}`,
        });
        expect(typed).toMatchObject({ ok: false, status: 'needs_allow' });
        expect(JSON.stringify(typed)).not.toContain(license);
        await opts.tools.step_handoff.execute({
          outcome: 'your_turn',
          summary: 'I filled the plate number.',
          next: { kind: 'allow_secure', label: 'Allow', detail: 'Let me type it.' },
        });
        return { text: '', usage };
      },
      {
        browser: true,
        page: dmvPage,
        secure: access(),
        run: { trigger: 'conductor' },
        inventory: [
          {
            id: LICENSE.id,
            kind: 'id_number',
            label: "Driver's license",
            sites: [],
            fields: ['number'],
            idType: 'drivers_license',
          },
        ],
      },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    const system = h.generateOptions().system as string;
    expect(system).toContain('## Passwords and IDs');
    expect(system).toContain(
      `${LICENSE.id} · ID "Driver's license" (drivers_license) · sites none yet · fields number`,
    );
    expect(system).not.toContain(license);
    expect(h.settled()).toMatchObject({
      outcome: 'needs_answer',
      next: {
        kind: 'allow_secure',
        label: 'Answer',
        detail: "Use your saved Driver's license on ny.gov?",
        allow: { itemId: LICENSE.id, fieldLabels: ['Number'], site: 'ny.gov', host: 'dmv.ny.gov' },
        target: { kind: 'secure', id: LICENSE.id, url: 'https://dmv.ny.gov' },
      },
    });
    expect(h.calls('albatrossNotifications:queueStepRunHandoff')[0].body).toBe(
      'A site asks to use one of your saved details.',
    );
  });

  test('allow_secure with nothing waiting is refused; a sign-in page with no saved sign-in offers to save one', async () => {
    const h = harness(
      async (opts) => {
        await opts.tools.browser_open.execute({ url: 'https://pay.springfieldwater.gov/login' });
        expect(
          await opts.tools.step_handoff.execute({
            outcome: 'your_turn',
            summary: 'x',
            next: { kind: 'allow_secure', label: 'Allow', detail: 'x' },
          }),
        ).toMatchObject({ ok: false });
        await opts.tools.step_handoff.execute({
          outcome: 'your_turn',
          summary: 'I opened the sign-in page.',
          next: { kind: 'sign_in', label: 'Sign in', detail: 'Sign in, then press Continue.' },
        });
        return { text: '', usage };
      },
      { browser: true, page: { url: () => 'https://pay.springfieldwater.gov/login' }, secure: access() },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled().next).toMatchObject({ kind: 'sign_in', saveSignIn: { site: 'springfieldwater.gov' } });
  });

  test('without the store, the run has no secure block and no secure_fetch', async () => {
    const h = harness(async (opts) => {
      expect(Object.keys(opts.tools)).not.toContain('secure_fetch');
      await opts.tools.step_handoff.execute({ outcome: 'done', summary: 'Done.', evidence: 'x' });
      return { text: '', usage };
    });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.generateOptions().system).not.toContain('## Passwords and IDs');
  });
});

describe('normalizeHandoff for saved values', () => {
  test('allow_secure without a waiting question falls back to the page', () => {
    expect(
      normalizeHandoff(
        {
          outcome: 'your_turn',
          summary: 's',
          next: { kind: 'allow_secure', label: 'Allow', detail: 'd' },
        } as any,
        { artifacts: [], sessionId: 'bb-1', allow: null },
      ).next,
    ).toMatchObject({ kind: 'finish_on_page', target: { kind: 'session', id: 'bb-1' } });
  });
});

describe('a saved value on the wrong page stops the run', () => {
  test('a value this run typed, then shown on another site, ends the run and gives the user the page', async () => {
    const LICENSE: SecureItemView = {
      id: 'si_licen00000000000000000',
      kind: 'id_number',
      label: "Driver's license",
      sites: ['ny.gov'],
      hints: {},
      facts: { type: 'drivers_license' },
      createdAt: 1,
      updatedAt: 1,
      lastUsedAt: null,
    };
    const license = 'D1234821';
    let url = 'https://dmv.ny.gov/renew';
    const secure = createSecureRunAccess({
      userId: 'user-1',
      runId: 'run-1',
      workId: 'work-1',
      stepKey: 'step-1',
      log: async () => undefined,
      deps: {
        openItems: async () => [{ item: LICENSE, values: { number: license } }],
        recordUse: async () => undefined,
        hasGrant: async () => false,
      },
    });
    const h = harness(
      async (opts) => {
        await opts.tools.browser_open.execute({ url });
        await opts.tools.browser_type.execute({ ref: 'e1', text: `{{secure:${LICENSE.id}.number}}` });
        url = 'https://pay.example.net/checkout';
        const moved = await opts.tools.browser_snapshot.execute({});
        expect(moved).toMatchObject({ ok: false, status: 'stopped' });
        // The stop aborts the model call.
        expect(opts.abortSignal.aborted).toBe(true);
        throw opts.abortSignal.reason;
      },
      {
        browser: true,
        secure,
        page: {
          url: () => url,
          snapshot: async () =>
            url.includes('pay.example.net')
              ? `- paragraph: License ${license} is linked.`
              : '- textbox "Driver license ID" [ref=e1]',
          inputKind: async () => ({ type: 'text', autocomplete: '', documentUrl: url }),
        },
      },
    );
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.settled()).toMatchObject({
      outcome: 'your_turn',
      summary: 'I stopped because a page outside the saved sites showed one of your saved values.',
      next: { kind: 'finish_on_page', label: 'Open the page', target: { kind: 'session', id: 'bb-1' } },
    });
    expect(h.calls('albatrossBrowserSessions:setSessionStatus').at(-1)).toMatchObject({ status: 'user' });
  });
});

describe('a stopped run stops at its next step', () => {
  test('a null from takeSteerNotes cancels the run before the next model call', async () => {
    const h = harness(
      async (opts) => {
        await opts.prepareStep({ messages: [{ role: 'user', content: 'Work on the step.' }] });
        // The stop reaches the model call through the abort signal.
        expect(opts.abortSignal.aborted).toBe(true);
        throw opts.abortSignal.reason;
      },
      { steerNotes: [null] as any },
    );
    expect(await runStepRun('user-1', 'run-1', h.deps)).toEqual({ state: 'cancelled' });
    expect(h.settled()).toBeUndefined();
  });
});

// The proof check reads what the run observed (docs/albatross-document-handoff.md, D1).
// Story: a run for the Harbor Design studio finds the client billing address.
describe('the proof check reads what the run observed', () => {
  const observedSteps = [
    {
      toolResults: [
        { toolName: 'search_threads', output: { threads: [{ from: 'billing@example.com' }] } },
        { toolName: 'personal_details_get', output: { phone: '(555) 555-0100' } },
      ],
    },
    { toolResults: [{ toolName: 'step_handoff', output: { ok: true } }] },
  ];

  function doneRun(h: Harness, verdict: any) {
    const checks: any[] = [];
    h.deps.evidenceSatisfies = (async (input: any) => {
      checks.push(input);
      return typeof verdict === 'function' ? verdict(input) : verdict;
    }) as any;
    return checks;
  }

  const behaviour: Behaviour = async (opts) => {
    await opts.tools.document_create.execute({ title: 'Harbor Design invoice' });
    await opts.tools.step_handoff.execute({
      outcome: 'done',
      summary: 'I found the billing address.',
      evidence: 'The client wrote from billing@example.com.',
    });
    return { text: '', usage, steps: observedSteps };
  };

  test('the combined check uses source run with the Observed, Made, and User said lines', async () => {
    const h = harness(behaviour, { run: { resumeNote: '  The address is in the September thread.  ' } });
    const checks = doneRun(h, { satisfies: true, reason: 'The search shows the address.' });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(checks).toHaveLength(1);
    const [check] = checks;
    expect(check.source).toBe('run');
    const lines = check.evidenceText.split('\n');
    expect(lines[0]).toBe('User said: The address is in the September thread.');
    expect(lines[1]).toBe('Observed search_threads: {"threads":[{"from":"billing@example.com"}]}');
    expect(check.evidenceText).toContain('Made: document "Harbor Design invoice"');
    expect(check.evidenceText).toContain('Agent evidence: The client wrote from billing@example.com.');
    expect(check.evidenceText).toContain('Agent summary: I found the billing address.');
    // The handoff itself and the personal tools never reach the check.
    expect(check.evidenceText).not.toContain('Observed step_handoff');
    expect(check.evidenceText).not.toContain('555-0100');
    expect(h.deps.completeWorkStep).toHaveBeenCalled();
    expect(h.settled()).toMatchObject({ outcome: 'done' });
  });

  test('a run without a note has no User said line', async () => {
    const h = harness(behaviour);
    const checks = doneRun(h, { satisfies: true, reason: 'ok' });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(checks[0].evidenceText).not.toContain('User said:');
    expect(checks[0].evidenceText.split('\n')[0]).toStartWith('Observed search_threads:');
  });

  test('a refusal names what is missing in next.detail', async () => {
    const h = harness(behaviour);
    doneRun(h, { satisfies: false, reason: 'No reply from the client shows.' });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(h.deps.completeWorkStep).not.toHaveBeenCalled();
    expect(h.calls('albatrossWorkV2:attachProof')).toEqual([]);
    const settled = h.settled();
    expect(settled).toMatchObject({
      outcome: 'ready_for_you',
      next: { kind: 'review_document', label: 'Check the result' },
    });
    expect(settled.next.detail).toBe(
      'I think the step is done, but I could not prove it: No reply from the client shows. Check it, then mark the step done.',
    );
    expect(settled.next.detail).toBe(STEP_CHECK_COPY.notProved('No reply from the client shows.'));
  });

  test('an unavailable or failed check says the check did not run', async () => {
    const unavailable = harness(behaviour);
    doneRun(unavailable, { satisfies: false, reason: '', unavailable: true });
    await runStepRun('user-1', 'run-1', unavailable.deps);
    expect(unavailable.settled().next.detail).toBe(STEP_CHECK_COPY.checkDidNotRun);

    const thrown = harness(behaviour);
    thrown.deps.evidenceSatisfies = (async () => {
      throw new Error('gateway down');
    }) as any;
    await runStepRun('user-1', 'run-1', thrown.deps);
    expect(thrown.settled()).toMatchObject({
      outcome: 'ready_for_you',
      next: { detail: STEP_CHECK_COPY.checkDidNotRun },
    });
    expect(thrown.deps.completeWorkStep).not.toHaveBeenCalled();
  });

  test('a step that needs the user word never calls the check and waits for that word', async () => {
    const attested = { ...step, evidenceKind: 'attestation' };
    const h = harness(behaviour, {
      detail: { ...detail, execution: { guideSteps: [attested], currentStep: attested } },
    });
    const checks = doneRun(h, { satisfies: true, reason: 'ok' });
    await runStepRun('user-1', 'run-1', h.deps);
    expect(checks).toEqual([]);
    expect(h.deps.completeWorkStep).not.toHaveBeenCalled();
    expect(h.settled()).toMatchObject({
      outcome: 'ready_for_you',
      next: {
        kind: 'review_document',
        label: 'Check the result',
        detail: STEP_CHECK_COPY.needsYourWord,
        target: { kind: 'document', id: 'doc-1', url: '/documents/doc-1' },
      },
    });
  });

  test('the refusal copy without a reason, and with trailing dots and a long reason', () => {
    expect(STEP_CHECK_COPY.notProved('  ')).toBe(
      'I think the step is done, but I could not prove it. Check it, then mark the step done.',
    );
    expect(STEP_CHECK_COPY.notProved('No invoice number shows...  ')).toBe(
      'I think the step is done, but I could not prove it: No invoice number shows. Check it, then mark the step done.',
    );
    const long = STEP_CHECK_COPY.notProved('r'.repeat(400));
    expect(long).toContain(`${'r'.repeat(220)}. Check it`);
    expect(long).not.toContain('r'.repeat(221));
  });
});

describe('normalizeHandoff fills a link from the artifact with the same id', () => {
  const artifacts = [
    { kind: 'document' as const, id: 'doc-older', title: 'Older', url: '/?view=files&document=doc-older' },
    {
      kind: 'document' as const,
      id: 'word-invoice',
      title: 'Invoice',
      url: '/?view=files&office=word-invoice',
    },
    { kind: 'document' as const, id: 'doc-no-link', title: 'No link' },
  ];
  const handoff = (target: Record<string, string>) => ({
    outcome: 'ready_for_you' as const,
    summary: 's',
    next: { kind: 'review_document' as const, label: 'Fill in hours', detail: 'd', target: target as any },
  });

  test('an id alone gets the link of its artifact', () => {
    expect(
      normalizeHandoff(handoff({ kind: 'document', id: 'word-invoice' }), { artifacts }).next?.target,
    ).toEqual({ kind: 'document', id: 'word-invoice', url: '/?view=files&office=word-invoice' });
  });

  test('a link the model gave stays; an unknown id or an artifact without a link adds nothing', () => {
    expect(
      normalizeHandoff(handoff({ kind: 'document', id: 'word-invoice', url: '/custom' }), { artifacts }).next
        ?.target,
    ).toEqual({ kind: 'document', id: 'word-invoice', url: '/custom' });
    expect(
      normalizeHandoff(handoff({ kind: 'document', id: 'doc-unknown' }), { artifacts }).next?.target,
    ).toEqual({ kind: 'document', id: 'doc-unknown' });
    expect(
      normalizeHandoff(handoff({ kind: 'document', id: 'doc-no-link' }), { artifacts }).next?.target,
    ).toEqual({ kind: 'document', id: 'doc-no-link' });
  });
});
