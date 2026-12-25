'use client';

// Needs you on the calendar (docs/research/needs-you-web-2-design-2026-11-02.md).
// The `rsvp` and `prepare` items of an event show in the event dialog with
// their actions, and the week and day block carries one small mark. One
// snapshot read at the calendar surface; the blocks read a context. An event
// with no item has actions too: Join, Prepare, Make a task, Ask Albatross.

import { createContext, type ReactNode, useContext, useMemo } from 'react';
import { ItemActions } from '@/components/item-actions/ItemActions';
import { Button } from '@/components/ui/button';
import type { ItemSubject } from '@/lib/item-actions/contract';
import { eventPhase } from '@/lib/item-actions/rules';
import type { ItemActionDeps } from '@/lib/item-actions/run';
import type { ObligationView } from '@/lib/obligations/contract';
import { kindLabel } from '@/lib/obligations/labels';
import {
  type CalendarOccurrence,
  obligationsByEvent,
  occurrenceObligations,
} from '@/lib/obligations/surfaces';
import { cn } from '@/lib/utils';
import { useNeedsYouSnapshot } from './data';
import { NeedsYouGate } from './NeedsYouGate';
import { ObligationActions } from './ObligationActions';
import { useNowMs } from './useNeedsYou';
import { type ObligationPost, useObligationActions } from './useObligationActions';

export const CALENDAR_NEEDS_YOU_COPY = {
  kicker: 'Needs you',
  yes: 'Accept',
  no: 'Decline',
  maybe: 'Maybe',
  rsvpNote: 'Your answer goes to the organizer. It has no Undo.',
} as const;

/** The three answers have their own buttons: the dialog shows the event that they answer. */
const ANSWERS = ['accept', 'maybe', 'decline', 'open_event'] as const;
const HERE = ['open_event'] as const;

interface CalendarNeedsYouValue {
  byEvent: ReadonlyMap<string, ObligationView[]>;
  now: number;
  timezone: string;
  post?: ObligationPost;
}

const CalendarNeedsYouContext = createContext<CalendarNeedsYouValue | null>(null);

/** The pure provider: the preview gives it items; the connected one reads the snapshot. */
export function CalendarNeedsYouItems({
  items,
  now,
  timezone,
  post,
  children,
}: {
  items: readonly ObligationView[];
  now: number;
  timezone: string;
  post?: ObligationPost;
  children: ReactNode;
}) {
  const value = useMemo(
    () => ({ byEvent: obligationsByEvent(items, now), now, timezone, post }),
    [items, now, timezone, post],
  );
  return <CalendarNeedsYouContext.Provider value={value}>{children}</CalendarNeedsYouContext.Provider>;
}

function ConnectedItems({ children }: { children: ReactNode }) {
  const snapshot = useNeedsYouSnapshot();
  const nowMs = useNowMs(60_000);
  if (!snapshot?.enabled) return <>{children}</>;
  return (
    <CalendarNeedsYouItems items={snapshot.items} now={nowMs} timezone={snapshot.timezone}>
      {children}
    </CalendarNeedsYouItems>
  );
}

/** Wraps the calendar surface. A user outside the flag gets the children as they are. */
export function CalendarNeedsYouProvider({ children }: { children: ReactNode }) {
  return (
    <NeedsYouGate fallback={children}>
      <ConnectedItems>{children}</ConnectedItems>
    </NeedsYouGate>
  );
}

/** The open items of one event, or an empty list outside the flag. */
export function useEventObligations(event: CalendarOccurrence | undefined): ObligationView[] {
  const value = useContext(CalendarNeedsYouContext);
  if (!value) return [];
  return occurrenceObligations(value.byEvent, event);
}

/** One small accent ring at the right of a block title: the event has an open item. */
export function EventNeedsYouMark({ event, className }: { event: CalendarOccurrence; className?: string }) {
  const items = useEventObligations(event);
  if (!items.length) return null;
  return (
    <span
      role="img"
      aria-label={`Needs you: ${items[0].title}`}
      title={`Needs you: ${items[0].title}`}
      data-needs-you-event-mark
      className={cn('ml-auto size-2 shrink-0 rounded-full border-[1.5px] border-current', className)}
    />
  );
}

/** What the event dialog knows about its event. */
export interface EventItemSource extends CalendarOccurrence {
  title?: string;
  endDate?: string;
  calendarId?: string;
  allDay?: boolean;
  pending?: boolean;
  participants?: Array<{ email?: string; name?: string; status?: string }>;
  organizer?: { email?: string; name?: string };
  // The provider owns the shape.
  conferencing?: any;
}

/** An event as an item. Null for a copy that the calendar did not confirm yet. */
export function eventSubject(event: EventItemSource, now: number): ItemSubject | null {
  const startAt = event.startDate ? Date.parse(event.startDate) : Number.NaN;
  if (!event.title || !event.accountId || event.pending || Number.isNaN(startAt)) return null;
  const endAt = event.endDate ? Date.parse(event.endDate) : undefined;
  const { conferencing, participants = [] } = event;
  const url = conferencing?.details?.url || conferencing?.details?.meetingUrl || conferencing?.url;
  // The id of a primary calendar is the address of its owner.
  const own = participants.find(
    (person) => person.email && person.email.toLowerCase() === event.calendarId?.toLowerCase(),
  );
  return {
    kind: 'event',
    id: event.id,
    title: event.title,
    place: 'Calendar',
    accountId: event.accountId,
    calendarId: event.calendarId,
    eventId: event.id,
    startAt,
    ...(event.organizer?.name || event.organizer?.email
      ? { from: event.organizer.name || event.organizer.email }
      : {}),
    ...(typeof url === 'string' && /^https:\/\//i.test(url) ? { joinUrl: url } : {}),
    facts: {
      phase: event.allDay ? 'later' : eventPhase(startAt, endAt, now),
      withPeople: participants.length > 1,
      invitation: own?.status === 'noreply',
    },
  };
}

/** The top of the event dialog: the items that wait for this event, or the actions of the event itself. */
export function EventNeedsYou({ event, deps }: { event: EventItemSource; deps?: ItemActionDeps }) {
  const value = useContext(CalendarNeedsYouContext);
  const items = useEventObligations(event);
  const actions = useObligationActions({ post: value?.post });
  const live = useMemo(() => actions.merge(items), [actions, items]);
  const clock = useNowMs(60_000);
  const now = value?.now ?? clock;
  const item = useMemo(() => eventSubject(event, now), [event, now]);
  if (!value || !live.length)
    return item ? (
      <ItemActions key={item.id} item={item} now={now} timezone={value?.timezone} tone="soft" deps={deps} />
    ) : null;
  return (
    <div data-event-needs-you className="space-y-3">
      {live.map((obligation) => {
        const closed = obligation.state !== 'open' && obligation.state !== 'snoozed';
        // One request at a time across the dialog: an event can hold two items.
        const busy = actions.busyId !== null;
        const invitation = obligation.kind === 'rsvp';
        const error = invitation && actions.error?.id === obligation.id ? actions.error.text : null;
        const answer = (label: string, response: 'yes' | 'no' | 'maybe') => (
          <Button
            size="sm"
            variant={response === 'yes' ? 'default' : 'ghost'}
            className="pointer-coarse:h-11"
            disabled={busy}
            onClick={() => void actions.act(obligation, { action: 'rsvp', response })}
          >
            {label}
          </Button>
        );
        return (
          <div
            key={obligation.id}
            data-event-obligation={obligation.id}
            className="corner-smooth surface-accent rounded-ui border border-[var(--surface-border)] bg-[var(--color-bg-elevated)] px-3.5 py-3"
          >
            <p className="flex items-baseline gap-2 text-[11px] font-semibold text-[var(--color-accent)]">
              {CALENDAR_NEEDS_YOU_COPY.kicker}
              <span className="font-normal text-[var(--color-text-muted)]">{kindLabel(obligation)}</span>
            </p>
            <p className="mt-1 text-pretty font-display text-[15px] font-medium leading-snug text-[var(--color-text)]">
              {obligation.title}
            </p>
            {obligation.why ? (
              <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
                {obligation.why}
              </p>
            ) : null}
            {error ? (
              <p role="alert" className="mt-2 text-[12px] text-[var(--color-danger)]">
                {error}
              </p>
            ) : null}
            {closed ? (
              <p className="mt-2 text-[12px] font-medium text-[var(--color-success)]">
                {invitation ? 'Answered' : 'Done'}
              </p>
            ) : (
              <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                {invitation ? (
                  <>
                    {answer(CALENDAR_NEEDS_YOU_COPY.yes, 'yes')}
                    {answer(CALENDAR_NEEDS_YOU_COPY.maybe, 'maybe')}
                    {answer(CALENDAR_NEEDS_YOU_COPY.no, 'no')}
                  </>
                ) : null}
                <ObligationActions
                  obligation={obligation}
                  ledger={actions}
                  now={now}
                  timezone={value.timezone}
                  tone="soft"
                  menuOnly={invitation}
                  exclude={invitation ? ANSWERS : HERE}
                  deps={deps}
                />
                {invitation ? (
                  <span className="ml-auto text-[12px] text-[var(--color-text-muted)]">
                    {CALENDAR_NEEDS_YOU_COPY.rsvpNote}
                  </span>
                ) : null}
              </div>
            )}
          </div>
        );
      })}
    </div>
  );
}
