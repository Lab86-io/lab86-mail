import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { convexTest } from 'convex-test';
import { api } from '../convex/_generated/api';
import schema from '../convex/schema';

const convexModules = {
  '../convex/_generated/api.js': () => import('../convex/_generated/api.js'),
  '../convex/mailCorpus.ts': () => import('../convex/mailCorpus'),
  '../convex/albatross.ts': () => import('../convex/albatross'),
};

const SECRET = 'mail-corpus-runtime-secret';
const USER = 'mail_corpus_runtime_user';
const scope = {
  internalSecret: SECRET,
  userId: USER,
  accountId: 'account_1',
  grantId: 'grant_1',
  provider: 'google' as const,
};
let previousSecret: string | undefined;

beforeAll(() => {
  previousSecret = process.env.LAB86_CONVEX_INTERNAL_SECRET;
  process.env.LAB86_CONVEX_INTERNAL_SECRET = SECRET;
});

afterAll(() => {
  if (previousSecret === undefined) delete process.env.LAB86_CONVEX_INTERNAL_SECRET;
  else process.env.LAB86_CONVEX_INTERNAL_SECRET = previousSecret;
});

function newHarness() {
  return convexTest(schema, convexModules);
}

type Harness = ReturnType<typeof newHarness>;

const TS = Date.UTC(2026, 6, 20, 9, 0, 0);

function message(overrides: Record<string, unknown> = {}) {
  return {
    providerMessageId: 'message_1',
    providerThreadId: 'thread_1',
    subject: 'Project kickoff',
    from: 'alice@example.com',
    to: 'me@example.com',
    receivedAt: TS,
    snippet: 'Kicking off the giraffe project',
    textBody: 'Kicking off the giraffe project this week.',
    searchText: 'project kickoff giraffe',
    labels: ['INBOX'],
    unread: true,
    ...overrides,
  };
}

async function ingest(t: Harness, messages: Record<string, unknown>[], extra: Record<string, unknown> = {}) {
  return t.mutation(api.mailCorpus.upsertCorpusBatch, {
    ...scope,
    threads: [],
    messages: messages as never,
    ...extra,
  });
}

describe('incoming Area mail', () => {
  test('a reply brings an old verified thread back into the bounded Area inbox immediately', async () => {
    const runtime = newHarness();
    await ingest(runtime, [message()]);
    const { areaId, linkId } = await runtime.run(async (ctx) => {
      const areaId = await ctx.db.insert('areas', {
        userId: USER,
        name: 'Work',
        kind: 'project',
        status: 'active',
        createdAt: TS,
        updatedAt: TS,
      });
      const linkId = await ctx.db.insert('areaArtifactLinks', {
        userId: USER,
        areaId,
        artifactKind: 'mailThread',
        artifactId: 'thread_1',
        accountId: scope.accountId,
        role: 'supporting',
        status: 'verified',
        sourceRefs: [],
        confirmationRefs: [{ kind: 'userConfirmation', id: 'file-here', confirmedBy: USER, confirmedAt: TS }],
        createdAt: TS,
        updatedAt: TS,
      });
      for (let index = 0; index < 95; index += 1) {
        const providerThreadId = `newer-thread-${index}`;
        await ctx.db.insert('mailCorpusThreads', {
          userId: USER,
          accountId: scope.accountId,
          grantId: scope.grantId,
          provider: 'google',
          providerThreadId,
          subject: providerThreadId,
          fromAddress: 'sender@example.com',
          lastDate: TS + index + 1,
          snippet: '',
          labels: ['inbox'],
          unread: false,
          yearMonth: '2026-07',
          createdAt: TS,
          updatedAt: TS + index + 1,
        });
        await ctx.db.insert('areaArtifactLinks', {
          userId: USER,
          areaId,
          artifactKind: 'mailThread',
          artifactId: providerThreadId,
          accountId: scope.accountId,
          role: 'supporting',
          status: 'candidate',
          sourceRefs: [],
          confirmationRefs: [],
          createdAt: TS,
          updatedAt: TS + index + 1,
        });
      }
      return { areaId, linkId };
    });
    const queryArgs = { internalSecret: SECRET, userId: USER, areaId };
    const page = (cursor: string | null) =>
      runtime.query(api.albatross.areaInbox, {
        ...queryArgs,
        query: 'kickoff',
        filter: 'unread',
        paginationOpts: { numItems: 40, cursor },
      });
    const one = await page(null);
    expect(one.page).toEqual([]);
    expect(one.isDone).toBe(false);
    const two = await page(one.continueCursor);
    const last = await page(two.continueCursor);
    expect(last.isDone).toBe(true);
    expect(last.page.map((row) => row.linkId)).toEqual([linkId]);
    const reference = { ...queryArgs, linkIds: [linkId] };
    expect(await runtime.query(api.albatross.areaInboxFocus, reference)).toEqual({
      areaId,
      name: 'Work',
      threads: [{ account: scope.accountId, threadId: 'thread_1' }],
    });
    expect(
      await runtime.query(api.albatross.areaInboxFocus, { ...reference, userId: 'someone-else' }),
    ).toBeNull();
    expect(
      await runtime.query(api.albatross.areaInboxFocus, { ...reference, linkIds: ['missing'] }),
    ).toBeNull();
    expect(
      await runtime.query(api.albatross.areaInboxFocus, { ...reference, linkIds: [linkId, linkId] }),
    ).toBeNull();
    const unrelated = await runtime.run((ctx) =>
      ctx.db.insert('areas', {
        userId: USER,
        name: 'Other',
        kind: 'project',
        status: 'active',
        createdAt: TS,
        updatedAt: TS,
      }),
    );
    expect(await runtime.query(api.albatross.areaInboxFocus, { ...reference, areaId: unrelated })).toBeNull();
    await runtime.run((ctx) => ctx.db.patch(linkId, { status: 'rejected' }));
    expect(await runtime.query(api.albatross.areaInboxFocus, reference)).toBeNull();
    expect((await page(two.continueCursor)).page).toEqual([]);
    await runtime.run((ctx) => ctx.db.patch(linkId, { status: 'verified' }));
    const before = await runtime.query(api.albatross.areaHome, queryArgs);
    expect(before.mail.some((row) => row.providerThreadId === 'thread_1')).toBe(false);
    const confirmed = await runtime.run((ctx) => ctx.db.get(linkId));
    const reply = message({ providerMessageId: 'reply_1', receivedAt: TS + 1000, subject: 'Fresh reply' });
    await ingest(runtime, [reply]);
    const after = await runtime.query(api.albatross.areaHome, queryArgs);
    expect(after.mail[0]).toMatchObject({
      providerThreadId: 'thread_1',
      latestMessageId: 'reply_1',
      subject: 'Fresh reply',
      unread: true,
    });
    expect(after.mail).toHaveLength(30);
    const refreshed = await runtime.run((ctx) => ctx.db.get(linkId));
    expect(refreshed?.updatedAt).toBeGreaterThan(confirmed!.updatedAt);
    expect({ ...refreshed, updatedAt: confirmed!.updatedAt }).toEqual<unknown>(confirmed);
    const thread = await runtime.run((ctx) =>
      ctx.db
        .query('mailCorpusThreads')
        .withIndex('by_account_thread', (query) =>
          query.eq('accountId', scope.accountId).eq('providerThreadId', 'thread_1'),
        )
        .unique(),
    );
    expect(thread).toMatchObject({ llmPending: true, areaRoutingPending: true });
    await ingest(runtime, [reply]);
    await ingest(runtime, [message({ providerMessageId: 'backfill', receivedAt: TS - 1000 })]);
    expect(await runtime.run((ctx) => ctx.db.get(linkId))).toEqual(refreshed);
    expect(await runtime.run((ctx) => ctx.db.query('areaReindexRuns').collect())).toEqual([]);
  });

  test('refreshes only active links for the same owner, account and thread', async () => {
    const runtime = newHarness();
    await ingest(runtime, [message()]);
    const links = await runtime.run(async (ctx) => {
      const areaId = await ctx.db.insert('areas', {
        userId: USER,
        name: 'Work',
        kind: 'project',
        status: 'active',
        createdAt: TS,
        updatedAt: TS,
      });
      const variants = [
        { status: 'candidate' as const },
        { status: 'rejected' as const },
        { status: 'verified' as const, accountId: 'account_2' },
        { status: 'verified' as const, userId: 'other_user' },
        { status: 'verified' as const, artifactId: 'other_thread' },
      ];
      return Promise.all(
        variants.map((variant) =>
          ctx.db.insert('areaArtifactLinks', {
            userId: USER,
            areaId,
            artifactKind: 'mailThread',
            artifactId: 'thread_1',
            accountId: scope.accountId,
            role: 'supporting',
            sourceRefs: [],
            confirmationRefs: [],
            createdAt: TS,
            updatedAt: TS,
            ...variant,
          }),
        ),
      );
    });
    await ingest(runtime, [message({ providerMessageId: 'reply_1', receivedAt: TS + 1000 })]);
    const updated = await runtime.run((ctx) => Promise.all(links.map((id) => ctx.db.get(id))));
    expect(updated[0]?.updatedAt).toBeGreaterThan(TS);
    for (const unchanged of updated.slice(1)) expect(unchanged?.updatedAt).toBe(TS);
  });
});

describe('sync state machine', () => {
  test('markSyncState upserts and preserves fields a later patch does not mention', async () => {
    const t = newHarness();
    await t.mutation(api.mailCorpus.markSyncState, {
      ...scope,
      status: 'backfilling',
      cursor: 'page_2',
      historyId: 'h1',
    });
    await t.mutation(api.mailCorpus.markSyncState, { ...scope, status: 'ready', corpusReady: true });
    let state = await t.query(api.mailCorpus.getSyncState, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
    });
    expect(state).toMatchObject({ status: 'ready', corpusReady: true, cursor: 'page_2', historyId: 'h1' });
    await t.mutation(api.mailCorpus.markSyncState, { ...scope, clearCursor: true });
    state = await t.query(api.mailCorpus.getSyncState, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
    });
    expect(state?.cursor).toBeUndefined();
  });

  test('listSyncTargets serves all four index paths', async () => {
    const t = newHarness();
    await t.mutation(api.mailCorpus.markSyncState, { ...scope, status: 'ready' });
    await t.mutation(api.mailCorpus.markSyncState, {
      ...scope,
      accountId: 'account_2',
      status: 'backfilling',
    });
    await t.mutation(api.mailCorpus.markSyncState, {
      ...scope,
      userId: 'other_user',
      accountId: 'account_9',
      status: 'ready',
    });
    const all = await t.query(api.mailCorpus.listSyncTargets, { internalSecret: SECRET });
    expect(all).toHaveLength(3);
    const mine = await t.query(api.mailCorpus.listSyncTargets, { internalSecret: SECRET, userId: USER });
    expect(mine).toHaveLength(2);
    const mineReady = await t.query(api.mailCorpus.listSyncTargets, {
      internalSecret: SECRET,
      userId: USER,
      status: 'ready',
    });
    expect(mineReady.map((row) => row.accountId)).toEqual(['account_1']);
    const anyBackfilling = await t.query(api.mailCorpus.listSyncTargets, {
      internalSecret: SECRET,
      status: 'backfilling',
    });
    expect(anyBackfilling.map((row) => row.accountId)).toEqual(['account_2']);
  });

  test('claimCorpusBackfill is a race-safe single-winner claim', async () => {
    const t = newHarness();
    expect(await t.mutation(api.mailCorpus.claimCorpusBackfill, { ...scope })).toEqual({ claimed: true });
    // A second racer inside the active window backs off.
    expect(await t.mutation(api.mailCorpus.claimCorpusBackfill, { ...scope })).toEqual({
      claimed: false,
      reason: 'active',
    });
    // A ready corpus never re-claims.
    await t.mutation(api.mailCorpus.markSyncState, { ...scope, status: 'ready', corpusReady: true });
    expect(await t.mutation(api.mailCorpus.claimCorpusBackfill, { ...scope })).toEqual({
      claimed: false,
      reason: 'ready',
    });
  });

  test('backfill batches move the oldest-indexed horizon monotonically and count messages', async () => {
    const t = newHarness();
    await ingest(t, [message()], { corpusReady: false, cursor: 'next_page' });
    await ingest(
      t,
      [message({ providerMessageId: 'message_0', providerThreadId: 'thread_0', receivedAt: TS - 500_000 })],
      { corpusReady: true },
    );
    const state = await t.query(api.mailCorpus.getSyncState, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
    });
    expect(state).toMatchObject({
      status: 'ready',
      corpusReady: true,
      messagesSynced: 2,
      oldestIndexedAt: TS - 500_000,
    });
    // Ready without a cursor cleared the resume token.
    expect(state?.cursor).toBeUndefined();
  });
});

describe('webhook event queue', () => {
  test('recordWebhookEvent dedupes by event id and markWebhookEventProcessed settles rows', async () => {
    const t = newHarness();
    const first = await t.mutation(api.mailCorpus.recordWebhookEvent, {
      internalSecret: SECRET,
      eventId: 'evt_1',
      type: 'message.created',
      userId: USER,
      payload: { id: 'evt_1' },
    });
    expect(first).toMatchObject({ ok: true, duplicate: false });
    const dup = await t.mutation(api.mailCorpus.recordWebhookEvent, {
      internalSecret: SECRET,
      eventId: 'evt_1',
      type: 'message.created',
      payload: {},
    });
    expect(dup).toMatchObject({ ok: true, duplicate: true, id: first.id });

    expect(
      await t.mutation(api.mailCorpus.markWebhookEventProcessed, {
        internalSecret: SECRET,
        eventId: 'evt_missing',
        status: 'processed',
      }),
    ).toEqual({ ok: false, missing: true });
    await t.mutation(api.mailCorpus.markWebhookEventProcessed, {
      internalSecret: SECRET,
      eventId: 'evt_1',
      status: 'error',
      error: 'boom',
    });
    const row = await t.run((ctx) => ctx.db.query('mailWebhookEvents').unique());
    expect(row).toMatchObject({ status: 'error', error: 'boom' });
    expect(row?.processedAt).toBeGreaterThan(0);
  });
});

describe('corpus deletions', () => {
  test('deleteCorpusMessage removes an owned row and decrements the synced count', async () => {
    const t = newHarness();
    await ingest(t, [message()], { corpusReady: true });
    await t.mutation(api.mailCorpus.deleteCorpusMessage, {
      internalSecret: SECRET,
      userId: 'someone_else',
      accountId: scope.accountId,
      providerMessageId: 'message_1',
    });
    expect(await t.run((ctx) => ctx.db.query('mailCorpusMessages').collect())).toHaveLength(1);
    await t.mutation(api.mailCorpus.deleteCorpusMessage, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerMessageId: 'message_1',
    });
    expect(await t.run((ctx) => ctx.db.query('mailCorpusMessages').collect())).toHaveLength(0);
    const state = await t.query(api.mailCorpus.getSyncState, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
    });
    expect(state?.messagesSynced).toBe(0);
  });

  test('deleteCorpusThread removes the thread row and every owned message', async () => {
    const t = newHarness();
    await ingest(t, [message(), message({ providerMessageId: 'message_2', receivedAt: TS + 1_000 })], {
      corpusReady: true,
    });
    const result = await t.mutation(api.mailCorpus.deleteCorpusThread, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerThreadId: 'thread_1',
    });
    expect(result).toEqual({ ok: true, messages: 2 });
    expect(await t.run((ctx) => ctx.db.query('mailCorpusThreads').collect())).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.query('mailCorpusMessages').collect())).toHaveLength(0);
  });
});

describe('corpus reads', () => {
  test('searchCorpusMessages text search applies provider/yearMonth/date filters', async () => {
    const t = newHarness();
    await ingest(t, [
      message(),
      message({
        providerMessageId: 'message_2',
        providerThreadId: 'thread_2',
        subject: 'Giraffe follow-up',
        searchText: 'giraffe follow up',
        receivedAt: TS + 86_400_000,
      }),
    ]);
    const rows = await t.query(api.mailCorpus.searchCorpusMessages, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      query: 'giraffe',
    });
    // Equal-relevance search results retain the index order, independent of recency.
    expect(rows.map((r) => r.providerMessageId)).toEqual(['message_1', 'message_2']);
    const bounded = await t.query(api.mailCorpus.searchCorpusMessages, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      query: 'giraffe',
      before: TS + 1,
    });
    expect(bounded.map((r) => r.providerMessageId)).toEqual(['message_1']);
    const wrongProvider = await t.query(api.mailCorpus.searchCorpusMessages, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      query: 'giraffe',
      provider: 'microsoft',
    });
    expect(wrongProvider).toEqual([]);
  });

  test('searchCorpusMessages without text walks the recency index with in-memory filters', async () => {
    const t = newHarness();
    await ingest(t, [
      message(),
      message({ providerMessageId: 'message_2', providerThreadId: 'thread_2', receivedAt: TS + 1_000 }),
    ]);
    const rows = await t.query(api.mailCorpus.searchCorpusMessages, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      limit: 1,
    });
    expect(rows.map((r) => r.providerMessageId)).toEqual(['message_2']);
    const byMonth = await t.query(api.mailCorpus.searchCorpusMessages, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      yearMonth: '1999-01',
    });
    expect(byMonth).toEqual([]);
  });

  test('countCorpusMessages counts by text and by window', async () => {
    const t = newHarness();
    await ingest(t, [
      message(),
      // The server builds the search text from the fields (IO-1).
      message({
        providerMessageId: 'message_2',
        providerThreadId: 'thread_2',
        subject: 'Quarterly report',
        snippet: 'An unrelated topic',
        textBody: 'An unrelated topic.',
      }),
    ]);
    expect(
      await t.query(api.mailCorpus.countCorpusMessages, {
        internalSecret: SECRET,
        userId: USER,
        accountId: scope.accountId,
        query: 'giraffe',
      }),
    ).toEqual({ count: 1, approximate: false });
    expect(
      await t.query(api.mailCorpus.countCorpusMessages, {
        internalSecret: SECRET,
        userId: USER,
        accountId: scope.accountId,
        after: TS - 1,
      }),
    ).toEqual({ count: 2, approximate: false });
  });

  test('mail counts stop at a byte budget and mark incomplete text/date scans approximate', async () => {
    const runtime = newHarness();
    // Documents from before the body split (IO-1) still hold their inline
    // HTML until the migration moves it. They fill the byte budget.
    await ingest(runtime, [message()]);
    await runtime.run(async (ctx) => {
      const template: any = await ctx.db.query('mailCorpusMessages').first();
      const { _id, _creationTime, bodyHash: _hash, excerptAt: _at, ...legacy } = template;
      for (let index = 0; index < 40; index += 1)
        await ctx.db.insert('mailCorpusMessages', {
          ...legacy,
          providerMessageId: `large-${index}`,
          htmlBody: 'x'.repeat(150_000),
        });
    });
    const args = { internalSecret: SECRET, userId: USER, accountId: scope.accountId };
    const result = await runtime.query(api.mailCorpus.countCorpusMessages, args);
    expect(result.approximate).toBe(true);
    expect(result.count).toBeGreaterThan(0);
    expect(result.count).toBeLessThan(40);
    expect(await runtime.query(api.mailCorpus.countCorpusMessages, { ...args, query: 'giraffe' })).toEqual(
      result,
    );
    expect(
      await runtime.query(api.mailCorpus.countCorpusMessages, { ...args, query: 'giraffe', after: TS + 1 }),
    ).toEqual({ count: 0, approximate: true });
    expect(await runtime.query(api.mailCorpus.countCorpusMessages, { ...args, accountId: 'other' })).toEqual({
      count: 0,
      approximate: false,
    });
  });

  test('listCorpusThreadMessages enforces tenancy in the filter', async () => {
    const t = newHarness();
    await ingest(t, [message()]);
    await ingest(t, [message({ providerMessageId: 'foreign_msg' })]);
    await t.run(async (ctx) => {
      // Simulate a cross-tenant row sharing the thread id on the same account.
      const mine = await ctx.db.query('mailCorpusMessages').collect();
      const { _id, _creationTime, ...copy } = mine[0] as never as Record<string, unknown> & {
        _id: unknown;
        _creationTime: unknown;
      };
      await ctx.db.insert('mailCorpusMessages', {
        ...(copy as any),
        userId: 'intruder',
        providerMessageId: 'intruder_msg',
      });
    });
    const rows = await t.query(api.mailCorpus.listCorpusThreadMessages, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerThreadId: 'thread_1',
    });
    expect(rows.every((row) => row.userId === USER)).toBe(true);
    expect(rows.some((row) => row.providerMessageId === 'intruder_msg')).toBe(false);
  });

  test('getCorpusThreadBundle projects ordered messages and reports body completeness', async () => {
    const t = newHarness();
    expect(
      await t.query(api.mailCorpus.getCorpusThreadBundle, {
        internalSecret: SECRET,
        userId: USER,
        accountId: scope.accountId,
        providerThreadId: 'missing',
      }),
    ).toBeNull();
    await ingest(t, [
      message({ htmlBody: '<p>First</p>' }),
      message({ providerMessageId: 'message_2', receivedAt: TS + 1_000 }),
    ]);
    const bundle = await t.query(api.mailCorpus.getCorpusThreadBundle, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerThreadId: 'thread_1',
    });
    expect(bundle?.messages.map((m) => m._id)).toEqual(['message_1', 'message_2']);
    expect(bundle?.messages[0].htmlBody).toBe('<p>First</p>');
    expect(bundle?.messages[1].htmlBody).toBeNull();
    expect(bundle?.bodiesComplete).toBe(false);
  });

  test('getCorpusThread and listRecentCorpusThreads project client shape', async () => {
    const t = newHarness();
    await ingest(t, [message()]);
    const thread = await t.query(api.mailCorpus.getCorpusThread, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerThreadId: 'thread_1',
    });
    expect(thread).toMatchObject({ _id: 'thread_1', account: 'account_1', subject: 'Project kickoff' });
    const recentAll = await t.query(api.mailCorpus.listRecentCorpusThreads, {
      internalSecret: SECRET,
      userId: USER,
    });
    expect(recentAll).toHaveLength(1);
    const recentScoped = await t.query(api.mailCorpus.listRecentCorpusThreads, {
      internalSecret: SECRET,
      userId: USER,
      accountId: 'account_other',
    });
    expect(recentScoped).toEqual([]);
  });
});

describe('Smart Category pages', () => {
  test('listSmartCategoryThreads pages the shared category query', async () => {
    const t = newHarness();
    await ingest(t, [message()]);
    const page = await t.query(api.mailCorpus.listSmartCategoryThreads, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      category: 'main',
      limit: 10,
    });
    expect(Array.isArray(page.items)).toBe(true);
  });
});
