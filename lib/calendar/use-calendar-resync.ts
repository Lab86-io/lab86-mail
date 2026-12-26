'use client';

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  anyAccountSyncing,
  type CalendarSyncError,
  type CalendarSyncStateView,
  oldestSyncedAt,
} from './sync-copy';

// The client side of `POST /api/calendar/resync`. One hook owns three
// things: the view-open kick (mount and window focus), the manual and pull
// kicks, and the state the calendar sync status reads.

export type CalendarResyncClientReason = 'view_open' | 'pull' | 'manual_http';

export type CalendarResyncResult =
  | { ok: true; started: boolean; lastSyncedAt: number | null }
  | { ok: false; status: 429; retryAfterSeconds: number }
  | { ok: false; status: number; message: string };

// A second view-open kick inside this window is skipped on the client. The
// server has its own two-minute rule; this one only stops a burst of focus
// events from posting in a row.
export const VIEW_OPEN_CLIENT_DEBOUNCE_MS = 30_000;

// The line must not hold at 70% for ever. After this the sentence shows the
// failure copy.
export const SYNC_SETTLE_CAP_MS = 20_000;

/** The part of fetch the resync calls use, so a test can pass a plain function. */
type FetchLike = (input: RequestInfo | URL, init?: RequestInit) => Promise<Response>;

export async function postCalendarResync(
  fetchImpl: FetchLike,
  body: { reason: CalendarResyncClientReason; accountId?: string },
): Promise<CalendarResyncResult> {
  let response: Response;
  try {
    response = await fetchImpl('/api/calendar/resync', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(body),
    });
  } catch (error: any) {
    return { ok: false, status: 0, message: error?.message || 'Network error' };
  }
  let data: any = null;
  try {
    data = await response.json();
  } catch {
    data = null;
  }
  if (response.status === 429) {
    const seconds = Number(data?.retryAfterSeconds);
    return {
      ok: false,
      status: 429,
      retryAfterSeconds: Number.isFinite(seconds) && seconds > 0 ? seconds : 60,
    };
  }
  if (!response.ok || data?.ok === false) {
    return {
      ok: false,
      status: response.status,
      message: data?.error || `Resync failed (${response.status})`,
    };
  }
  return {
    ok: true,
    started: Boolean(data?.started),
    lastSyncedAt: typeof data?.lastSyncedAt === 'number' ? data.lastSyncedAt : null,
  };
}

// The point a kick started from. The kick has settled when the oldest
// completed sync moves past this point, or when an account reports a new
// error. Both rules compare server times with server times, so a client
// clock that is off does not matter.
export interface SyncBaseline {
  syncedAt: number | null;
  errorMarks: Record<string, number>;
}

export function takeSyncBaseline(
  states: readonly CalendarSyncStateView[],
  responseSyncedAt: number | null,
): SyncBaseline {
  const errorMarks: Record<string, number> = {};
  for (const state of states) {
    if (state.status === 'error') errorMarks[state.accountId] = Number(state.updatedAt) || 0;
  }
  const live = oldestSyncedAt(states);
  const syncedAt =
    responseSyncedAt === null || live === null
      ? (responseSyncedAt ?? live)
      : Math.max(responseSyncedAt, live);
  return { syncedAt, errorMarks };
}

/** True when an account reported an error after the request started. */
export function syncFailed(states: readonly CalendarSyncStateView[], baseline: SyncBaseline): boolean {
  return states.some(
    (state) =>
      state.status === 'error' && (Number(state.updatedAt) || 0) !== baseline.errorMarks[state.accountId],
  );
}

export function syncSettled(states: readonly CalendarSyncStateView[], baseline: SyncBaseline): boolean {
  if (syncFailed(states, baseline)) return true;
  const oldest = oldestSyncedAt(states);
  if (oldest === null) return false;
  return baseline.syncedAt === null || oldest > baseline.syncedAt;
}

export interface CalendarResyncHost {
  fetch: FetchLike;
  now: () => number;
  setTimeout: (callback: () => void, delayMs: number) => unknown;
  clearTimeout: (handle: unknown) => void;
  // Subscribe to "the view came back". Returns the unsubscribe function.
  onViewOpen: (callback: () => void) => () => void;
}

function browserHost(): CalendarResyncHost {
  return {
    fetch: (input, init) => globalThis.fetch(input, init),
    now: () => Date.now(),
    setTimeout: (callback, delayMs) => globalThis.setTimeout(callback, delayMs),
    clearTimeout: (handle) => globalThis.clearTimeout(handle as any),
    onViewOpen: (callback) => {
      if (typeof window === 'undefined') return () => {};
      const onFocus = () => callback();
      const onVisibility = () => {
        if (document.visibilityState === 'visible') callback();
      };
      window.addEventListener('focus', onFocus);
      document.addEventListener('visibilitychange', onVisibility);
      return () => {
        window.removeEventListener('focus', onFocus);
        document.removeEventListener('visibilitychange', onVisibility);
      };
    },
  };
}

export interface UseCalendarResyncInput {
  syncStates: readonly CalendarSyncStateView[];
  nowMs: number;
  // False while the live data is not ready. The view-open kick waits.
  enabled?: boolean;
  host?: CalendarResyncHost;
}

export interface UseCalendarResync {
  // The header sentence.
  // True while a kicked or server-started sync runs. Drives the sync status.
  active: boolean;
  // True while a request is in flight.
  busy: boolean;
  error: CalendarSyncError | null;
  lastSyncedAt: number | null;
  resync: (reason: 'pull' | 'manual_http') => Promise<void>;
}

const FAILED: CalendarSyncError = { kind: 'failed' };

interface Kick {
  baseline: SyncBaseline;
  reason: CalendarResyncClientReason;
}

export function useCalendarResync({
  syncStates,
  nowMs,
  enabled = true,
  host,
}: UseCalendarResyncInput): UseCalendarResync {
  const hostRef = useRef<CalendarResyncHost | null>(host ?? null);
  if (!hostRef.current) hostRef.current = host ?? browserHost();
  const h = hostRef.current;

  const [kick, setKick] = useState<Kick | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<CalendarSyncError | null>(null);
  const [responseSyncedAt, setResponseSyncedAt] = useState<number | null>(null);
  // The point that the failure sentence started from: a kick that hit the hold
  // cap or ended in an error, or a request that failed. A sync can still end
  // well later; the sentence then goes away (CAL-9).
  const [timedOut, setTimedOut] = useState<SyncBaseline | null>(null);

  const statesRef = useRef(syncStates);
  statesRef.current = syncStates;
  const kickRef = useRef<Kick | null>(null);
  kickRef.current = kick;
  const busyRef = useRef(false);
  const lastViewOpenAt = useRef<number | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  const post = useCallback(
    async (reason: CalendarResyncClientReason) => {
      if (busyRef.current) return;
      busyRef.current = true;
      setBusy(true);
      // A view-open request can start nothing. The last failure and its baseline
      // then stay together, so a later sync can still clear the sentence.
      if (reason !== 'view_open') {
        setError(null);
        setTimedOut(null);
      }
      const result = await postCalendarResync(h.fetch, { reason });
      busyRef.current = false;
      if (!mounted.current) return;
      setBusy(false);
      if (result.ok) {
        setResponseSyncedAt(result.lastSyncedAt);
        if (result.started) {
          setError(null);
          setTimedOut(null);
          setKick({ baseline: takeSyncBaseline(statesRef.current, result.lastSyncedAt), reason });
        }
        return;
      }
      if ('retryAfterSeconds' in result) {
        setError({ kind: 'limited', retryAt: h.now() + result.retryAfterSeconds * 1000 });
        return;
      }
      // A failed view-open kick stays quiet. The user did not ask for it.
      if (reason === 'view_open') return;
      // The next sync that ends well clears this sentence too, also when another page started it.
      setTimedOut(takeSyncBaseline(statesRef.current, null));
      setError({ kind: 'failed' });
    },
    [h],
  );

  const viewOpen = useCallback(() => {
    const now = h.now();
    if (lastViewOpenAt.current !== null && now - lastViewOpenAt.current < VIEW_OPEN_CLIENT_DEBOUNCE_MS)
      return;
    if (kickRef.current || anyAccountSyncing(statesRef.current)) return;
    lastViewOpenAt.current = now;
    void post('view_open');
  }, [h, post]);

  // Mount and window focus.
  useEffect(() => {
    if (!enabled) return;
    viewOpen();
    return h.onViewOpen(viewOpen);
  }, [enabled, h, viewOpen]);

  // Settle the kick from the live query.
  const settled = kick !== null && syncSettled(syncStates, kick.baseline);
  useEffect(() => {
    if (!settled || !kick) return;
    // A started request that ends in an account error is a failure, not a success.
    if (syncFailed(statesRef.current, kick.baseline)) {
      setTimedOut(kick.baseline);
      setError({ kind: 'failed' });
    }
    setKick(null);
  }, [settled, kick]);

  // Cap the hold.
  useEffect(() => {
    if (!kick) return;
    const handle = h.setTimeout(() => {
      if (kickRef.current !== kick) return;
      setKick(null);
      setTimedOut(kick.baseline);
      setError({ kind: 'failed' });
    }, SYNC_SETTLE_CAP_MS);
    return () => h.clearTimeout(handle);
  }, [kick, h]);

  // A sync time past the start of the timed-out request clears its failure.
  const liveOldest = oldestSyncedAt(syncStates);
  const lateSuccess =
    timedOut !== null &&
    liveOldest !== null &&
    (timedOut.syncedAt === null || liveOldest > timedOut.syncedAt) &&
    !syncStates.some((state) => state.status === 'error');
  useEffect(() => {
    if (!lateSuccess) return;
    setTimedOut(null);
    setError((current) => (current?.kind === 'failed' ? null : current));
  }, [lateSuccess]);

  // A rate-limit sentence expires on its own.
  useEffect(() => {
    if (error?.kind === 'limited' && error.retryAt <= nowMs) setError(null);
  }, [error, nowMs]);

  const liveSyncedAt = oldestSyncedAt(syncStates);
  const lastSyncedAt = liveSyncedAt ?? responseSyncedAt;
  const active = kick !== null || anyAccountSyncing(syncStates);
  // A later completed sync clears a stale failure sentence.
  const failedStale = error?.kind === 'failed' && active;
  // An account whose last update failed is a problem, also when this page asked for nothing.
  const accountFailed = !active && syncStates.some((state) => state.status === 'error');
  const shownError = failedStale ? null : (error ?? (accountFailed ? FAILED : null));

  const resync = useCallback((reason: 'pull' | 'manual_http') => post(reason), [post]);

  return { active, busy, error: shownError, lastSyncedAt, resync };
}
