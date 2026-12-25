// Copy and small pure helpers for the calendar refresh control. A healthy
// calendar shows no sentence. A problem shows one, which is also the retry control.

export interface CalendarSyncStateView {
  accountId: string;
  status?: string;
  lastSyncedAt?: number | null;
  updatedAt?: number;
  error?: string;
}

export type CalendarSyncError = { kind: 'failed' } | { kind: 'limited'; retryAt: number };

const MINUTE_MS = 60_000;
const HOUR_MS = 60 * MINUTE_MS;
const DAY_MS = 24 * HOUR_MS;

function plural(count: number, unit: string): string {
  return `${count} ${unit}${count === 1 ? '' : 's'}`;
}

// The sentence after a 429. It counts down in whole minutes, then seconds.
export function retryLine(retryAt: number, nowMs: number): string {
  const wait = Math.max(0, retryAt - nowMs);
  if (wait >= MINUTE_MS) {
    return `Too many tries. Try again in ${plural(Math.ceil(wait / MINUTE_MS), 'minute')}.`;
  }
  return `Too many tries. Try again in ${plural(Math.max(1, Math.ceil(wait / 1000)), 'second')}.`;
}

export const SYNC_FAILED_LINE = 'Your calendars did not update. Try again.';

/**
 * The one sentence for a problem, or null when the calendars are healthy. A
 * calendar with no update for a day has stopped: the event list can be wrong.
 */
export function calendarProblemLine(input: {
  lastSyncedAt: number | null | undefined;
  nowMs: number;
  error: CalendarSyncError | null;
}): string | null {
  if (input.error?.kind === 'limited' && input.error.retryAt > input.nowMs) {
    return retryLine(input.error.retryAt, input.nowMs);
  }
  if (input.error?.kind === 'failed') return SYNC_FAILED_LINE;
  if (!input.lastSyncedAt || input.nowMs - input.lastSyncedAt < DAY_MS) return null;
  return `No update for ${plural(Math.floor((input.nowMs - input.lastSyncedAt) / DAY_MS), 'day')}. Try again.`;
}

// The time every account was fresh: the oldest completed sync. One account
// without a completed sync makes the answer null. Unauthorized accounts do
// not count. This mirrors the server rule in lib/calendar/resync.ts.
export function oldestSyncedAt(states: readonly CalendarSyncStateView[]): number | null {
  let oldest: number | null = null;
  for (const state of states) {
    if (state.status === 'unauthorized') continue;
    const value = Number(state.lastSyncedAt);
    if (!Number.isFinite(value) || value <= 0) return null;
    if (oldest === null || value < oldest) oldest = value;
  }
  return oldest;
}

// Sync state per account, for the pending-event rule.
export function syncedAtByAccount(states: readonly CalendarSyncStateView[]): Map<string, number> {
  const map = new Map<string, number>();
  for (const state of states) {
    const value = Number(state.lastSyncedAt);
    if (Number.isFinite(value) && value > 0) map.set(state.accountId, value);
  }
  return map;
}

export function anyAccountSyncing(states: readonly CalendarSyncStateView[]): boolean {
  return states.some((state) => state.status === 'syncing');
}

// A mirror row written by the app carries the same fields as a synced row.
// The row is pending until its account completes a sync after the write.
export function isPendingEventRow(
  row: { accountId: string; createdAt?: number },
  syncedAt: Map<string, number>,
): boolean {
  const lastSyncedAt = syncedAt.get(row.accountId);
  if (typeof lastSyncedAt !== 'number') return false;
  return Number(row.createdAt) > lastSyncedAt;
}

// Calendar access is missing (sync status `unauthorized`). Google lets the
// user clear the calendar box on the consent screen, and an old Nylas account
// can lack the scope. The copy names no cause that the app cannot know.
export const CALENDAR_ACCESS_TITLE = 'No calendar access';
export const CALENDAR_ACCESS_BODY =
  'Albatross cannot read the calendars of these accounts. This occurs if calendar access was off when you connected the account. Reconnect the account and select calendar access. You can continue to use mail.';
export const CALENDAR_ACCESS_BANNER = 'No calendar access:';

/**
 * The reconnect link for one account. It names the account, so the connect
 * route reconnects that account through its own transport: a direct Google
 * account stays direct, and a Nylas account stays on Nylas.
 */
export function calendarReconnectHref(state: { provider?: string; accountId: string }, redirectTo = '/') {
  const params = new URLSearchParams({
    provider: state.provider || 'google',
    account: state.accountId,
    redirectTo,
  });
  return `/api/nylas/connect?${params.toString()}`;
}
