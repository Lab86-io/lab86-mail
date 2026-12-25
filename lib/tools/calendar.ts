import { z } from 'zod';
import { beforeWrite } from '@/lib/ai/tool-errors';
import {
  createCalendarEvent,
  deleteCalendarEvent,
  getPrimaryCalendarId,
  rsvpCalendarEvent,
  unsubscribeCalendar,
  updateCalendarEvent,
} from '@/lib/calendar/mutate';
import { startCalendarResync } from '@/lib/calendar/resync';
import { maybeKickCalendarSync } from '@/lib/calendar/sync';
import { api, convexQuery } from '@/lib/hosted/convex';
import { requireConnectedAccount } from '@/lib/nylas/provider';
import { safeSlice } from '@/lib/shared/text';
import { parseIsoInTimezone, wallClockInTimezone } from '@/lib/shared/timezones';
import { defineTool } from './registry';

const calendarApi = api.calendarData;
const accountsApi = api.accounts;

function requireUserId(userId: string | null | undefined): string {
  if (!userId) throw new Error('Not authenticated.');
  return userId;
}

// Naive timestamps (no Z / offset) resolve in the requesting user's timezone.
function makeParseIso(userTimezone: string | undefined) {
  return (value: string, field: string) => parseIsoInTimezone(value, userTimezone, field);
}

const participantSchema = z.object({ email: z.string().email(), name: z.string().optional() });
const DAY_MS = 86_400_000;

export const calendarListCalendars = defineTool({
  name: 'calendar_list_calendars',
  description:
    'List all synced calendars across every connected account, with per-account sync status. Calendars marked readOnly cannot receive events.',
  category: 'calendar',
  mutating: false,
  input: z.object({}),
  output: z.object({ calendars: z.array(z.any()), syncStates: z.array(z.any()) }),
  async handler(_args, ctx) {
    const userId = requireUserId(ctx.userId);
    const [calendars, syncStates, accounts] = await Promise.all([
      convexQuery<any[]>(calendarApi.listCalendars, { userId }),
      convexQuery<any[]>(calendarApi.getSyncStates, { userId }),
      convexQuery<any[]>(accountsApi.listConnectedAccounts, { userId }),
    ]);
    // Lazy freshness, derived from CONNECTED ACCOUNTS — an account that has
    // never synced has no sync-state row, and deriving from states alone
    // meant pre-existing accounts never got their first sync.
    const stateByAccount = new Map((syncStates || []).map((state) => [state.accountId, state]));
    for (const account of accounts || []) {
      if (account.status !== 'connected') continue;
      const state = stateByAccount.get(account.accountId);
      if (state?.status === 'unauthorized') continue;
      const stale = !state?.lastSyncedAt || Date.now() - state.lastSyncedAt > 60 * 60_000;
      if (stale) maybeKickCalendarSync({ userId, accountId: account.accountId });
    }
    return {
      calendars: (calendars || []).map((cal) => ({
        accountId: cal.accountId,
        calendarId: cal.providerCalendarId,
        name: cal.name,
        timezone: cal.timezone,
        isPrimary: cal.isPrimary,
        readOnly: cal.readOnly,
        hexColor: cal.hexColor,
        hidden: cal.hidden,
      })),
      syncStates: (syncStates || []).map((state) => ({
        accountId: state.accountId,
        status: state.status,
        error: state.error,
        calendarsSynced: state.calendarsSynced,
        eventsSynced: state.eventsSynced,
        lastSyncedAt: state.lastSyncedAt,
      })),
    };
  },
});

export const calendarListEvents = defineTool({
  name: 'calendar_list_events',
  description:
    'List events across all synced calendars between two ISO timestamps (recurring events appear as expanded instances). Filter with calendarIds/accountIds if needed.',
  category: 'calendar',
  mutating: false,
  input: z.object({
    fromIso: z.string(),
    toIso: z.string(),
    accountIds: z.array(z.string()).optional(),
    calendarIds: z.array(z.string()).optional(),
    limit: z
      .number()
      .int()
      .min(1)
      .max(500)
      .default(50)
      .describe(
        'Maximum event summaries to return (default 50 — keep result payloads small so the agent stays reliable). Use calendar_event_detail for full descriptions/attendees, or calendar_search_events to target by name.',
      ),
  }),
  output: z.object({ events: z.array(z.any()), truncated: z.boolean() }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const parseIso = makeParseIso(ctx.userTimezone);
    const page = await convexQuery<{ events: any[]; truncated: boolean }>(calendarApi.listEventsPage, {
      userId,
      startAt: parseIso(args.fromIso, 'fromIso'),
      endAt: parseIso(args.toIso, 'toIso'),
      limit: args.limit,
    });
    const accountFilter = args.accountIds?.length ? new Set(args.accountIds) : null;
    const calendarFilter = args.calendarIds?.length ? new Set(args.calendarIds) : null;
    return {
      events: (page?.events || [])
        .filter((row) => !accountFilter || accountFilter.has(row.accountId))
        .filter((row) => !calendarFilter || calendarFilter.has(row.providerCalendarId))
        .map((row) => toToolEvent(row)),
      // True when the limit cut events off: narrow the window or raise the limit.
      truncated: Boolean(page?.truncated),
    };
  },
});

export const calendarSearchEvents = defineTool({
  name: 'calendar_search_events',
  description:
    'Search the local calendar corpus across synced events by title, description, location, attendees, organizer, conferencing, calendar name, and recurrence text. Use this for named/topic calendar lookup instead of broad date-window scans.',
  category: 'calendar',
  mutating: false,
  input: z.object({
    query: z.string().default(''),
    fromIso: z.string().optional(),
    toIso: z.string().optional(),
    accountIds: z.array(z.string()).optional(),
    calendarIds: z.array(z.string()).optional(),
    includeCancelled: z.boolean().default(false),
    limit: z.number().int().min(1).max(100).default(25),
  }),
  output: z.object({ events: z.array(z.any()) }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const parseIso = makeParseIso(ctx.userTimezone);
    const rows = await convexQuery<any[]>(calendarApi.searchEvents, {
      userId,
      query: args.query,
      startAt: args.fromIso ? parseIso(args.fromIso, 'fromIso') : undefined,
      endAt: args.toIso ? parseIso(args.toIso, 'toIso') : undefined,
      accountIds: args.accountIds,
      calendarIds: args.calendarIds,
      includeCancelled: args.includeCancelled,
      limit: args.limit,
    });
    return { events: (rows || []).map((row) => toToolEvent(row)) };
  },
});

export const calendarCountEvents = defineTool({
  name: 'calendar_count_events',
  description:
    'Count locally indexed calendar events matching optional text/date/account/calendar filters. Counts are capped at 1000 and may be approximate.',
  category: 'calendar',
  mutating: false,
  input: z.object({
    query: z.string().optional(),
    fromIso: z.string().optional(),
    toIso: z.string().optional(),
    accountIds: z.array(z.string()).optional(),
    calendarIds: z.array(z.string()).optional(),
    includeCancelled: z.boolean().default(false),
  }),
  output: z.object({ total: z.number(), approximate: z.boolean() }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const parseIso = makeParseIso(ctx.userTimezone);
    const result = await convexQuery<{ count: number; approximate: boolean }>(calendarApi.countEvents, {
      userId,
      query: args.query,
      startAt: args.fromIso ? parseIso(args.fromIso, 'fromIso') : undefined,
      endAt: args.toIso ? parseIso(args.toIso, 'toIso') : undefined,
      accountIds: args.accountIds,
      calendarIds: args.calendarIds,
      includeCancelled: args.includeCancelled,
    });
    return { total: result.count, approximate: result.approximate };
  },
});

export const calendarEventDetail = defineTool({
  name: 'calendar_event_detail',
  description:
    'Fetch one event from the local calendar corpus by account, calendar id, and provider event id. Use after calendar_search_events or calendar_list_events when details/provenance are needed.',
  category: 'calendar',
  mutating: false,
  input: z.object({
    account: z.string(),
    eventId: z.string(),
    calendarId: z.string(),
  }),
  output: z.object({ event: z.any() }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const account = await requireConnectedAccount(userId, args.account);
    const event = await convexQuery<any | null>(calendarApi.getEventByProviderId, {
      userId,
      accountId: account.accountId,
      providerCalendarId: args.calendarId,
      providerEventId: args.eventId,
    });
    if (!event) throw new Error('Calendar event not found in the local corpus. Run calendar_sync_now.');
    return { event: toToolEvent(event, { detail: true }) };
  },
});

export const calendarSyncNow = defineTool({
  name: 'calendar_sync_now',
  description:
    'Force a full calendar resync from the providers, for one account or all of them. Use when events seem stale or after connecting an account.',
  category: 'calendar',
  risk: 'write_self',
  mutating: true,
  input: z.object({ account: z.string().optional() }),
  output: z.object({ results: z.array(z.any()) }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const outcome = await startCalendarResync({
      userId,
      accountId: args.account,
      reason: 'manual_tool',
      wait: true,
    });
    return { results: outcome.results ?? [] };
  },
});

export const calendarFreeBusy = defineTool({
  name: 'calendar_free_busy',
  description:
    'Compute busy windows between two ISO timestamps from the synced calendars (all accounts merged unless accountIds filters them).',
  category: 'calendar',
  mutating: false,
  input: z.object({
    fromIso: z.string(),
    toIso: z.string(),
    accountIds: z.array(z.string()).optional(),
  }),
  output: z.object({ busy: z.array(z.object({ startIso: z.string(), endIso: z.string() })) }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const parseIso = makeParseIso(ctx.userTimezone);
    const from = parseIso(args.fromIso, 'fromIso');
    const to = parseIso(args.toIso, 'toIso');
    const busy = await busyWindows(userId, from, to, args.accountIds);
    return {
      busy: busy.map(([start, end]) => ({
        startIso: new Date(start).toISOString(),
        endIso: new Date(end).toISOString(),
      })),
    };
  },
});

export const calendarSuggestTimes = defineTool({
  name: 'calendar_suggest_times',
  description:
    'Suggest open meeting slots within a date window given a duration, avoiding busy time across all synced calendars. Slots respect working hours (09:00–18:00 local) unless allowOutsideWorkingHours.',
  category: 'calendar',
  mutating: false,
  input: z.object({
    fromIso: z.string(),
    toIso: z.string(),
    durationMinutes: z.number().int().min(15).max(480).default(30),
    count: z.number().int().min(1).max(10).default(3),
    allowOutsideWorkingHours: z.boolean().default(false),
    accountIds: z.array(z.string()).optional(),
  }),
  output: z.object({ suggestions: z.array(z.object({ startIso: z.string(), endIso: z.string() })) }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const parseIso = makeParseIso(ctx.userTimezone);
    const from = Math.max(parseIso(args.fromIso, 'fromIso'), Date.now());
    const to = parseIso(args.toIso, 'toIso');
    const busy = await busyWindows(userId, from, to, args.accountIds);
    const durationMs = args.durationMinutes * 60_000;
    const suggestions: Array<{ startIso: string; endIso: string }> = [];
    // Walk half-hour boundaries; take the first N slots that fit.
    const step = 30 * 60_000;
    let cursor = Math.ceil(from / step) * step;
    while (cursor + durationMs <= to && suggestions.length < args.count) {
      const slotStart = cursor;
      const slotEnd = cursor + durationMs;
      cursor += step;
      if (!args.allowOutsideWorkingHours) {
        // Working hours are the USER's wall clock, not the server's (UTC).
        const start = wallClockInTimezone(slotStart, ctx.userTimezone);
        const end = wallClockInTimezone(slotEnd, ctx.userTimezone);
        if (start.weekday === 0 || start.weekday === 6) continue;
        if (start.hour < 9 || end.hour > 18 || (end.hour === 18 && end.minute > 0)) continue;
      }
      const clash = busy.some(([busyStart, busyEnd]) => slotStart < busyEnd && slotEnd > busyStart);
      if (clash) continue;
      suggestions.push({
        startIso: new Date(slotStart).toISOString(),
        endIso: new Date(slotEnd).toISOString(),
      });
    }
    return { suggestions };
  },
});

export const calendarCreateEvent = defineTool({
  name: 'calendar_create_event',
  description:
    'Create a calendar event. Times are ISO timestamps; for allDay pass date-only startIso/endIso ("2026-09-26") with an exclusive end. Use conferencing: google_meet to create a real Google Meet link on a connected Google calendar. Adding attendees emails real invitations and requires user authorization; an explicit request to invite them supplies it. A pending conference means the event exists but its video link is not yet available; never create a duplicate event to obtain the link. The operation is recorded and undoable via undo_operation.',
  category: 'calendar',
  risk: 'reach_person',
  mutating: true,
  input: z.object({
    account: z.string(),
    calendarId: z.string().optional(),
    title: z.string().min(1),
    startIso: z.string(),
    endIso: z.string(),
    allDay: z.boolean().default(false),
    description: z.string().optional(),
    location: z.string().optional(),
    conferencing: z.literal('google_meet').optional(),
    attendees: z.array(participantSchema).default([]),
    recurrence: z.array(z.string()).optional(),
    busy: z.boolean().default(true),
  }),
  output: z.object({
    ok: z.boolean(),
    eventId: z.string(),
    calendarId: z.string(),
    operationId: z.string(),
    htmlLink: z.string().optional(),
    conferenceUrl: z.string().optional(),
    conferencingPending: z.boolean().optional(),
  }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const parseIso = makeParseIso(ctx.userTimezone);
    const { startAt, endAt } = await beforeWrite(async () => ({
      startAt: parseIso(args.startIso, 'startIso'),
      endAt: parseIso(args.endIso, 'endIso'),
    }));
    const result = await createCalendarEvent({
      userId,
      accountId: args.account,
      calendarId: args.calendarId,
      title: args.title,
      startAt,
      endAt,
      signal: ctx.abortSignal,
      allDay: args.allDay,
      description: args.description,
      location: args.location,
      conferencing: args.conferencing,
      participants: args.attendees,
      recurrence: args.recurrence,
      busy: args.busy,
      timezone: ctx.userTimezone,
    });
    return { ok: true, ...result };
  },
});

// Shared "find the event the user means" resolver, mirroring how mail mutators
// let the agent name a target instead of threading exact ids. Returns matches
// sorted soonest-first, deduped to one row per distinct event/series.
interface ResolvedEventTarget {
  accountId: string;
  calendarId: string;
  eventId: string;
  masterEventId?: string;
  title: string;
  startAt: number;
}
async function resolveEventsByTitle(
  userId: string,
  opts: {
    title: string;
    titleMatch: 'exact' | 'contains';
    account?: string;
    calendarId?: string;
    from: number;
    to: number;
    // Instance-level ops (the default) keep recurring occurrences separate so
    // the caller disambiguates; only a series-level op collapses them.
    collapseSeries: boolean;
  },
): Promise<ResolvedEventTarget[]> {
  const needle = opts.title.trim().toLowerCase();
  if (!needle) return [];
  const LIMIT = 2000;
  const rows = await convexQuery<any[]>(calendarApi.listEvents, {
    userId,
    startAt: opts.from,
    endAt: opts.to,
    limit: LIMIT,
  });
  // A capped read is not exhaustive — resolving a destructive update/delete off
  // a truncated window could miss the real target or hide an ambiguity. Fail
  // closed and make the caller narrow the date range.
  if ((rows?.length ?? 0) >= LIMIT) {
    throw new Error(
      'Too many events in that date range to resolve the target safely — narrow fromIso/toIso (for example to the specific day or week) and retry.',
    );
  }
  const account = opts.account ? await requireConnectedAccount(userId, opts.account) : null;
  const matches: ResolvedEventTarget[] = [];
  for (const row of rows || []) {
    if (account && row.accountId !== account.accountId) continue;
    if (opts.calendarId && row.providerCalendarId !== opts.calendarId) continue;
    const rowTitle = String(row.title || '')
      .trim()
      .toLowerCase();
    const ok = opts.titleMatch === 'contains' ? rowTitle.includes(needle) : rowTitle === needle;
    if (!ok) continue;
    matches.push({
      accountId: row.accountId,
      calendarId: row.providerCalendarId,
      eventId: row.providerEventId,
      masterEventId: row.masterEventId,
      title: row.title,
      startAt: row.startAt,
    });
  }
  // Soonest-first. Collapse recurring instances of one series to a single
  // representative only for series-level operations; instance-level ops keep
  // each occurrence so a recurring match disambiguates instead of silently
  // hitting the earliest one.
  matches.sort((a, b) => (a.startAt || 0) - (b.startAt || 0));
  const seen = new Set<string>();
  const distinct: ResolvedEventTarget[] = [];
  for (const m of matches) {
    const key = opts.collapseSeries
      ? `${m.accountId}:${m.calendarId}:${m.masterEventId || m.eventId}`
      : `${m.accountId}:${m.calendarId}:${m.eventId}`;
    if (seen.has(key)) continue;
    seen.add(key);
    distinct.push(m);
  }
  return distinct;
}

// Turns the resolver result into the agent's next move: an exact target to act
// on, or a disambiguation payload it can hand to ask_user. `resolve` throws a
// clear, actionable message when nothing matches.
async function resolveSingleTarget(
  userId: string,
  args: { account?: string; calendarId?: string; eventId?: string; title?: string },
  titleMatch: 'exact' | 'contains',
  parseIso: (value: string, field: string) => number,
  window: { fromIso?: string; toIso?: string },
  // Only a deliberate series operation (e.g. deleteSeries) may collapse a
  // recurring match; instance ops disambiguate among occurrences instead.
  seriesOperation: boolean,
): Promise<
  | { kind: 'target'; target: ResolvedEventTarget; resolvedBy: 'id' | 'title' }
  | { kind: 'disambiguate'; candidates: ResolvedEventTarget[] }
> {
  if (args.eventId) {
    if (!args.account || !args.calendarId) {
      throw new Error('account and calendarId are required when you pass an exact eventId.');
    }
    const account = await requireConnectedAccount(userId, args.account);
    return {
      kind: 'target',
      resolvedBy: 'id',
      target: {
        accountId: account.accountId,
        calendarId: args.calendarId,
        eventId: args.eventId,
        title: '',
        startAt: 0,
      },
    };
  }
  if (!args.title?.trim()) {
    throw new Error('Provide either an exact eventId (with account + calendarId) or a title to match.');
  }
  const from = window.fromIso ? parseIso(window.fromIso, 'fromIso') : Date.now() - 30 * DAY_MS;
  const to = window.toIso ? parseIso(window.toIso, 'toIso') : Date.now() + 365 * DAY_MS;
  const matches = await resolveEventsByTitle(userId, {
    title: args.title,
    titleMatch,
    account: args.account,
    calendarId: args.calendarId,
    from,
    to,
    collapseSeries: seriesOperation,
  });
  if (matches.length === 0) {
    throw new Error(
      `No event matching "${args.title}" between the given dates. Widen fromIso/toIso, or run calendar_sync_now if it should exist.`,
    );
  }
  if (matches.length > 1) return { kind: 'disambiguate', candidates: matches.slice(0, 10) };
  return { kind: 'target', resolvedBy: 'title', target: matches[0] };
}

/** Several events match a title: ask the user, and do not report a failure. */
export function needsEventChoice(candidates: unknown[]) {
  return {
    status: 'needs_input' as const,
    needsDisambiguation: true,
    question: 'Several events match. Ask the user which one they mean, then call again with its eventId.',
    candidates,
  };
}

export const calendarUpdateEvent = defineTool({
  name: 'calendar_update_event',
  description:
    'Update fields of an existing event (title, times, location, description, attendees, recurrence). Send only the fields that change. For an all-day event, pass date-only startIso/endIso ("2026-09-26") with an exclusive end. An empty recurrence array is ignored; pass clearRecurrence: true to stop a series from repeating. Identify the event by exact eventId (with account + calendarId), OR by title to have the tool find it — when a title matches several events it returns candidates to disambiguate instead of guessing. For a recurring series pass the master event id to change every occurrence, or an instance id to change just that one. Undoable. notifyParticipants emails attendees about the change — confirm with the user first.',
  category: 'calendar',
  risk: 'reach_person',
  mutating: true,
  input: z.object({
    account: z.string().optional(),
    calendarId: z.string().optional(),
    eventId: z.string().optional(),
    matchTitle: z.string().optional().describe('Resolve the target event by title when eventId is unknown.'),
    titleMatch: z.enum(['exact', 'contains']).default('contains'),
    fromIso: z.string().optional(),
    toIso: z.string().optional(),
    title: z.string().optional(),
    startIso: z.string().optional(),
    endIso: z.string().optional(),
    allDay: z.boolean().optional(),
    description: z.string().optional(),
    location: z.string().optional(),
    attendees: z.array(participantSchema).optional(),
    recurrence: z.array(z.string()).optional(),
    clearRecurrence: z.boolean().optional().describe('True stops a repeating series ("Never").'),
    busy: z.boolean().optional(),
    notifyParticipants: z.boolean().default(false),
  }),
  output: z.object({
    // Absent when the tool needs input: a question is not a failure.
    ok: z.boolean().optional(),
    status: z.literal('needs_input').optional(),
    question: z.string().optional(),
    operationId: z.string().optional(),
    resolvedBy: z.enum(['id', 'title']).optional(),
    needsDisambiguation: z.boolean().optional(),
    candidates: z.array(z.any()).optional(),
  }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const parseIso = makeParseIso(ctx.userTimezone);
    const resolved = await resolveSingleTarget(
      userId,
      { account: args.account, calendarId: args.calendarId, eventId: args.eventId, title: args.matchTitle },
      args.titleMatch,
      parseIso,
      { fromIso: args.fromIso, toIso: args.toIso },
      // Title-based update targets a single occurrence; whole-series edits pass
      // the master eventId directly (which skips title resolution).
      false,
    );
    if (resolved.kind === 'disambiguate') {
      return needsEventChoice(resolved.candidates);
    }
    const result = await updateCalendarEvent({
      userId,
      accountId: resolved.target.accountId,
      calendarId: resolved.target.calendarId,
      eventId: resolved.target.eventId,
      notifyParticipants: args.notifyParticipants,
      timezone: ctx.userTimezone,
      patch: {
        title: args.title,
        startAt: args.startIso ? parseIso(args.startIso, 'startIso') : undefined,
        endAt: args.endIso ? parseIso(args.endIso, 'endIso') : undefined,
        allDay: args.allDay,
        description: args.description,
        location: args.location,
        participants: args.attendees,
        recurrence: args.recurrence,
        clearRecurrence: args.clearRecurrence,
        busy: args.busy,
      },
    });
    return { ok: true, operationId: result.operationId, resolvedBy: resolved.resolvedBy };
  },
});

export const calendarDeleteEvent = defineTool({
  name: 'calendar_delete_event',
  description:
    'Delete an event. Identify it by exact eventId (with account + calendarId), OR by matchTitle to have the tool find the closest match — when a title matches several events it returns candidates to disambiguate instead of guessing. If deleteSeries is true and the resolved event is a recurring instance, the whole series is deleted. Undoable — undo recreates the event. notifyParticipants emails attendees a cancellation — confirm with the user first.',
  category: 'calendar',
  risk: 'reach_person',
  mutating: true,
  input: z.object({
    account: z.string().optional(),
    calendarId: z.string().optional(),
    eventId: z.string().optional(),
    matchTitle: z.string().optional().describe('Resolve the target event by title when eventId is unknown.'),
    titleMatch: z.enum(['exact', 'contains']).default('contains'),
    fromIso: z.string().optional(),
    toIso: z.string().optional(),
    notifyParticipants: z.boolean().default(false),
    deleteSeries: z.boolean().default(false),
  }),
  output: z.object({
    // Absent when the tool needs input: a question is not a failure.
    ok: z.boolean().optional(),
    status: z.literal('needs_input').optional(),
    question: z.string().optional(),
    operationId: z.string().optional(),
    resolvedBy: z.enum(['id', 'title']).optional(),
    deletedTitle: z.string().optional(),
    needsDisambiguation: z.boolean().optional(),
    candidates: z.array(z.any()).optional(),
  }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const parseIso = makeParseIso(ctx.userTimezone);
    const resolved = await resolveSingleTarget(
      userId,
      { account: args.account, calendarId: args.calendarId, eventId: args.eventId, title: args.matchTitle },
      args.titleMatch,
      parseIso,
      { fromIso: args.fromIso, toIso: args.toIso },
      // Collapsing occurrences is only safe when the whole series is going.
      args.deleteSeries,
    );
    if (resolved.kind === 'disambiguate') {
      return needsEventChoice(resolved.candidates);
    }
    const result = await deleteCalendarEvent({
      userId,
      accountId: resolved.target.accountId,
      calendarId: resolved.target.calendarId,
      eventId: resolved.target.eventId,
      notifyParticipants: args.notifyParticipants,
      deleteSeries: args.deleteSeries,
    });
    return {
      ok: true,
      operationId: result.operationId,
      resolvedBy: resolved.resolvedBy,
      deletedTitle: resolved.target.title || undefined,
    };
  },
});

export const calendarDeleteRecurringSeries = defineTool({
  name: 'calendar_delete_recurring_series',
  description:
    'Delete one or more recurring calendar series. Use eventId when available; otherwise pass a title and optional account/calendar/window filters. This resolves expanded recurring instances to their master series id before deleting.',
  category: 'calendar',
  risk: 'reach_person',
  mutating: true,
  input: z.object({
    account: z.string().optional(),
    calendarId: z.string().optional(),
    eventId: z.string().optional(),
    title: z.string().optional(),
    titleMatch: z.enum(['exact', 'contains']).default('exact'),
    fromIso: z.string().optional(),
    toIso: z.string().optional(),
    notifyParticipants: z.boolean().default(false),
  }),
  output: z.object({
    ok: z.boolean(),
    deleted: z.number(),
    targets: z.array(z.any()),
    errors: z.array(z.string()),
  }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const parseIso = makeParseIso(ctx.userTimezone);
    const targets = new Map<
      string,
      { accountId: string; calendarId: string; eventId: string; title?: string }
    >();

    if (args.eventId) {
      if (!args.account || !args.calendarId) {
        throw new Error('account and calendarId are required when deleting a series by eventId.');
      }
      const account = await requireConnectedAccount(userId, args.account);
      targets.set(`${account.accountId}:${args.calendarId}:${args.eventId}`, {
        accountId: account.accountId,
        calendarId: args.calendarId,
        eventId: args.eventId,
      });
    } else {
      const titleNeedle = args.title?.trim().toLowerCase();
      if (!titleNeedle) throw new Error('Provide eventId or title.');
      const from = args.fromIso ? parseIso(args.fromIso, 'fromIso') : Date.now() - 370 * DAY_MS;
      const to = args.toIso ? parseIso(args.toIso, 'toIso') : Date.now() + 730 * DAY_MS;
      const rows = await convexQuery<any[]>(calendarApi.listEvents, {
        userId,
        startAt: from,
        endAt: to,
        limit: 2000,
      });
      const account = args.account ? await requireConnectedAccount(userId, args.account) : null;
      for (const row of rows || []) {
        if (account && row.accountId !== account.accountId) continue;
        if (args.calendarId && row.providerCalendarId !== args.calendarId) continue;
        const rowTitle = String(row.title || '')
          .trim()
          .toLowerCase();
        const matches =
          args.titleMatch === 'contains' ? rowTitle.includes(titleNeedle) : rowTitle === titleNeedle;
        if (!matches) continue;
        const eventId = row.masterEventId || row.providerEventId;
        targets.set(`${row.accountId}:${row.providerCalendarId}:${eventId}`, {
          accountId: row.accountId,
          calendarId: row.providerCalendarId,
          eventId,
          title: row.title,
        });
      }
    }

    const deletedTargets: any[] = [];
    const errors: string[] = [];
    for (const target of targets.values()) {
      try {
        const result = await deleteCalendarEvent({
          userId,
          accountId: target.accountId,
          calendarId: target.calendarId,
          eventId: target.eventId,
          deleteSeries: true,
          notifyParticipants: args.notifyParticipants,
        });
        deletedTargets.push({ ...target, operationId: result.operationId });
      } catch (err: any) {
        errors.push(`${target.title || target.eventId}: ${err?.message || 'delete failed'}`);
      }
    }

    return { ok: errors.length === 0, deleted: deletedTargets.length, targets: deletedTargets, errors };
  },
});

export const calendarUnsubscribeCalendar = defineTool({
  name: 'calendar_unsubscribe_calendar',
  description:
    'Unsubscribe from or remove a synced provider calendar. Pass either calendarId or an exact calendar name. If the provider refuses deletion, fallbackToHide hides it locally and stops it from appearing in the merged calendar view.',
  category: 'calendar',
  risk: 'destructive',
  mutating: true,
  input: z.object({
    account: z.string(),
    calendarId: z.string().optional(),
    name: z.string().optional(),
    fallbackToHide: z.boolean().default(true),
  }),
  output: z.object({
    ok: z.boolean(),
    accountId: z.string(),
    calendarId: z.string(),
    name: z.string().optional(),
    providerUnsubscribed: z.boolean(),
    hiddenLocally: z.boolean(),
    providerError: z.string().optional(),
  }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const account = await requireConnectedAccount(userId, args.account);
    const calendars = await convexQuery<any[]>(calendarApi.listCalendars, { userId });
    const nameNeedle = args.name?.trim().toLowerCase();
    const matches = (calendars || []).filter((cal) => {
      if (cal.accountId !== account.accountId) return false;
      if (args.calendarId) return cal.providerCalendarId === args.calendarId;
      return nameNeedle
        ? String(cal.name || '')
            .trim()
            .toLowerCase() === nameNeedle
        : false;
    });
    if (!args.calendarId && !nameNeedle) throw new Error('Provide calendarId or name.');
    if (!matches.length) {
      throw new Error(
        `Calendar not found under ${account.email}. Use calendar_list_calendars to inspect available calendars.`,
      );
    }
    if (matches.length > 1) {
      throw new Error(
        `Multiple calendars matched "${args.name || args.calendarId}". Pass calendarId to disambiguate.`,
      );
    }
    const calendar = matches[0];
    const result = await unsubscribeCalendar({
      userId,
      accountId: account.accountId,
      calendarId: calendar.providerCalendarId,
      fallbackToHide: args.fallbackToHide,
    });
    return { ...result, name: calendar.name };
  },
});

export const calendarRsvpEvent = defineTool({
  name: 'calendar_rsvp_event',
  description:
    'RSVP to an event invitation (yes/no/maybe). This notifies the organizer — confirm with the user before responding on their behalf. Not undoable (the organizer already saw it), but it can be re-sent with a different status.',
  category: 'calendar',
  risk: 'reach_person',
  mutating: true,
  input: z.object({
    account: z.string(),
    calendarId: z.string(),
    eventId: z.string(),
    status: z.enum(['yes', 'no', 'maybe']),
    expectedStartAt: z
      .number()
      .optional()
      .describe('The start time (ms) that the user saw. The answer is refused when the event moved since.'),
  }),
  output: z.object({ ok: z.boolean(), operationId: z.string() }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    const result = await rsvpCalendarEvent({
      userId,
      accountId: args.account,
      calendarId: args.calendarId,
      eventId: args.eventId,
      status: args.status,
      expectedStartAt: args.expectedStartAt,
    });
    return { ok: true, operationId: result.operationId };
  },
});

export const calendarGetPrimary = defineTool({
  name: 'calendar_get_primary',
  description: 'Resolve the primary writable calendar id for an account.',
  category: 'calendar',
  mutating: false,
  input: z.object({ account: z.string() }),
  output: z.object({ calendarId: z.string() }),
  async handler(args, ctx) {
    const userId = requireUserId(ctx.userId);
    return { calendarId: await getPrimaryCalendarId(userId, args.account) };
  },
});

async function busyWindows(
  userId: string,
  from: number,
  to: number,
  accountIds?: string[],
): Promise<Array<[number, number]>> {
  const rows = await convexQuery<any[]>(calendarApi.listEvents, {
    userId,
    startAt: from,
    endAt: to,
    limit: 2000,
  });
  const filter = accountIds?.length ? new Set(accountIds) : null;
  const windows = (rows || [])
    .filter((row) => !filter || filter.has(row.accountId))
    .filter((row) => row.busy !== false && row.status !== 'cancelled')
    .map((row) => [Math.max(row.startAt, from), Math.min(row.endAt, to)] as [number, number])
    .filter(([start, end]) => end > start)
    .sort((a, b) => a[0] - b[0]);
  // Merge overlaps so callers get disjoint busy spans.
  const merged: Array<[number, number]> = [];
  for (const window of windows) {
    const last = merged[merged.length - 1];
    if (last && window[0] <= last[1]) last[1] = Math.max(last[1], window[1]);
    else merged.push([...window] as [number, number]);
  }
  return merged;
}

function toToolEvent(row: any, options?: { detail?: boolean }) {
  const detail = Boolean(options?.detail);
  const participants = Array.isArray(row.participants) ? row.participants : [];
  const conference = row.conferencing;
  return {
    eventId: row.providerEventId,
    accountId: row.accountId,
    calendarId: row.providerCalendarId,
    title: row.title,
    description: detail ? row.description : truncateText(row.description, 500),
    location: row.location,
    status: row.status,
    busy: row.busy,
    readOnly: row.readOnly,
    startIso: new Date(row.startAt).toISOString(),
    endIso: new Date(row.endAt).toISOString(),
    allDay: row.allDay,
    masterEventId: row.masterEventId,
    recurrence: row.recurrence,
    participants: detail ? participants : participants.slice(0, 8),
    participantCount: participants.length || undefined,
    organizer: row.organizer,
    conferencing: detail || !conference ? conference : { available: true },
    htmlLink: row.htmlLink,
  };
}

function truncateText(value: unknown, max: number) {
  const text = typeof value === 'string' ? value.trim() : '';
  if (!text || text.length <= max) return text || undefined;
  return `${safeSlice(text, 0, max)}...`;
}
