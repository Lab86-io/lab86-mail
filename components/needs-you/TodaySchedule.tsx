'use client';

import { useConvexAuth, useQuery } from 'convex/react';
import { makeFunctionReference } from 'convex/server';
import { type ReactNode, useMemo } from 'react';
import { ItemActions } from '@/components/item-actions/ItemActions';
import { useLastSeen } from '@/hooks/use-last-seen';
import type { ItemSubject } from '@/lib/item-actions/contract';
import { eventPhase } from '@/lib/item-actions/rules';
import type { ItemActionDeps } from '@/lib/item-actions/run';
import { startOfLocalDay } from '@/lib/obligations/rules';
import {
  allDayEvents,
  clockLabel,
  type ScheduleState,
  scheduleLines,
  type TodayScheduleEvent,
} from '@/lib/obligations/today-page';
import { eventsForDisk } from '@/lib/shell/last-seen-rules';
import { cn } from '@/lib/utils';

/** What the day read adds to an event so that its line can act. An older row has none of it. */
export interface ScheduleEvent extends TodayScheduleEvent {
  accountId?: string;
  calendarId?: string;
  joinUrl?: string;
}

const dayEventsQuery = makeFunctionReference<'query', { startAt: number; endAt: number }, ScheduleEvent[]>(
  'calendarData:myDayEvents',
);

// The disk keeps one day: each day has its own key, and the store drops old ones.
const dayEventsForDisk = (events: TodayScheduleEvent[]) => eventsForDisk(events);

const AFTER_ANY_DAY_MS = 26 * 60 * 60_000;

/** The local day from its start to the next midnight: a day can have 23 or 25 hours. */
export function localDayWindow(startAt: number, timezone: string) {
  return { startAt, endAt: startOfLocalDay(startAt + AFTER_ANY_DAY_MS, timezone) };
}

/** The events of the local day. Undefined while they load, or before sign-in. */
export function useDayEvents(now: number, timezone: string | undefined) {
  const { isAuthenticated } = useConvexAuth();
  const startAt = timezone ? startOfLocalDay(now, timezone) : undefined;
  // The start changes once a day, so the subscription stays open all day.
  const args = useMemo(
    () => (startAt === undefined || !timezone ? null : localDayWindow(startAt, timezone)),
    [startAt, timezone],
  );
  return useLastSeen(
    startAt === undefined ? null : `day-events:${startAt}`,
    useQuery(dayEventsQuery, isAuthenticated && args ? args : 'skip'),
    dayEventsForDisk,
  );
}

const clock = (at: number, timezone: string) => clockLabel(at, timezone).replace(' ', '\u00a0');

const TITLE_TONE: Record<ScheduleState, string> = {
  past: 'text-[var(--color-text-muted)]',
  now: 'font-medium text-[var(--color-text)]',
  next: 'font-medium text-[var(--color-text)]',
  later: 'font-medium text-[var(--color-text)]',
};

/** One line of the day as an item: Join when the call is near, Prepare before that. */
export function scheduleSubject(event: ScheduleEvent, now: number): ItemSubject {
  const { accountId, calendarId } = event;
  const prefix = accountId ? `${accountId}:` : '';
  const known = Boolean(prefix && calendarId && event.id.startsWith(prefix));
  return {
    kind: 'schedule_line',
    id: event.id,
    title: event.title,
    place: 'Calendar',
    startAt: event.startAt,
    ...(known ? { accountId, calendarId, eventId: event.id.slice(prefix.length) } : {}),
    ...(event.joinUrl ? { joinUrl: event.joinUrl } : {}),
    // An all-day event has no start to join.
    facts: { phase: event.allDay ? 'later' : eventPhase(event.startAt, event.endAt, now) },
  };
}

/**
 * The actions of one line. What runs now and what is next show their best
 * action. The other lines keep a quiet menu at the right edge: it shows under
 * the pointer and the keyboard, and always on a touch screen.
 */
function LineActions({
  event,
  now,
  timezone,
  lead,
  deps,
}: {
  event: ScheduleEvent;
  now: number;
  timezone: string;
  lead: boolean;
  deps?: ItemActionDeps;
}) {
  const minute = Math.floor(now / 60_000) * 60_000;
  const item = useMemo(() => scheduleSubject(event, minute), [event, minute]);
  return (
    <ItemActions
      item={item}
      now={now}
      timezone={timezone}
      deps={deps}
      menuOnly={!lead}
      className={cn('empty:hidden', lead ? 'mt-1.5' : 'block')}
      barClassName={
        lead
          ? undefined
          : 'absolute right-0 top-0 opacity-0 transition-opacity focus-within:opacity-100 group-hover/line:opacity-100 has-[[data-state=open]]:opacity-100 pointer-coarse:opacity-100'
      }
    />
  );
}

/** The day as a short list: what passed, what runs, what is next, and the open room between. */
export function TodaySchedule({
  events,
  now,
  timezone,
  onOpen,
  deps,
}: {
  events: readonly ScheduleEvent[] | undefined;
  now: number;
  timezone: string;
  onOpen: () => void;
  /** The app behind the actions. The tests give their own. */
  deps?: ItemActionDeps;
}) {
  const actions = (event: ScheduleEvent, lead: boolean): ReactNode => (
    <LineActions event={event} now={now} timezone={timezone} lead={lead} deps={deps} />
  );
  const lines = useMemo(() => scheduleLines(events ?? [], now), [events, now]);
  const allDay = useMemo(() => allDayEvents(events ?? []), [events]);
  return (
    <section data-today-schedule aria-label="Schedule" className="min-w-0">
      <div className="flex items-baseline justify-between gap-3 pb-2">
        <h2 className="font-display text-[17px] font-medium tracking-tight text-[var(--color-text)]">
          Schedule
        </h2>
        <button
          type="button"
          onClick={onOpen}
          className="rounded-ui text-[13px] font-medium text-[var(--color-accent)] underline-offset-2 hover:underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[var(--color-ring)]"
        >
          Open calendar
        </button>
      </div>
      <div className="border-t border-[var(--color-border)] pt-2">
        {allDay.map((event) => (
          <div
            key={event.id}
            data-today-all-day
            className="group/line relative min-h-7 py-1 pr-8 text-[13px] text-[var(--color-text-muted)] pointer-coarse:min-h-11 pointer-coarse:pr-12"
          >
            {event.title}
            {actions(event, false)}
          </div>
        ))}
        {events && !lines.length && !allDay.length ? (
          <p className="py-1.5 text-[13px] text-[var(--color-text-muted)]">Nothing is scheduled today.</p>
        ) : null}
        <ol>
          {lines.map((line) =>
            line.type === 'open' ? (
              <li
                key={line.id}
                data-today-open
                className="flex items-center gap-2 py-2 text-[13px] text-[var(--color-text-muted)]"
              >
                <span>Free until {line.until ? clock(line.until, timezone) : 'the end of the day'}</span>
                <span aria-hidden className="h-px flex-1 bg-[var(--color-border)]" />
              </li>
            ) : (
              <li
                key={line.event.id}
                data-today-event={line.state}
                className={cn(
                  'group/line relative grid grid-cols-[62px_minmax(0,1fr)] items-baseline gap-x-2',
                  line.state === 'past' ? 'py-0.5' : 'py-1.5',
                  line.state !== 'now' &&
                    line.state !== 'next' &&
                    'min-h-7 pr-8 pointer-coarse:min-h-11 pointer-coarse:pr-12',
                  // Only what runs now has a fill. The text stays on the column edge.
                  line.state === 'now' &&
                    '-mx-2 my-0.5 rounded-[var(--radius-control)] bg-[var(--color-accent-soft)] px-2',
                )}
              >
                <span
                  className={cn(
                    'text-[13px] leading-[20px] tabular-nums',
                    line.state === 'past'
                      ? 'text-[var(--color-text-muted)]'
                      : line.state === 'now' || line.state === 'next'
                        ? 'text-[var(--color-text)]'
                        : 'text-[var(--color-text-muted)]',
                  )}
                >
                  {clock(line.event.startAt, timezone)}
                  {line.state === 'now' || line.state === 'next' ? (
                    <span
                      className={cn(
                        'block text-[12px] font-medium leading-[18px]',
                        line.state === 'now' ? 'text-[var(--color-accent)]' : 'text-[var(--color-text)]',
                      )}
                    >
                      {line.state === 'now' ? 'Now' : 'Next'}
                    </span>
                  ) : null}
                </span>
                <span className="min-w-0">
                  <span className={cn('block text-[14px] leading-[20px]', TITLE_TONE[line.state])}>
                    {line.event.title}
                  </span>
                  {line.state === 'now' || line.state === 'next' ? (
                    <span className="block text-[13px] leading-[18px] text-[var(--color-text-muted)]">
                      {line.state === 'next' && line.event.location
                        ? line.event.location
                        : `Ends ${clock(line.event.endAt, timezone)}`}
                    </span>
                  ) : null}
                  {actions(line.event, line.state === 'now' || line.state === 'next')}
                </span>
              </li>
            ),
          )}
        </ol>
      </div>
    </section>
  );
}
