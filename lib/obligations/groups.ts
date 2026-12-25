// Needs you (docs/needs-you.md, phase 1 W1): the page groups. Pure: the
// server gives the items, this file sorts them into the groups of
// NEEDS_YOU_GROUP_ORDER for one moment in the user's time zone.

import { horizonClock } from '@/lib/albatross/horizon';
import {
  CHANGE_NOW_WINDOW_MS,
  CLOSED_STATES,
  NEEDS_YOU_GROUP_LABELS,
  NEEDS_YOU_GROUP_ORDER,
  type NeedsYouGroupId,
  type ObligationView,
} from './contract';

/** The Albatross items that the Notifications model already projects. */
export interface NeedsYouExtraLike {
  id: string;
  kind: 'question' | 'approval' | 'checkin' | 'update';
  attention: boolean;
  createdAt?: number;
}

export type NeedsYouEntry<T extends NeedsYouExtraLike = NeedsYouExtraLike> =
  | { type: 'obligation'; id: string; obligation: ObligationView }
  | { type: 'albatross'; id: string; item: T };

export interface NeedsYouGroup<T extends NeedsYouExtraLike = NeedsYouExtraLike> {
  id: NeedsYouGroupId;
  label: string;
  entries: NeedsYouEntry<T>[];
  /** The start of tomorrow where the user is. */
  tomorrowAt?: number;
}

const HOUR_MS = 60 * 60 * 1000;
const MORNING_HOUR = 9;

export function isClosedObligation(obligation: Pick<ObligationView, 'state'>): boolean {
  return CLOSED_STATES.includes(obligation.state);
}

function openCodeExpiry(obligation: ObligationView): number | undefined {
  if (obligation.kind !== 'code' || isClosedObligation(obligation)) return undefined;
  return obligation.code?.expiresAt;
}

/**
 * The snapshot query does not run again when time passes. An open code past
 * its expiry reads as expired here, so it leaves Now and loses Copy code
 * before the server sweep closes the row.
 */
export function settleExpiredCodes(items: readonly ObligationView[], now: number): ObligationView[] {
  return items.map((obligation) => {
    const expiresAt = openCodeExpiry(obligation);
    if (expiresAt === undefined || expiresAt > now) return obligation;
    return { ...obligation, state: 'expired', closeReason: 'expired', closedAt: expiresAt };
  });
}

/**
 * What the user just did shows at once; the server row replaces it when it
 * catches up (a newer `updatedAt`).
 */
export function withObligationOverrides(
  items: readonly ObligationView[],
  overrides: ReadonlyMap<string, ObligationView>,
): ObligationView[] {
  return items.map((item) => {
    const override = overrides.get(item.id);
    return override && override.updatedAt > item.updatedAt ? override : item;
  });
}

/**
 * The items of one Work thread, in time order (phase 3 W4): the oldest first,
 * ties by id. An item snoozed until later stays out, as on the page.
 */
export function threadObligations(items: readonly ObligationView[], now: number): ObligationView[] {
  return items
    .filter((item) => !(item.state === 'snoozed' && (item.snoozedUntil ?? 0) > now))
    .sort((a, b) => a.createdAt - b.createdAt || a.id.localeCompare(b.id));
}

/** The soonest expiry of an open code after `now`, so the page can wake at that time. */
export function nextCodeExpiry(items: readonly ObligationView[], now: number): number | undefined {
  let next: number | undefined;
  for (const obligation of items) {
    const expiresAt = openCodeExpiry(obligation);
    if (expiresAt !== undefined && expiresAt > now && (next === undefined || expiresAt < next))
      next = expiresAt;
  }
  return next;
}

interface DayBounds {
  startOfToday: number;
  startOfTomorrow: number;
  startOfWeekAfter: number;
}

function dayBounds(now: number, timezone: string): DayBounds {
  const clock = horizonClock(timezone);
  const today = clock.today(now);
  return {
    startOfToday: clock.midnight(today.year, today.month, today.day),
    startOfTomorrow: clock.midnight(today.year, today.month, today.day + 1),
    startOfWeekAfter: clock.midnight(today.year, today.month, today.day + 7),
  };
}

/**
 * The group of one obligation, or null when the page hides it: closed before
 * today, or snoozed until a later time.
 */
export function obligationGroup(
  obligation: ObligationView,
  now: number,
  timezone: string,
): NeedsYouGroupId | null {
  return groupWithBounds(obligation, now, dayBounds(now, timezone));
}

function groupWithBounds(obligation: ObligationView, now: number, bounds: DayBounds): NeedsYouGroupId | null {
  if (isClosedObligation(obligation)) {
    return (obligation.closedAt ?? obligation.updatedAt) >= bounds.startOfToday ? 'closed_today' : null;
  }
  if (obligation.state === 'snoozed' && (obligation.snoozedUntil ?? 0) > now) return null;
  if (obligation.kind === 'waiting') return 'waiting';
  if (obligation.kind === 'code') return 'now';
  if (obligation.kind === 'change') return changeGroup(obligation, now, bounds);
  if (obligation.pushLevel === 'time_sensitive') return 'now';
  return dueGroup(obligation, now, bounds);
}

/**
 * Phase 1.1: a change sits in Now only while it is time-sensitive and new
 * (inside CHANGE_NOW_WINDOW_MS). An older time-sensitive change goes to
 * Today. Any other change goes by its due day and never into Now, even when
 * its due time has passed.
 */
function changeGroup(obligation: ObligationView, now: number, bounds: DayBounds): NeedsYouGroupId {
  if (obligation.pushLevel === 'time_sensitive') {
    return now - obligation.createdAt < CHANGE_NOW_WINDOW_MS ? 'now' : 'today';
  }
  const group = dueGroup(obligation, now, bounds);
  return group === 'now' ? 'today' : group;
}

/** The group by the due time, or by Jev's due word without one. An overdue item is Now. */
function dueGroup(obligation: ObligationView, now: number, bounds: DayBounds): NeedsYouGroupId {
  if (obligation.dueAt !== undefined) {
    if (obligation.dueAt < now) return 'now';
    if (obligation.dueAt < bounds.startOfTomorrow) return 'today';
    if (obligation.dueAt < bounds.startOfWeekAfter) return 'this_week';
    return 'after_this_week';
  }
  if (obligation.due === 'today') return 'today';
  if (obligation.due === 'soon') return 'this_week';
  if (obligation.due === 'later') return 'after_this_week';
  return 'no_date';
}

function extraGroup(item: NeedsYouExtraLike): NeedsYouGroupId | null {
  if (!item.attention) return null;
  if (item.kind === 'question' || item.kind === 'approval') return 'now';
  if (item.kind === 'checkin') return 'today';
  return null;
}

/** A code's expiry is its due time: the soonest to expire comes first. */
function dueOf<T extends NeedsYouExtraLike>(entry: NeedsYouEntry<T>): number | undefined {
  if (entry.type !== 'obligation') return undefined;
  const { obligation } = entry;
  if (obligation.kind === 'code' && !isClosedObligation(obligation)) return obligation.code?.expiresAt;
  return obligation.dueAt;
}

function recencyOf<T extends NeedsYouExtraLike>(entry: NeedsYouEntry<T>): number {
  if (entry.type === 'albatross') return entry.item.createdAt ?? 0;
  const { obligation } = entry;
  if (isClosedObligation(obligation)) return obligation.closedAt ?? obligation.updatedAt;
  return obligation.createdAt;
}

/**
 * Among entries with no date: what a person asks of the user comes before a
 * notice from a service. Without a date, the newest notice otherwise pushes a
 * question from a person down the list.
 */
function askRank<T extends NeedsYouExtraLike>(entry: NeedsYouEntry<T>): number {
  if (entry.type === 'albatross') return 0;
  const { kind } = entry.obligation;
  if (kind === 'reply' || kind === 'code') return 0;
  if (kind === 'change') return 2;
  return 1;
}

/** Dated entries first, by date; then questions before notices; then the newest first. */
export function compareEntries<T extends NeedsYouExtraLike>(
  a: NeedsYouEntry<T>,
  b: NeedsYouEntry<T>,
): number {
  const dueA = dueOf(a);
  const dueB = dueOf(b);
  if (dueA !== undefined && dueB !== undefined && dueA !== dueB) return dueA - dueB;
  if (dueA !== undefined && dueB === undefined) return -1;
  if (dueA === undefined && dueB !== undefined) return 1;
  const rank = askRank(a) - askRank(b);
  if (rank) return rank;
  const recency = recencyOf(b) - recencyOf(a);
  return recency || a.id.localeCompare(b.id);
}

/**
 * The groups of the page, in display order, without the empty ones. `extras`
 * are the Albatross questions, approvals, and check-ins: questions and
 * approvals sit in Now, check-ins in Today.
 */
export function groupNeedsYou<T extends NeedsYouExtraLike>(
  items: readonly ObligationView[],
  extras: readonly T[],
  now: number,
  timezone: string,
): NeedsYouGroup<T>[] {
  const bounds = dayBounds(now, timezone);
  const buckets = new Map<NeedsYouGroupId, NeedsYouEntry<T>[]>();
  const put = (group: NeedsYouGroupId | null, entry: NeedsYouEntry<T>) => {
    if (!group) return;
    const bucket = buckets.get(group);
    if (bucket) bucket.push(entry);
    else buckets.set(group, [entry]);
  };
  for (const obligation of items) {
    put(groupWithBounds(obligation, now, bounds), { type: 'obligation', id: obligation.id, obligation });
  }
  for (const item of extras) put(extraGroup(item), { type: 'albatross', id: item.id, item });
  return NEEDS_YOU_GROUP_ORDER.flatMap((id) => {
    const entries = buckets.get(id);
    if (!entries?.length) return [];
    return [
      {
        id,
        label: NEEDS_YOU_GROUP_LABELS[id],
        entries: entries.sort(compareEntries),
        tomorrowAt: bounds.startOfTomorrow,
      },
    ];
  });
}

export interface NeedsYouSummary {
  now: number;
  open: number;
  closedToday: number;
}

/** "3 now · 9 open · 3 closed today": `open` counts every group but Closed today. */
export function needsYouSummary(groups: readonly NeedsYouGroup<NeedsYouExtraLike>[]): NeedsYouSummary {
  let now = 0;
  let open = 0;
  let closedToday = 0;
  for (const group of groups) {
    if (group.id === 'closed_today') closedToday += group.entries.length;
    else {
      open += group.entries.length;
      if (group.id === 'now') now += group.entries.length;
    }
  }
  return { now, open, closedToday };
}

export type LaterOptionId = 'later_today' | 'tomorrow_morning' | 'next_week';

export interface LaterOption {
  id: LaterOptionId;
  label: string;
  until: number;
}

/**
 * The Later menu: in three hours (only while that is still today), tomorrow
 * at 9, and next Monday at 9, in the user's time zone.
 */
export function laterOptions(now: number, timezone: string): LaterOption[] {
  const clock = horizonClock(timezone);
  const today = clock.today(now);
  const startOfTomorrow = clock.midnight(today.year, today.month, today.day + 1);
  const daysToMonday = (1 - today.weekday + 7) % 7 || 7;
  const nextMonday = clock.midnight(today.year, today.month, today.day + daysToMonday);
  const options: LaterOption[] = [];
  const laterToday = now + 3 * HOUR_MS;
  if (laterToday < startOfTomorrow)
    options.push({ id: 'later_today', label: 'Later today', until: laterToday });
  options.push({
    id: 'tomorrow_morning',
    label: 'Tomorrow morning',
    until: startOfTomorrow + MORNING_HOUR * HOUR_MS,
  });
  options.push({ id: 'next_week', label: 'Next week', until: nextMonday + MORNING_HOUR * HOUR_MS });
  return options;
}
