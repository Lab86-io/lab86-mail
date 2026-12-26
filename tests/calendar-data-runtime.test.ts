import { afterAll, beforeAll, describe, expect, test } from 'bun:test';
import { convexTest } from 'convex-test';
import { api, internal } from '../convex/_generated/api';
import schema from '../convex/schema';

const convexModules = {
  '../convex/_generated/api.js': () => import('../convex/_generated/api.js'),
  '../convex/calendarData.ts': () => import('../convex/calendarData'),
  '../convex/calendarSync.ts': () => import('../convex/calendarSync'),
};

const SECRET = 'calendar-data-runtime-secret';
const USER = 'calendar_runtime_user';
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

// Window reads show only events of connected accounts, so read tests seed
// the user's accounts first.
async function harnessWithAccounts(accounts: Record<string, 'connected' | 'error'> = {}) {
  const t = newHarness();
  const all = { account_1: 'connected', account_2: 'connected', ...accounts } as const;
  await t.run(async (ctx) => {
    for (const [accountId, status] of Object.entries(all))
      await ctx.db.insert('connectedAccounts', {
        userId: USER,
        accountId,
        email: `${accountId}@example.test`,
        provider: 'google',
        grantId: `grant_${accountId}`,
        status,
        scopes: [],
        createdAt: BASE,
        updatedAt: BASE,
      });
  });
  return t;
}

const HOUR = 3_600_000;
const BASE = Date.UTC(2026, 6, 20, 12, 0, 0); // 2026-07-20T12:00Z

function eventInput(overrides: Record<string, unknown> = {}) {
  return {
    providerEventId: 'event_1',
    providerCalendarId: 'cal_1',
    title: 'Quarterly planning zebra',
    startAt: BASE,
    endAt: BASE + HOUR,
    ...overrides,
  };
}

describe('calendar and event upserts', () => {
  test('upsertCalendarBatch inserts, patches, and prunes missing calendars with their events', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertCalendarBatch, {
      ...scope,
      calendars: [
        { providerCalendarId: 'cal_1', name: 'Primary', isPrimary: true },
        { providerCalendarId: 'cal_2', name: 'Secondary' },
      ],
    });
    await t.mutation(api.calendarData.upsertCalendarBatch, {
      ...scope,
      calendars: [{ providerCalendarId: 'cal_1', name: 'Primary renamed' }],
    });
    let calendars = await t.query(api.calendarData.listCalendars, { internalSecret: SECRET, userId: USER });
    expect(calendars.map((c) => c.name).sort()).toEqual(['Primary renamed', 'Secondary']);

    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [eventInput({ providerCalendarId: 'cal_2', providerEventId: 'event_on_2' })],
    });

    const result = await t.mutation(api.calendarData.upsertCalendarBatch, {
      ...scope,
      calendars: [{ providerCalendarId: 'cal_1', name: 'Primary renamed' }],
      pruneMissing: true,
    });
    expect(result).toEqual({ ok: true, count: 1, skipped: 1 });
    calendars = await t.query(api.calendarData.listCalendars, { internalSecret: SECRET, userId: USER });
    expect(calendars.map((c) => c.providerCalendarId)).toEqual(['cal_1']);
    expect(await t.run((ctx) => ctx.db.query('calendarEvents').collect())).toHaveLength(0);
  });

  test('upsertEventBatch derives search fields, patches in place, and rejects cross-user collisions', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        eventInput({
          description: 'Deep dive',
          participants: [{ name: 'Ada Lovelace', email: 'ada@example.com' }],
          organizer: { email: 'org@example.com' },
        }),
      ],
    });
    let row = await t.run((ctx) => ctx.db.query('calendarEvents').unique());
    expect(row?.searchText).toContain('Quarterly planning zebra');
    expect(row?.searchText).toContain('ada@example.com');
    expect(row?.yearMonth).toBe('2026-07');

    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [eventInput({ title: 'Retitled zebra' })],
    });
    const rows = await t.run((ctx) => ctx.db.query('calendarEvents').collect());
    expect(rows).toHaveLength(1);
    row = rows[0];
    expect(row.title).toBe('Retitled zebra');

    await expect(
      t.mutation(api.calendarData.upsertEventBatch, {
        ...scope,
        userId: 'other_user',
        events: [eventInput()],
      }),
    ).rejects.toThrow(/Cross-user calendar event collision/);
  });

  test('an equal event writes nothing, and a removed field clears', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [eventInput({ description: 'Deep dive' })],
    });
    const first = await t.run((ctx) => ctx.db.query('calendarEvents').unique());
    await new Promise((resolve) => setTimeout(resolve, 5));
    const again = await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [eventInput({ description: 'Deep dive' })],
    });
    expect(again).toEqual({ ok: true, count: 1, skipped: 1 });
    expect(await t.run((ctx) => ctx.db.query('calendarEvents').unique())).toEqual(first);

    const changed = await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [eventInput()],
    });
    expect(changed).toEqual({ ok: true, count: 1, skipped: 0 });
    const cleared = await t.run((ctx) => ctx.db.query('calendarEvents').unique());
    expect(cleared?.description).toBeUndefined();
    expect(cleared?.updatedAt).toBeGreaterThan(first!.updatedAt);
    expect(
      await t.mutation(api.calendarData.upsertEventBatch, { ...scope, events: [eventInput()] }),
    ).toMatchObject({ skipped: 1 });
  });

  test('an equal calendar keeps its row and user settings', async () => {
    const t = newHarness();
    const calendars = [{ providerCalendarId: 'cal_1', name: 'Work', hexColor: '#336699' }];
    await t.mutation(api.calendarData.upsertCalendarBatch, { ...scope, calendars });
    await t.run(async (ctx) => {
      const row = await ctx.db.query('calendars').unique();
      await ctx.db.patch(row!._id, { hidden: true, colorIndex: 3 });
    });
    const before = await t.run((ctx) => ctx.db.query('calendars').unique());
    expect(await t.mutation(api.calendarData.upsertCalendarBatch, { ...scope, calendars })).toMatchObject({
      skipped: 1,
    });
    expect(await t.run((ctx) => ctx.db.query('calendars').unique())).toEqual(before);
  });

  test('mutations reject a bad internal secret', async () => {
    const t = newHarness();
    await expect(
      t.mutation(api.calendarData.upsertEventBatch, { ...scope, internalSecret: 'nope', events: [] }),
    ).rejects.toThrow(/Invalid Convex internal secret/);
  });
});

describe('the live Today schedule', () => {
  test('a signed-in user reads the events of one day, with only the fields the page shows', async () => {
    const t = await harnessWithAccounts();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        eventInput({
          description: 'A private agenda',
          location: 'Studio',
          conferencing: { provider: 'Meet', details: { url: 'https://meet.example.test/zebra' } },
          participants: [{ email: 'a@example.test' }],
        }),
        eventInput({ providerEventId: 'event_next_day', startAt: BASE + 30 * HOUR, endAt: BASE + 31 * HOUR }),
      ],
    });
    const window = { startAt: BASE - HOUR, endAt: BASE + 12 * HOUR };
    const own = await t.withIdentity({ subject: USER }).query(api.calendarData.myDayEvents, window);
    expect(own).toEqual([
      {
        id: 'account_1:event_1',
        accountId: 'account_1',
        calendarId: 'cal_1',
        title: 'Quarterly planning zebra',
        startAt: BASE,
        endAt: BASE + HOUR,
        location: 'Studio',
        joinUrl: 'https://meet.example.test/zebra',
      },
    ]);
    expect(
      await t.withIdentity({ subject: 'someone_else' }).query(api.calendarData.myDayEvents, window),
    ).toEqual([]);
  });

  test('a window wider than a day, or a backward one, reads nothing', async () => {
    const t = await harnessWithAccounts();
    await t.mutation(api.calendarData.upsertEventBatch, { ...scope, events: [eventInput()] });
    const as = t.withIdentity({ subject: USER });
    expect(
      await as.query(api.calendarData.myDayEvents, { startAt: BASE - HOUR, endAt: BASE + 30 * HOUR }),
    ).toEqual([]);
    expect(await as.query(api.calendarData.myDayEvents, { startAt: BASE + HOUR, endAt: BASE })).toEqual([]);
  });

  test('a read without sign-in fails', async () => {
    const t = await harnessWithAccounts();
    await expect(
      t.query(api.calendarData.myDayEvents, { startAt: BASE, endAt: BASE + HOUR }),
    ).rejects.toThrow();
  });
});

describe('event deletion', () => {
  test('deleteEvent removes the row and its recurring instances on request', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        eventInput({ providerEventId: 'master', recurrence: ['RRULE:FREQ=DAILY'] }),
        eventInput({
          providerEventId: 'inst_1',
          masterEventId: 'master',
          startAt: BASE + 24 * HOUR,
          endAt: BASE + 25 * HOUR,
        }),
        eventInput({
          providerEventId: 'inst_other_cal',
          providerCalendarId: 'cal_9',
          masterEventId: 'master',
        }),
        eventInput({ providerEventId: 'unrelated' }),
      ],
    });
    await t.mutation(api.calendarData.deleteEvent, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerCalendarId: 'cal_1',
      providerEventId: 'master',
      includeInstances: true,
    });
    const remaining = await t.run((ctx) => ctx.db.query('calendarEvents').collect());
    // The instance on another calendar is skipped when a calendar id was given.
    expect(remaining.map((r) => r.providerEventId).sort()).toEqual(['inst_other_cal', 'unrelated']);
  });

  test("deleteEvent never removes another user's row", async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertEventBatch, { ...scope, events: [eventInput()] });
    await t.mutation(api.calendarData.deleteEvent, {
      internalSecret: SECRET,
      userId: 'someone_else',
      accountId: scope.accountId,
      providerEventId: 'event_1',
    });
    expect(await t.run((ctx) => ctx.db.query('calendarEvents').collect())).toHaveLength(1);
  });

  test('removeCalendar drops the calendar and its events', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertCalendarBatch, {
      ...scope,
      calendars: [{ providerCalendarId: 'cal_1', name: 'Doomed' }],
    });
    await t.mutation(api.calendarData.upsertEventBatch, { ...scope, events: [eventInput()] });
    await t.mutation(api.calendarData.removeCalendar, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerCalendarId: 'cal_1',
    });
    expect(await t.run((ctx) => ctx.db.query('calendars').collect())).toHaveLength(0);
    expect(await t.run((ctx) => ctx.db.query('calendarEvents').collect())).toHaveLength(0);
  });

  test('setCalendarHiddenInternal hides only matching-owner calendars and tolerates misses', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertCalendarBatch, {
      ...scope,
      calendars: [{ providerCalendarId: 'cal_1', name: 'Hideable' }],
    });
    expect(
      await t.mutation(api.calendarData.setCalendarHiddenInternal, {
        internalSecret: SECRET,
        userId: USER,
        accountId: scope.accountId,
        providerCalendarId: 'missing',
        hidden: true,
      }),
    ).toEqual({ ok: true });
    await t.mutation(api.calendarData.setCalendarHiddenInternal, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerCalendarId: 'cal_1',
      hidden: true,
    });
    const row = await t.run((ctx) => ctx.db.query('calendars').unique());
    expect(row?.hidden).toBe(true);
  });
});

describe('reconcileWindow', () => {
  test('prunes window rows missing from the keep list and leaves the rest', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        eventInput({ providerEventId: 'keep_me' }),
        eventInput({ providerEventId: 'prune_me', startAt: BASE + HOUR, endAt: BASE + 2 * HOUR }),
        eventInput({ providerEventId: 'after_window', startAt: BASE + 100 * HOUR, endAt: BASE + 101 * HOUR }),
      ],
    });
    const result = await t.mutation(api.calendarData.reconcileWindow, {
      ...scope,
      providerCalendarId: 'cal_1',
      windowStart: BASE - HOUR,
      windowEnd: BASE + 10 * HOUR,
      keepProviderEventIds: ['keep_me'],
    });
    expect(result).toMatchObject({ ok: true, pruned: 1, done: true });
    const remaining = await t.run((ctx) => ctx.db.query('calendarEvents').collect());
    expect(remaining.map((r) => r.providerEventId).sort()).toEqual(['after_window', 'keep_me']);
  });
});

describe('reconcileWindow read bound', () => {
  test('endBefore keeps the read to rows that end before it', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        eventInput({ providerEventId: 'gone_soon', startAt: BASE + HOUR, endAt: BASE + 2 * HOUR }),
        eventInput({ providerEventId: 'long_event', startAt: BASE + HOUR, endAt: BASE + 900 * HOUR }),
      ],
    });
    const result = await t.mutation(api.calendarData.reconcileWindow, {
      ...scope,
      providerCalendarId: 'cal_1',
      windowStart: BASE,
      windowEnd: BASE + 10 * HOUR,
      endBefore: BASE + 100 * HOUR,
      keepProviderEventIds: [],
    });
    expect(result).toMatchObject({ pruned: 1, done: true });
    const remaining = await t.run((ctx) => ctx.db.query('calendarEvents').collect());
    // The long event ends past the bound, so the daily full pass owns it.
    expect(remaining.map((row) => row.providerEventId)).toEqual(['long_event']);
  });
});

describe('calendar cron targets', () => {
  test('syncTargets lists each user with a connected account once', async () => {
    const t = await harnessWithAccounts({ account_2: 'error' });
    await t.run(async (ctx) => {
      await ctx.db.insert('connectedAccounts', {
        userId: USER,
        accountId: 'account_3',
        email: 'a3@example.test',
        provider: 'google',
        grantId: 'grant_3',
        status: 'connected',
        scopes: [],
        createdAt: BASE,
        updatedAt: BASE,
      });
      await ctx.db.insert('connectedAccounts', {
        userId: 'dead_user',
        accountId: 'dead_account',
        email: 'dead@example.test',
        provider: 'google',
        grantId: 'grant_dead',
        status: 'error',
        scopes: [],
        createdAt: BASE,
        updatedAt: BASE,
      });
    });
    expect(await t.query(internal.calendarSync.syncTargets, {})).toEqual([USER]);
  });

  test('the tick posts each target user once, and stops without an app URL', async () => {
    const t = await harnessWithAccounts();
    const originalFetch = globalThis.fetch;
    const savedUrl = process.env.LAB86_MAIL_PUBLIC_URL;
    const posts: Array<{ url: string; body: string }> = [];
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      posts.push({ url: String(url), body: String(init.body) });
      return new Response('{}', { status: 202 });
    }) as typeof fetch;
    try {
      delete process.env.LAB86_MAIL_PUBLIC_URL;
      await t.action(internal.calendarSync.tick, {});
      expect(posts).toHaveLength(0);
      process.env.LAB86_MAIL_PUBLIC_URL = 'https://mail.example.test/';
      await t.action(internal.calendarSync.tick, {});
      expect(posts).toEqual([
        { url: 'https://mail.example.test/api/cron/calendar-sync', body: JSON.stringify({ userId: USER }) },
      ]);
    } finally {
      globalThis.fetch = originalFetch;
      if (savedUrl === undefined) delete process.env.LAB86_MAIL_PUBLIC_URL;
      else process.env.LAB86_MAIL_PUBLIC_URL = savedUrl;
    }
  });
});

describe('sync state machine', () => {
  test('markSyncState inserts, patches, and clears errors on healthy statuses', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.markSyncState, {
      ...scope,
      status: 'error',
      error: 'boom',
      eventsSynced: 5,
    });
    let state = await t.query(api.calendarData.getSyncState, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
    });
    expect(state).toMatchObject({ status: 'error', error: 'boom', eventsSynced: 5 });

    await t.mutation(api.calendarData.markSyncState, {
      ...scope,
      status: 'ready',
      calendarsSynced: 2,
      lastFullSyncAt: BASE,
    });
    state = await t.query(api.calendarData.getSyncState, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
    });
    expect(state).toMatchObject({
      status: 'ready',
      calendarsSynced: 2,
      eventsSynced: 5,
      lastFullSyncAt: BASE,
    });
    expect(state?.error).toBeUndefined();

    const states = await t.query(api.calendarData.getSyncStates, { internalSecret: SECRET, userId: USER });
    expect(states).toHaveLength(1);
  });

  test('claimCalendarSync respects active and unauthorized states unless forced', async () => {
    const t = newHarness();
    const first = await t.mutation(api.calendarData.claimCalendarSync, { ...scope });
    expect(first.claimed).toBe(true);
    const second = await t.mutation(api.calendarData.claimCalendarSync, { ...scope });
    expect(second).toMatchObject({ claimed: false, reason: 'active' });
    const forced = await t.mutation(api.calendarData.claimCalendarSync, { ...scope, force: true });
    expect(forced.claimed).toBe(true);

    await t.mutation(api.calendarData.markSyncState, { ...scope, status: 'unauthorized' });
    const blocked = await t.mutation(api.calendarData.claimCalendarSync, { ...scope });
    expect(blocked).toMatchObject({ claimed: false, reason: 'unauthorized' });
    const reclaimed = await t.mutation(api.calendarData.claimCalendarSync, {
      ...scope,
      force: true,
      progress: { stage: 'retry' },
    });
    expect(reclaimed.claimed).toBe(true);
    expect(reclaimed.state?.progress).toEqual({ stage: 'retry' });
  });
});

describe('event reads', () => {
  test('getEventByProviderId scopes by user and optional calendar', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertEventBatch, { ...scope, events: [eventInput()] });
    const withCal = await t.query(api.calendarData.getEventByProviderId, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerCalendarId: 'cal_1',
      providerEventId: 'event_1',
    });
    expect(withCal?.providerEventId).toBe('event_1');
    const withoutCal = await t.query(api.calendarData.getEventByProviderId, {
      internalSecret: SECRET,
      userId: USER,
      accountId: scope.accountId,
      providerEventId: 'event_1',
    });
    expect(withoutCal?._id).toBe(withCal?._id);
    expect(
      await t.query(api.calendarData.getEventByProviderId, {
        internalSecret: SECRET,
        userId: 'other',
        accountId: scope.accountId,
        providerEventId: 'event_1',
      }),
    ).toBeNull();
  });

  test('listEvents returns overlapping events and hides cancelled ones', async () => {
    const t = await harnessWithAccounts();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        eventInput({ providerEventId: 'inside' }),
        // Started before the window but still running into it.
        eventInput({ providerEventId: 'overlap', startAt: BASE - 3 * HOUR, endAt: BASE + HOUR }),
        eventInput({ providerEventId: 'cancelled', status: 'cancelled' }),
        eventInput({ providerEventId: 'before', startAt: BASE - 5 * HOUR, endAt: BASE - 4 * HOUR }),
      ],
    });
    const rows = await t.query(api.calendarData.listEvents, {
      internalSecret: SECRET,
      userId: USER,
      startAt: BASE - HOUR,
      endAt: BASE + 5 * HOUR,
    });
    expect(rows.map((r) => r.providerEventId).sort()).toEqual(['inside', 'overlap']);
  });

  test('listEvents returns the window even when old history exceeds the limit (CAL-1)', async () => {
    const t = await harnessWithAccounts();
    const DAY = 24 * HOUR;
    // Thirty old events in the 62-day span lookback, all over before the window.
    const history = Array.from({ length: 30 }, (_, index) =>
      eventInput({
        providerEventId: `old_${index}`,
        startAt: BASE - (index + 2) * DAY,
        endAt: BASE - (index + 2) * DAY + HOUR,
      }),
    );
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        ...history,
        eventInput({ providerEventId: 'today' }),
        // A week-long trip that started before the window and still runs.
        eventInput({ providerEventId: 'trip', startAt: BASE - 5 * DAY, endAt: BASE + 2 * DAY, allDay: true }),
      ],
    });
    const rows = await t.query(api.calendarData.listEvents, {
      internalSecret: SECRET,
      userId: USER,
      startAt: BASE - HOUR,
      endAt: BASE + 5 * HOUR,
      limit: 10,
    });
    expect(rows.map((r) => r.providerEventId)).toEqual(['trip', 'today']);

    const page = await t.query(api.calendarData.listEventsPage, {
      internalSecret: SECRET,
      userId: USER,
      startAt: BASE - HOUR,
      endAt: BASE + 5 * HOUR,
      limit: 10,
    });
    expect(page.truncated).toBe(false);
    expect(page.events).toHaveLength(2);
  });

  test('listEventsPage marks a capped window as truncated (CAL-1)', async () => {
    const t = await harnessWithAccounts();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: Array.from({ length: 4 }, (_, index) =>
        eventInput({
          providerEventId: `slot_${index}`,
          startAt: BASE + index * HOUR,
          endAt: BASE + (index + 1) * HOUR,
        }),
      ),
    });
    const page = await t.query(api.calendarData.listEventsPage, {
      internalSecret: SECRET,
      userId: USER,
      startAt: BASE,
      endAt: BASE + 10 * HOUR,
      limit: 3,
    });
    expect(page.truncated).toBe(true);
    expect(page.events.map((r) => r.providerEventId)).toEqual(['slot_0', 'slot_1', 'slot_2']);
    const count = await t.query(api.calendarData.countEvents, {
      internalSecret: SECRET,
      userId: USER,
      startAt: BASE,
      endAt: BASE + 10 * HOUR,
    });
    expect(count).toEqual({ count: 4, approximate: false });
  });

  test('searchEvents text search reads the canonical event table', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        eventInput({ providerEventId: 'canonical_evt', title: 'Zebra summit' }),
        eventInput({ providerEventId: 'other_evt', title: 'Quarterly review' }),
      ],
    });
    const found = await t.query(api.calendarData.searchEvents, {
      internalSecret: SECRET,
      userId: USER,
      query: 'zebra',
    });
    expect(found.map((r) => r.providerEventId)).toEqual(['canonical_evt']);
  });

  test('searchEvents window and unfiltered paths apply account/calendar filters', async () => {
    const t = await harnessWithAccounts();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        eventInput({ providerEventId: 'a1' }),
        eventInput({ providerEventId: 'a2', providerCalendarId: 'cal_2' }),
      ],
    });
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      accountId: 'account_2',
      events: [eventInput({ providerEventId: 'b1' })],
    });
    const windowRows = await t.query(api.calendarData.searchEvents, {
      internalSecret: SECRET,
      userId: USER,
      startAt: BASE - HOUR,
      endAt: BASE + 2 * HOUR,
      accountIds: ['account_1'],
      calendarIds: ['cal_1'],
    });
    expect(windowRows.map((r) => r.providerEventId)).toEqual(['a1']);
    const recentRows = await t.query(api.calendarData.searchEvents, {
      internalSecret: SECRET,
      userId: USER,
      accountIds: ['account_2'],
      limit: 5,
    });
    expect(recentRows.map((r) => r.providerEventId)).toEqual(['b1']);
  });

  test('countEvents counts text and window matches without approximation on small data', async () => {
    const t = await harnessWithAccounts();
    await t.mutation(api.calendarData.upsertEventBatch, {
      ...scope,
      events: [
        eventInput({ providerEventId: 'c1', title: 'Walrus standup' }),
        eventInput({
          providerEventId: 'c2',
          title: 'Walrus retro',
          startAt: BASE + 2 * HOUR,
          endAt: BASE + 3 * HOUR,
        }),
        eventInput({ providerEventId: 'c3', title: 'Unrelated' }),
      ],
    });
    const byText = await t.query(api.calendarData.countEvents, {
      internalSecret: SECRET,
      userId: USER,
      query: 'walrus',
    });
    expect(byText).toEqual({ count: 2, approximate: false });
    const byWindow = await t.query(api.calendarData.countEvents, {
      internalSecret: SECRET,
      userId: USER,
      startAt: BASE - HOUR,
      endAt: BASE + HOUR,
    });
    expect(byWindow).toEqual({ count: 2, approximate: false });
    const all = await t.query(api.calendarData.countEvents, { internalSecret: SECRET, userId: USER });
    expect(all).toEqual({ count: 3, approximate: false });
  });
});

describe('user-facing calendar surface', () => {
  test('setCalendarColor clamps the palette slot and enforces ownership', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertCalendarBatch, {
      ...scope,
      calendars: [{ providerCalendarId: 'cal_1', name: 'Colorful' }],
    });
    const calendarId = (await t.run((ctx) => ctx.db.query('calendars').unique()))!._id;
    const asOwner = t.withIdentity({ subject: USER });
    await asOwner.mutation(api.calendarData.setCalendarColor, { calendarId, colorIndex: 42 });
    expect((await t.run((ctx) => ctx.db.get(calendarId)))?.colorIndex).toBe(9);
    await asOwner.mutation(api.calendarData.setCalendarColor, { calendarId, colorIndex: -3 });
    expect((await t.run((ctx) => ctx.db.get(calendarId)))?.colorIndex).toBe(0);
    const stranger = t.withIdentity({ subject: 'stranger' });
    await expect(
      stranger.mutation(api.calendarData.setCalendarColor, { calendarId, colorIndex: 1 }),
    ).rejects.toThrow(/Calendar not found/);
    await expect(
      t.mutation(api.calendarData.setCalendarColor, { calendarId, colorIndex: 1 }),
    ).rejects.toThrow(/Not authenticated/);
  });

  test('liveCalendars joins sync states with connected account emails', async () => {
    const t = newHarness();
    await t.mutation(api.calendarData.upsertCalendarBatch, {
      ...scope,
      calendars: [{ providerCalendarId: 'cal_1', name: 'Mine' }],
    });
    await t.mutation(api.calendarData.markSyncState, { ...scope, status: 'ready' });
    await t.run(async (ctx) => {
      const ts = Date.now();
      await ctx.db.insert('connectedAccounts', {
        userId: USER,
        accountId: scope.accountId,
        email: 'me@example.com',
        provider: 'google',
        status: 'connected',
        scopes: [],
        grantId: scope.grantId,
        createdAt: ts,
        updatedAt: ts,
      });
    });
    const asOwner = t.withIdentity({ subject: USER });
    const live = await asOwner.query(api.calendarData.liveCalendars, {});
    expect(live.calendars.map((c) => c.name)).toEqual(['Mine']);
    expect(live.syncStates[0]).toMatchObject({
      status: 'ready',
      email: 'me@example.com',
      provider: 'google',
    });
    await expect(t.query(api.calendarData.liveCalendars, {})).rejects.toThrow(/Not authenticated/);
  });

  test('window reads hide events of accounts that are not connected', async () => {
    const t = await harnessWithAccounts({ account_2: 'error' });
    const window = { internalSecret: SECRET, userId: USER, startAt: BASE - HOUR, endAt: BASE + 3 * HOUR };
    for (const [accountId, providerEventId] of [
      ['account_1', 'live_event'],
      ['account_2', 'dead_event'],
      ['account_gone', 'orphan_event'],
    ])
      await t.mutation(api.calendarData.upsertEventBatch, {
        ...scope,
        accountId,
        grantId: `grant_${accountId}`,
        events: [eventInput({ providerEventId })],
      });
    const ids = (rows: any[]) => rows.map((row) => row.providerEventId);
    expect(ids(await t.query(api.calendarData.listEvents, window))).toEqual(['live_event']);
    expect(ids((await t.query(api.calendarData.listEventsPage, window)).events)).toEqual(['live_event']);
    expect(ids(await t.query(api.calendarData.searchEvents, window))).toEqual(['live_event']);
    expect((await t.query(api.calendarData.countEvents, window)).count).toBe(1);
    const asOwner = t.withIdentity({ subject: USER });
    expect(
      ids(await asOwner.query(api.calendarData.liveEvents, { startAt: window.startAt, endAt: window.endAt })),
    ).toEqual(['live_event']);
    // With no connected account, no event shows.
    await t.run(async (ctx) => {
      for (const account of await ctx.db.query('connectedAccounts').collect())
        await ctx.db.patch(account._id, { status: 'error' });
    });
    expect(await t.query(api.calendarData.listEvents, window)).toEqual([]);
    expect(await t.query(api.calendarData.listEventsPage, window)).toEqual({ events: [], truncated: false });
  });

  test('liveEvents serves the identity user window', async () => {
    const t = await harnessWithAccounts();
    await t.mutation(api.calendarData.upsertEventBatch, { ...scope, events: [eventInput()] });
    const asOwner = t.withIdentity({ subject: USER });
    const rows = await asOwner.query(api.calendarData.liveEvents, {
      startAt: BASE - HOUR,
      endAt: BASE + 2 * HOUR,
    });
    expect(rows.map((r) => r.providerEventId)).toEqual(['event_1']);
    const stranger = t.withIdentity({ subject: 'stranger' });
    expect(
      await stranger.query(api.calendarData.liveEvents, { startAt: BASE - HOUR, endAt: BASE + 2 * HOUR }),
    ).toEqual([]);
  });
});
