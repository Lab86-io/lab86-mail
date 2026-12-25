import { afterAll, beforeAll, beforeEach, describe, expect, setSystemTime, test } from 'bun:test';
import { convexTest, type TestConvex } from 'convex-test';
import { api, internal } from '../convex/_generated/api';
import {
  dropAgendaEvents,
  OBLIGATION_RULES_VERSION,
  syncCalendarObligations,
  syncThreadObligations,
} from '../convex/obligations';
import schema from '../convex/schema';
import type { JevAssessment } from '../lib/jev/contract';
import type { NeedsYouSnapshot } from '../lib/obligations/contract';
import type { SenderSignals } from '../lib/obligations/recommend';
import { assessment } from './fixtures/jev';

// The recommendations on the Convex side (docs/recommendations.md): the
// compact calendar, the signals of the user, and the snapshot. Invented data.

const modules = {
  '../convex/_generated/api.js': () => import('../convex/_generated/api.js'),
  '../convex/obligations.ts': () => import('../convex/obligations'),
  '../convex/obligationViews.ts': () => import('../convex/obligationViews'),
  '../convex/calendarData.ts': () => import('../convex/calendarData'),
  '../convex/content.ts': () => import('../convex/content'),
  '../convex/jev.ts': () => import('../convex/jev'),
};
const SECRET = 'synthetic-recommendations';
const USER = 'owner';
const SELF = 'owner@example.test';
const scope = { internalSecret: SECRET, userId: USER };
const HOUR = 3_600_000;
const DAY = 24 * HOUR;
/** Tuesday, November 10, 2026, 08:30 in New York. */
const NOW = Date.parse('2026-11-10T08:30:00-05:00');
const ob = (api as any).obligations;
const calendar = (api as any).calendarData;

let previous: string | undefined;
beforeAll(() => {
  previous = process.env.LAB86_CONVEX_INTERNAL_SECRET;
  process.env.LAB86_CONVEX_INTERNAL_SECRET = SECRET;
});
beforeEach(() => setSystemTime(new Date(NOW)));
afterAll(() => {
  setSystemTime();
  if (previous === undefined) delete process.env.LAB86_CONVEX_INTERNAL_SECRET;
  else process.env.LAB86_CONVEX_INTERNAL_SECRET = previous;
});

type T = TestConvex<typeof schema>;

async function harness(): Promise<T> {
  const t = convexTest(schema, modules);
  await t.run(async (ctx) => {
    await ctx.db.insert('connectedAccounts', {
      userId: USER,
      accountId: 'acct',
      email: SELF,
      provider: 'google',
      grantId: 'grant-acct',
      status: 'connected',
      scopes: [],
      createdAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.insert('albatrossNotificationPreferences', {
      userId: USER,
      timezone: 'America/New_York',
      eveningCheckinEnabled: false,
      eveningCheckinLocalTime: '19:00',
      inAppEnabled: true,
      webPushEnabled: false,
      emailFallbackEnabled: false,
      emailFallbackDelayMinutes: 90,
      createdAt: NOW,
      updatedAt: NOW,
    });
    await ctx.db.insert('userDocs', {
      userId: USER,
      kind: 'needsYouFlag',
      key: 'default',
      doc: { enabled: true, rulesVersion: OBLIGATION_RULES_VERSION },
      createdAt: NOW,
      updatedAt: NOW,
    });
  });
  return t;
}

const event = (patch: Record<string, unknown> = {}) => ({
  providerEventId: 'evt-1',
  providerCalendarId: 'cal-1',
  title: 'Lease review',
  startAt: NOW + 2 * DAY,
  endAt: NOW + 2 * DAY + HOUR,
  organizer: { name: 'Owner', email: SELF },
  participants: [
    { name: 'Tomas Weber', email: 'tomas@weberlaw.test', status: 'yes' },
    { email: SELF, status: 'yes' },
  ],
  ...patch,
});
const upsert = (t: T, events: unknown[], accountId = 'acct') =>
  t.mutation(calendar.upsertEventBatch, {
    ...scope,
    accountId,
    grantId: `grant-${accountId}`,
    provider: 'google',
    events,
  });
const small = (t: T, kind: string) =>
  t.run((ctx) =>
    ctx.db
      .query('userDocs')
      .withIndex('by_user_kind_key', (q) => q.eq('userId', USER).eq('kind', kind).eq('key', 'default'))
      .unique(),
  );
const agenda = async (t: T) => (await small(t, 'needsYouAgenda'))?.doc?.events ?? [];
const senders = async (t: T): Promise<Record<string, unknown>> =>
  Object.fromEntries(
    ((await small(t, 'needsYouSignals'))?.doc?.senders ?? []).map(({ key, ...entry }: { key: string }) => [
      key,
      entry,
    ]),
  );
const snapshot = (t: T) =>
  t.withIdentity({ subject: USER }).query(ob.needsYou, {}) as Promise<NeedsYouSnapshot>;

/** Syncs one thread with one question of Tomas. */
async function ask(
  t: T,
  threadId: string,
  body: string,
  patch: Partial<JevAssessment> = {},
  at = NOW - HOUR,
) {
  const messageId = `${threadId}-m1`;
  await t.run((ctx) =>
    syncThreadObligations(ctx, {
      userId: USER,
      accountId: 'acct',
      threadId,
      subject: 'The lease',
      messages: [{ id: messageId, from: 'Tomas Weber <tomas@weberlaw.test>', to: SELF, body, date: at }],
      latestMessageId: messageId,
      assessment: assessment({
        sourceMessageId: messageId,
        obligations: [{ kind: 'reply', evidence: { messageId, text: body }, probability: 0.95 }],
        ...patch,
      }),
      at: NOW,
      selfAddresses: [SELF],
      corrections: [],
      preference: null,
      fill: true,
    } as any),
  );
}

describe('the compact calendar', () => {
  test('it follows a new, moved, cancelled, and deleted event', async () => {
    const t = await harness();
    await upsert(t, [
      event(),
      event({ providerEventId: 'far', startAt: NOW + 12 * DAY, endAt: NOW + 13 * DAY }),
    ]);
    expect(await agenda(t)).toEqual([
      {
        id: 'evt-1',
        title: 'Lease review',
        startAt: NOW + 2 * DAY,
        endAt: NOW + 2 * DAY + HOUR,
        people: ['tomas@weberlaw.test'],
        held: true,
      },
    ]);
    await upsert(t, [event({ startAt: NOW + 3 * DAY, endAt: NOW + 3 * DAY + HOUR })]);
    expect(await agenda(t)).toMatchObject([{ id: 'evt-1', startAt: NOW + 3 * DAY }]);
    await upsert(t, [event({ status: 'cancelled' })]);
    expect(await agenda(t)).toEqual([]);
    await upsert(t, [event({ status: 'confirmed' })]);
    expect(await agenda(t)).toHaveLength(1);
    await t.run(async (ctx) => {
      const rows = await ctx.db.query('calendarEvents').collect();
      await dropAgendaEvents(ctx, USER, rows, NOW);
    });
    expect(await agenda(t)).toEqual([]);
  });

  test('a meeting in two accounts stays while one of its copies still holds the time', async () => {
    const t = await harness();
    await t.run((ctx) =>
      ctx.db.insert('connectedAccounts', {
        userId: USER,
        accountId: 'work',
        email: 'owner@work.test',
        provider: 'google',
        grantId: 'grant-work',
        status: 'connected',
        scopes: [],
        createdAt: NOW,
        updatedAt: NOW,
      }),
    );
    const drop = (accountId: string) =>
      t.run(async (ctx) => {
        const rows = await ctx.db
          .query('calendarEvents')
          .withIndex('by_account_event', (q) => q.eq('accountId', accountId).eq('providerEventId', 'evt-1'))
          .collect();
        await dropAgendaEvents(ctx, USER, rows, NOW);
        for (const row of rows) await ctx.db.delete(row._id);
      });
    const ids = async () => (await agenda(t)).map((kept: { id: string }) => kept.id);
    await upsert(t, [event()]);
    await upsert(t, [event()], 'work');
    // The two copies are one meeting.
    expect(await ids()).toEqual(['evt-1']);
    await upsert(t, [event({ status: 'cancelled' })], 'work');
    expect(await ids()).toEqual(['evt-1']);
    await upsert(t, [event({ status: 'confirmed' })], 'work');
    await drop('acct');
    expect(await ids()).toEqual(['evt-1']);
    await drop('work');
    expect(await ids()).toEqual([]);
  });

  test('a pass with no change writes nothing, and a new day writes once, so a live page runs again', async () => {
    const t = await harness();
    await upsert(t, [event()]);
    const pass = (at: number) => t.run((ctx) => syncCalendarObligations(ctx, USER, [], { at }));
    const first = await small(t, 'needsYouAgenda');
    await pass(NOW + HOUR);
    expect(await small(t, 'needsYouAgenda')).toEqual(first);
    await pass(NOW + DAY);
    const next = await small(t, 'needsYouAgenda');
    expect(next?.updatedAt).toBe(NOW + DAY);
    expect(next?.doc?.events).toEqual(first?.doc?.events);
  });
});

describe('the snapshot', () => {
  test('an open item carries its recommendation, and an older client reads the same reason', async () => {
    const t = await harness();
    await upsert(t, [event()]);
    await ask(t, 'th-1', 'Could you send me your comments on clause 7 before we meet on Thursday?');
    const [row] = await t.run((ctx) => ctx.db.query('obligations').collect());
    expect(row.evidence).toMatchObject({ eventLimit: 'before we meet on Thursday' });
    const [item] = (await snapshot(t)).items;
    expect(item.recommendation).toMatchObject({
      what: 'Could you send me your comments on clause 7 before we meet on Thursday?',
      why: 'Before “Lease review”, on Thursday at 8:30 AM.',
      due: { at: NOW + 2 * DAY, fact: { kind: 'event', eventId: 'evt-1' } },
      place: 'home',
      rank: 1,
      step: { kind: 'reply', accountId: 'acct', threadId: 'th-1' },
    });
    expect(item.why).toBe(item.recommendation!.why!);
    expect(item.dueAt).toBe(NOW + 2 * DAY);
  });

  test('a closed item has none, and the server snapshot is the same as the live one', async () => {
    const t = await harness();
    await ask(t, 'th-1', 'Which color do you want? We cannot order until you pick one.');
    const live = await snapshot(t);
    expect(live.items[0].recommendation?.why).toBe('“We cannot order until you pick one.”');
    expect(await t.query((api as any).obligationViews.snapshotFor, scope)).toEqual(live);
    await t.mutation(ob.act, { ...scope, id: live.items[0].id, action: 'done' });
    expect((await snapshot(t)).items[0].recommendation).toBeUndefined();
  });
});

describe('what the user did with a sender', () => {
  test('two Not mine take the sender off Home; Undo and Done bring it back', async () => {
    const t = await harness();
    for (const id of ['th-1', 'th-2', 'th-3']) await ask(t, id, `Could you confirm the roster of ${id}?`);
    const act = async (threadId: string, action: string) => {
      const found = (await snapshot(t)).items.find((item) => item.threadId === threadId);
      const correction = {
        id: `thread:${threadId}`,
        scope: 'thread',
        accountId: 'acct',
        match: threadId,
        brief: 'exclude',
      };
      return t.mutation(ob.act, {
        ...scope,
        id: found!.id,
        action,
        ...(action === 'not_mine' ? { correction } : {}),
      });
    };
    const place = async () =>
      (await snapshot(t)).items.find((item) => item.threadId === 'th-3')?.recommendation?.place;
    await act('th-1', 'not_mine');
    expect(await place()).toBe('home');
    setSystemTime(new Date(NOW + 60_000));
    await act('th-2', 'not_mine');
    expect(await senders(t)).toMatchObject({ 'tomas@weberlaw.test': { notMine: 2 } });
    expect(await place()).toBe('list');
    await act('th-2', 'undo');
    expect(await senders(t)).toMatchObject({ 'tomas@weberlaw.test': { notMine: 1 } });
    expect(await place()).toBe('home');
    await act('th-2', 'done');
    expect(await senders(t)).toMatchObject({ 'tomas@weberlaw.test': { notMine: 1, handled: 1 } });
    await act('th-2', 'undo');
    expect(await senders(t)).toMatchObject({ 'tomas@weberlaw.test': { handled: 0 } });
  });

  test('a notice that ages out with no action counts as passed over; a code counts nothing', async () => {
    const t = await harness();
    const row = (patch: Record<string, unknown>) =>
      t.run((ctx) =>
        ctx.db.insert('obligations', {
          userId: USER,
          kind: 'change',
          source: 'mail',
          sourceKey: 'mail:acct:n1',
          accountId: 'acct',
          threadId: 'n1',
          title: 'Our terms changed.',
          asker: 'Shop',
          askerAddress: 'news@shop.test',
          why: 'Shop reports a change.',
          due: 'none',
          probability: 0.9,
          state: 'open',
          pushLevel: 'none',
          openedAt: NOW - 20 * DAY,
          sourceAt: NOW - 20 * DAY,
          sweepAt: NOW - HOUR,
          createdAt: NOW - 20 * DAY,
          updatedAt: NOW - 20 * DAY,
          ...patch,
        } as any),
      );
    await row({});
    const code = await row({
      kind: 'code',
      sourceKey: 'mail:acct:c1',
      askerAddress: 'code@bank.test',
      sweepAt: undefined,
    });
    await t.mutation((internal as any).obligations.sweep, {});
    await t.mutation(ob.act, { ...scope, id: String(code), action: 'done' });
    expect(await senders(t)).toEqual({ 'news@shop.test': { ignored: 1, at: NOW } });
  });

  test('an Undo takes back only its own count, and any name is a sender', async () => {
    const t = await harness();
    const add = (id: string) =>
      t.run((ctx) =>
        ctx.db.insert('obligations', {
          userId: USER,
          kind: 'action',
          source: 'slack',
          sourceKey: `slack:${id}`,
          title: 'Can you look at the draft?',
          asker: 'José Díaz',
          why: 'José Díaz asks.',
          due: 'none',
          probability: 0.9,
          state: 'open',
          pushLevel: 'none',
          openedAt: NOW - HOUR,
          createdAt: NOW - HOUR,
          updatedAt: NOW - HOUR,
        } as any),
      );
    const [old, first, second] = [await add('0'), await add('1'), await add('2')];
    const act = (id: unknown, action: string) => t.mutation(ob.act, { ...scope, id: String(id), action });
    const handled = async () => ((await senders(t))['slack:josé díaz'] as SenderSignals | undefined)?.handled;
    expect(await act(old, 'done')).toMatchObject({ ok: true });
    setSystemTime(new Date(NOW + 60_000));
    await act(first, 'done');
    await act(second, 'done');
    expect(await handled()).toBe(3);
    setSystemTime(new Date(NOW + 65_000));
    await act(first, 'undo');
    // The other quick answer stays.
    expect(await handled()).toBe(2);
    await act(second, 'undo');
    expect(await handled()).toBe(1);
    // The snapshot reads the saved list again.
    expect((await snapshot(t)).items.filter((item) => item.state === 'open')).toHaveLength(2);
  });

  test('one Not mine on two notices counts once, and Undo of both takes back one', async () => {
    const t = await harness();
    const add = (id: string) =>
      t.run((ctx) =>
        ctx.db.insert('obligations', {
          userId: USER,
          kind: 'action',
          source: 'slack',
          sourceKey: `slack:${id}`,
          title: 'Can you look at the draft?',
          asker: 'Ines Example',
          why: 'Ines Example asks.',
          due: 'none',
          probability: 0.9,
          state: 'open',
          pushLevel: 'none',
          openedAt: NOW - HOUR,
          createdAt: NOW - HOUR,
          updatedAt: NOW - HOUR,
        } as any),
      );
    const [first, second] = [await add('1'), await add('2')];
    const act = (id: unknown, action: string) => t.mutation(ob.act, { ...scope, id: String(id), action });
    await act(first, 'not_mine');
    await act(second, 'not_mine');
    expect(await senders(t)).toMatchObject({ 'slack:ines example': { notMine: 1 } });
    await act(first, 'undo');
    await act(second, 'undo');
    expect(await senders(t)).toMatchObject({ 'slack:ines example': { notMine: 0 } });
  });
});
