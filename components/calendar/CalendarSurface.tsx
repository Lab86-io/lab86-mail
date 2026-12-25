'use client';

import { useMutation as useConvexMutation, useQuery_experimental as useConvexQuery } from 'convex/react';
import { type ReactNode, useCallback, useEffect, useMemo, useState } from 'react';
import { toast } from 'sonner';
import { CalendarSearchSelection } from '@/components/calendar/CalendarSearchSelection';
import { CalendarBody } from '@/components/calendar/engine/calendar-body';
import { type CalendarPersistence, CalendarProvider } from '@/components/calendar/engine/calendar-context';
import { CalendarHeader } from '@/components/calendar/engine/calendar-header';
import { DndProvider } from '@/components/calendar/engine/dnd-context';
import type { IEvent, IUser } from '@/components/calendar/engine/interfaces';
import { SyncStatus } from '@/components/calendar/SyncStatus';
import { usePullToResync } from '@/components/calendar/usePullToResync';
import { CalendarNeedsYouProvider } from '@/components/needs-you/CalendarNeedsYou';
import { Button } from '@/components/ui/button';
import { CalendarDaysIcon } from '@/components/ui/calendar-days';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';
import { useLastSeen } from '@/hooks/use-last-seen';
import { callTool } from '@/lib/api-client';
import { gridCreateArgs, gridEventDates, gridUpdateArgs } from '@/lib/calendar/surface-writes';
import {
  CALENDAR_ACCESS_BANNER,
  CALENDAR_ACCESS_BODY,
  CALENDAR_ACCESS_TITLE,
  calendarReconnectHref,
  isPendingEventRow,
  syncedAtByAccount,
} from '@/lib/calendar/sync-copy';
import { useCalendarResync } from '@/lib/calendar/use-calendar-resync';
import { useClientStore } from '@/lib/client-state';
import { calendarSearchWindow } from '@/lib/search/calendar-event';
import { TABLEAU10 } from '@/lib/shared/format';
import { eventsForDisk, someForDisk } from '@/lib/shell/last-seen-rules';

// Tableau-10 categorical palette now lives in lib/shared/format (re-exported
// here for existing import sites) so the inbox's per-account rails draw from the
// same colours the calendar assigns per calendar.
export { TABLEAU10 };

const TASKS_COLOR = '#EDC948';

// Due-dated Kanban cards appear as a pseudo-calendar lane; their event ids
// are prefixed so persistence can route them to card mutations instead of
// Nylas.
const TASKS_LANE_ID = '__tasks__';
const TASK_EVENT_PREFIX = 'task_';

// Shared stable empty array — see the loop note where it's consumed.
const EMPTY_ARRAY: any[] = [];

// The visible data window mirrors the sync window (lib/calendar/sync.ts).
const WINDOW_PAST_MS = 92 * 86_400_000;
const WINDOW_FUTURE_MS = 366 * 86_400_000;

export function CalendarSurface() {
  const searchTarget = useClientStore((s) => s.calendarSearchTarget);
  const [nowMs, setNowMs] = useState(() => Date.now());
  // Stable bounds: recomputing per render would resubscribe the live query.
  const [normalWindow] = useState(() => ({
    startAt: Date.now() - WINDOW_PAST_MS,
    endAt: Date.now() + WINDOW_FUTURE_MS,
  }));
  const window = useMemo(
    () => calendarSearchWindow(normalWindow, searchTarget?.startIso),
    [searchTarget, normalWindow],
  );

  const liveCalendars = useConvexQuery({
    query: api.calendarData.liveCalendars,
    args: {},
  });
  const liveEvents = useConvexQuery({
    query: api.calendarData.liveEvents,
    args: window,
  });
  // Cross-surface: due-dated cards ride the calendar as a distinct lane.
  const liveDueCards = useConvexQuery({
    query: api.boards.listDueCards,
    args: window,
  });
  const updateCard = useConvexMutation(api.boards.updateCard);

  useEffect(() => {
    const timer = globalThis.setInterval(() => setNowMs(Date.now()), 30_000);
    return () => globalThis.clearInterval(timer);
  }, []);

  // Stable empty fallbacks: `data || []` minting a fresh [] every render
  // cascades through the memos below into the calendar context's
  // useEffect([events]) → setState → re-render → infinite loop (React #185).
  // Reusing one EMPTY ref keeps identities stable until the data truly changes.
  const calendars: any[] =
    useLastSeen<any[]>(
      'calendars',
      liveCalendars.status === 'success' ? liveCalendars.data?.calendars || EMPTY_ARRAY : undefined,
      someForDisk,
    ) ?? EMPTY_ARRAY;
  const syncStates: any[] =
    liveCalendars.status === 'success' ? liveCalendars.data?.syncStates || EMPTY_ARRAY : EMPTY_ARRAY;
  // A search result has its own window. Only the usual window is kept.
  const usualWindow = window === normalWindow;
  const eventRows: any[] =
    useLastSeen<any[]>(
      usualWindow ? 'calendar-events' : null,
      liveEvents.status === 'success' ? liveEvents.data || EMPTY_ARRAY : undefined,
      eventsForDisk,
    ) ?? EMPTY_ARRAY;

  // View open posts `view_open` once per mount and on window focus. The
  // sentence is the manual control. Pull on touch posts `pull`.
  const sync = useCalendarResync({
    syncStates,
    nowMs,
    enabled: liveCalendars.status === 'success',
  });
  const onPull = useCallback(() => {
    void sync.resync('pull');
  }, [sync.resync]);
  const pull = usePullToResync({ onPull });
  const onManualResync = useCallback(() => {
    void sync.resync('manual_http');
  }, [sync.resync]);

  // A row the app wrote itself is pending until its account syncs again.
  const syncedAt = useMemo(() => syncedAtByAccount(syncStates), [syncStates]);

  const colorByCalendar = useMemo(() => {
    const map = new Map<string, string>();
    calendars.forEach((cal, index) => {
      map.set(cal.providerCalendarId, TABLEAU10[(cal.colorIndex ?? index) % TABLEAU10.length]);
    });
    return map;
  }, [calendars]);

  const dueCards: any[] =
    useLastSeen<any[]>(
      usualWindow ? 'calendar-tasks' : null,
      liveDueCards.status === 'success' ? liveDueCards.data || EMPTY_ARRAY : undefined,
    ) ?? EMPTY_ARRAY;

  const users: IUser[] = useMemo(() => {
    const list = calendars
      .filter((cal) => !cal.hidden)
      .map((cal) => ({ id: cal.providerCalendarId, name: cal.name, picturePath: null }));
    if (dueCards.length) list.push({ id: TASKS_LANE_ID, name: 'Tasks', picturePath: null });
    return list;
  }, [calendars, dueCards.length]);

  const events: IEvent[] = useMemo(() => {
    const visible = new Set(users.map((user) => user.id));
    // Due-dated cards render as 30-minute task blocks; dragging one
    // reschedules the card's due date (see persistence below).
    const taskEvents: IEvent[] = dueCards.map((card) => ({
      id: `${TASK_EVENT_PREFIX}${card.cardId}`,
      startDate: new Date(card.dueAt).toISOString(),
      endDate: new Date(card.dueAt + 30 * 60_000).toISOString(),
      title: card.completedAt ? `✓ ${card.title}` : card.title,
      description: card.description || '',
      color: 'yellow',
      colorHex: TASKS_COLOR,
      user: { id: TASKS_LANE_ID, name: 'Tasks', picturePath: null },
      calendarId: TASKS_LANE_ID,
    }));
    return taskEvents.concat(
      eventRows
        .filter((row) => visible.has(row.providerCalendarId))
        .map((row) => ({
          id: row.providerEventId,
          ...gridEventDates(row),
          title: row.title,
          description: row.description || '',
          color: 'blue',
          colorHex: colorByCalendar.get(row.providerCalendarId) || TABLEAU10[0],
          user: {
            id: row.providerCalendarId,
            name: calendars.find((cal) => cal.providerCalendarId === row.providerCalendarId)?.name || '',
            picturePath: null,
          },
          accountId: row.accountId,
          calendarId: row.providerCalendarId,
          readOnly: row.readOnly,
          allDay: row.allDay,
          status: row.status,
          busy: row.busy,
          pending: isPendingEventRow(row, syncedAt),
          location: row.location,
          masterEventId: row.masterEventId,
          participants: row.participants,
          organizer: row.organizer,
          conferencing: row.conferencing,
          recurrence: row.recurrence,
          htmlLink: row.htmlLink,
        })),
    );
  }, [eventRows, users, calendars, colorByCalendar, dueCards, syncedAt]);

  const unauthorizedAccountIDs = useMemo(
    () =>
      new Set(syncStates.filter((state) => state.status === 'unauthorized').map((state) => state.accountId)),
    [syncStates],
  );

  // New events land on the primary writable calendar; edits route to the
  // event's own calendar. A failure toasts and rethrows, so the grid rolls its
  // optimistic change back (UI-7).
  const defaultCalendar = useMemo(() => {
    const writable = calendars.filter(
      (cal) => !cal.readOnly && !cal.hidden && !unauthorizedAccountIDs.has(cal.accountId),
    );
    return writable.find((cal) => cal.isPrimary) || writable[0] || null;
  }, [calendars, unauthorizedAccountIDs]);

  // Options for the add-event dialog: every writable calendar with its
  // categorical color; the account decides the color, not a "variant".
  const writableCalendars = useMemo(
    () =>
      calendars
        .filter((cal) => !cal.readOnly && !cal.hidden && !unauthorizedAccountIDs.has(cal.accountId))
        .map((cal) => ({
          id: cal.providerCalendarId,
          name: cal.name,
          colorHex: colorByCalendar.get(cal.providerCalendarId) || TABLEAU10[0],
          accountId: cal.accountId,
        })),
    [calendars, colorByCalendar, unauthorizedAccountIDs],
  );

  const persistence: CalendarPersistence = useMemo(
    () => ({
      onEventAdded: async (event) => {
        const account = event.accountId || defaultCalendar?.accountId;
        const calendarId = event.calendarId || defaultCalendar?.providerCalendarId;
        if (!account || !calendarId) {
          toast.error('No writable calendar is synced yet.');
          throw new Error('No writable calendar');
        }
        try {
          await callTool('calendar_create_event', gridCreateArgs({ account, calendarId }, event));
        } catch (err: any) {
          toast.error(err?.message || 'Could not create the event.');
          throw err;
        }
      },
      onEventUpdated: async (event, previous) => {
        if (event.id.startsWith('local_')) return;
        if (event.id.startsWith(TASK_EVENT_PREFIX)) {
          // Dragging a task block reschedules the card's due date.
          try {
            await updateCard({
              cardId: event.id.slice(TASK_EVENT_PREFIX.length) as Id<'cards'>,
              dueAt: new Date(event.startDate).getTime(),
            });
          } catch (err: any) {
            toast.error(err?.message || 'Could not reschedule the task.');
            throw err;
          }
          return;
        }
        if (!event.accountId || !event.calendarId) return;
        try {
          await callTool(
            'calendar_update_event',
            gridUpdateArgs(
              { account: event.accountId, calendarId: event.calendarId, eventId: event.id },
              event,
              previous,
            ),
          );
        } catch (err: any) {
          toast.error(err?.message || 'Could not update the event.');
          throw err;
        }
      },
      onEventRemoved: async (event, options) => {
        if (event.id.startsWith('local_')) return;
        if (event.id.startsWith(TASK_EVENT_PREFIX)) {
          // Removing a task block clears the due date; the card survives.
          try {
            await updateCard({
              cardId: event.id.slice(TASK_EVENT_PREFIX.length) as Id<'cards'>,
              dueAt: null,
            });
          } catch (err: any) {
            toast.error(err?.message || 'Could not clear the due date.');
            throw err;
          }
          return;
        }
        if (!event.accountId || !event.calendarId) return;
        try {
          await callTool('calendar_delete_event', {
            account: event.accountId,
            calendarId: event.calendarId,
            eventId: event.id,
            deleteSeries: options?.deleteSeries ?? false,
          });
        } catch (err: any) {
          toast.error(err?.message || 'Could not delete the event.');
          throw err;
        }
      },
    }),
    [defaultCalendar, updateCard],
  );

  const unauthorized = syncStates.filter((state) => state.status === 'unauthorized');
  const loading = liveCalendars.status !== 'success' || liveEvents.status !== 'success';
  const nothingSynced = !loading && calendars.length === 0;

  const syncStatus = (
    <SyncStatus
      lastSyncedAt={sync.lastSyncedAt}
      syncing={sync.active}
      error={sync.error}
      nowMs={nowMs}
      busy={sync.busy}
      onResync={onManualResync}
    />
  );

  if (nothingSynced && !searchTarget) {
    return (
      <div className="relative flex h-full min-w-0 flex-col overflow-hidden">
        <SurfaceHeader status={syncStatus} />
        <div className="grid flex-1 place-items-center px-6">
          <div className="flex max-w-md flex-col items-center gap-3 text-center">
            <span className="grid size-12 place-items-center rounded-ui border border-[var(--color-border)] bg-[var(--color-bg-elevated)] text-[var(--color-text-muted)] shadow-[var(--shadow-soft)]">
              <CalendarDaysIcon size={22} />
            </span>
            <p className="font-display text-[16px] font-semibold text-[var(--color-text)]">
              {unauthorized.length ? CALENDAR_ACCESS_TITLE : 'No calendars synced yet'}
            </p>
            <p className="text-[13px] leading-relaxed text-[var(--color-text-muted)]">
              {unauthorized.length
                ? CALENDAR_ACCESS_BODY
                : 'Connect an account in Settings, or wait a moment while the first sync completes.'}
            </p>
            {unauthorized.length ? (
              <div className="flex flex-wrap justify-center gap-2 pt-1">
                {unauthorized.map((state) => (
                  <Button key={state.accountId} asChild variant="outline" size="sm">
                    <a href={calendarReconnectHref(state)} title={state.error || undefined}>
                      Reconnect {state.email || state.accountId.slice(0, 8)}
                    </a>
                  </Button>
                ))}
              </div>
            ) : null}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="relative flex h-full min-w-0 flex-col overflow-hidden">
      {unauthorized.length ? (
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-accent-soft)] px-4 py-2 text-[12.5px] text-[var(--color-text-muted)]">
          <span>{CALENDAR_ACCESS_BANNER}</span>
          {unauthorized.map((state) => (
            <a
              key={state.accountId}
              href={calendarReconnectHref(state)}
              className="inline-flex items-center gap-1 rounded-ui border border-[var(--color-border)] bg-[var(--color-bg)] px-2 py-0.5 text-[11.5px] text-[var(--color-text)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
              title={state.error || 'Reconnect the account and select calendar access'}
            >
              {state.email || state.accountId.slice(0, 8)}
              <span className="text-[var(--color-accent)]">· reconnect</span>
            </a>
          ))}
        </div>
      ) : null}
      {/* font-display so the calendar's headings, dates, and event titles
          follow the user's chosen display font (theme customization). */}
      <div className="flex min-h-0 flex-1 flex-col overflow-hidden font-display">
        <CalendarProvider
          users={users}
          events={events}
          view="week"
          persistence={persistence}
          writableCalendars={writableCalendars}
        >
          <CalendarNeedsYouProvider>
            <CalendarSearchSelection />
            <DndProvider>
              <CalendarHeader />
              <CalendarColorBar calendars={calendars} colorByCalendar={colorByCalendar} status={syncStatus} />
              {/* Pull on touch: the body offsets with resistance and springs
                back. A pull past the threshold posts a resync. */}
              <div
                data-pull-offset={pull.offset || undefined}
                className="flex min-h-0 flex-1 flex-col"
                style={pull.style}
                {...pull.handlers}
              >
                <CalendarBody />
              </div>
            </DndProvider>
          </CalendarNeedsYouProvider>
        </CalendarProvider>
      </div>
    </div>
  );
}

// The calendar row exposes names as space allows and keeps sync at its trailing edge.
export function CalendarColorBar({
  calendars,
  colorByCalendar,
  status,
}: {
  calendars: any[];
  colorByCalendar: Map<string, string>;
  status?: ReactNode;
}) {
  const setCalendarColor = useConvexMutation(api.calendarData.setCalendarColor);
  const visible = calendars.filter((cal) => !cal.hidden);
  return (
    <div
      data-calendar-color-bar
      className="flex min-w-0 items-center gap-2 border-b border-[var(--color-border)] px-2 py-1"
    >
      <div className="flex min-w-0 flex-1 flex-wrap items-center gap-1">
        {visible.map((cal) => {
          const current = colorByCalendar.get(cal.providerCalendarId);
          return (
            <Popover key={cal._id}>
              <PopoverTrigger asChild>
                <Button
                  variant="ghost"
                  size="sm"
                  className="min-w-0 max-w-full justify-start px-2 text-[11.5px] font-normal"
                  aria-label={`Change colour for ${cal.name}`}
                >
                  <span className="size-2 shrink-0 rounded-full" style={{ backgroundColor: current }} />
                  <span className="truncate">{cal.name}</span>
                </Button>
              </PopoverTrigger>
              <PopoverContent className="w-56 p-3" align="start">
                <p className="mb-2 truncate text-xs font-medium">{cal.name}</p>
                <fieldset className="flex flex-wrap gap-2" aria-label={`Colours for ${cal.name}`}>
                  {TABLEAU10.map((hex, index) => (
                    <button
                      key={hex}
                      type="button"
                      aria-label={hex}
                      aria-pressed={current === hex}
                      onClick={() =>
                        void setCalendarColor({ calendarId: cal._id, colorIndex: index }).catch((err: any) =>
                          toast.error(err?.message || 'Could not set colour'),
                        )
                      }
                      className="size-7 rounded-ui ring-offset-2 aria-pressed:ring-2 aria-pressed:ring-[var(--color-text)]"
                      style={{ backgroundColor: hex }}
                    />
                  ))}
                </fieldset>
              </PopoverContent>
            </Popover>
          );
        })}
      </div>
      <div className="shrink-0">{status}</div>
    </div>
  );
}

function SurfaceHeader({ status }: { status?: ReactNode }) {
  return (
    <header className="flex items-center gap-3 border-b border-[var(--color-border)] px-5 pb-4 pt-12 md:pt-5">
      <h1 className="font-display text-[20px] font-semibold tracking-tight text-[var(--color-text)]">
        Calendar
      </h1>
      {status ? <div className="min-w-0 truncate">{status}</div> : null}
    </header>
  );
}
