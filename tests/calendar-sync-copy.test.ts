import { describe, expect, test } from 'bun:test';
import {
  anyAccountSyncing,
  calendarProblemLine,
  isPendingEventRow,
  oldestSyncedAt,
  retryLine,
  SYNC_FAILED_LINE,
  syncedAtByAccount,
} from '../lib/calendar/sync-copy';

const NOW = 1_800_000_000_000;
const MIN = 60_000;

describe('retryLine', () => {
  test('counts minutes, then seconds', () => {
    expect(retryLine(NOW + 3 * MIN, NOW)).toBe('Too many tries. Try again in 3 minutes.');
    expect(retryLine(NOW + MIN, NOW)).toBe('Too many tries. Try again in 1 minute.');
    expect(retryLine(NOW + 30_000, NOW)).toBe('Too many tries. Try again in 30 seconds.');
    expect(retryLine(NOW, NOW)).toBe('Too many tries. Try again in 1 second.');
  });
});

describe('calendarProblemLine', () => {
  const healthy = { lastSyncedAt: NOW - 4 * MIN, nowMs: NOW, error: null };

  test('a healthy or a new calendar has no sentence', () => {
    expect(calendarProblemLine(healthy)).toBeNull();
    expect(calendarProblemLine({ ...healthy, lastSyncedAt: null })).toBeNull();
    expect(calendarProblemLine({ ...healthy, lastSyncedAt: NOW - 23 * 60 * MIN })).toBeNull();
  });

  test('a failure and a limit say what to do', () => {
    expect(calendarProblemLine({ ...healthy, error: { kind: 'failed' } })).toBe(SYNC_FAILED_LINE);
    expect(calendarProblemLine({ ...healthy, error: { kind: 'limited', retryAt: NOW + 2 * MIN } })).toBe(
      'Too many tries. Try again in 2 minutes.',
    );
  });

  test('an expired limit is not a problem any more', () => {
    expect(calendarProblemLine({ ...healthy, error: { kind: 'limited', retryAt: NOW - 1 } })).toBeNull();
  });

  test('a calendar with no update for a day says for how long', () => {
    expect(calendarProblemLine({ ...healthy, lastSyncedAt: NOW - 26 * 60 * MIN })).toBe(
      'No update for 1 day. Try again.',
    );
    expect(calendarProblemLine({ ...healthy, lastSyncedAt: NOW - 3 * 24 * 60 * MIN })).toBe(
      'No update for 3 days. Try again.',
    );
  });
});

describe('sync state helpers', () => {
  const states = [
    { accountId: 'a', status: 'ready', lastSyncedAt: NOW - 3 * MIN },
    { accountId: 'b', status: 'ready', lastSyncedAt: NOW - 8 * MIN },
    { accountId: 'c', status: 'unauthorized', lastSyncedAt: undefined },
  ];

  test('oldestSyncedAt skips unauthorized accounts and returns the oldest', () => {
    expect(oldestSyncedAt(states)).toBe(NOW - 8 * MIN);
    expect(oldestSyncedAt([])).toBeNull();
    expect(oldestSyncedAt([{ accountId: 'a', status: 'idle' }])).toBeNull();
    expect(oldestSyncedAt([states[0], { accountId: 'd', status: 'syncing' }])).toBeNull();
  });

  test('syncedAtByAccount maps only completed syncs', () => {
    const map = syncedAtByAccount(states);
    expect(map.get('a')).toBe(NOW - 3 * MIN);
    expect(map.get('b')).toBe(NOW - 8 * MIN);
    expect(map.has('c')).toBe(false);
  });

  test('anyAccountSyncing', () => {
    expect(anyAccountSyncing(states)).toBe(false);
    expect(anyAccountSyncing([...states, { accountId: 'd', status: 'syncing' }])).toBe(true);
  });

  test('a mirror row is pending until its account syncs again', () => {
    const map = syncedAtByAccount(states);
    expect(isPendingEventRow({ accountId: 'a', createdAt: NOW - MIN }, map)).toBe(true);
    expect(isPendingEventRow({ accountId: 'a', createdAt: NOW - 5 * MIN }, map)).toBe(false);
    // No completed sync for the account: not pending, the first sync is not
    // a pending state.
    expect(isPendingEventRow({ accountId: 'c', createdAt: NOW }, map)).toBe(false);
    expect(isPendingEventRow({ accountId: 'a' }, map)).toBe(false);
  });
});
