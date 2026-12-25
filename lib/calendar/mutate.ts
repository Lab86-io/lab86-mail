import { recordOperation, registerUndoExecutor } from '@/lib/ai/operations';
import { beforeWrite, stopIfAborted, ToolFailedBeforeWrite } from '@/lib/ai/tool-errors';
import { api, convexMutation, convexQuery } from '@/lib/hosted/convex';
import { requireNylas } from '@/lib/nylas/client';
import { type NylasAccountRow, requireConnectedAccount } from '@/lib/nylas/provider';
import {
  describeNylasError,
  isNylasResponseParseError,
  nylasErrorStatus,
  withNylasRetry,
} from '@/lib/nylas/retry';
import { safeExternalUrl } from '@/lib/shared/url';
import { normalizeAllDayRange } from './all-day';
import { type EventInputRow, maybeKickCalendarSync, toEventInput } from './sync';

const calendarApi = api.calendarData;
const CREATE_REQUEST_ID_KEY = 'lab86CreateRequestId';
const DEFAULT_CALENDAR_WRITE_TIMEOUT_SECONDS = 20;

// Calendar writes go provider-first (Nylas), then mirror into Convex so the
// surface updates without waiting for the webhook echo. Every mutation
// records an aiOperation with a declarative inverse for undo.

export interface CreateEventInput {
  userId: string;
  accountId: string;
  calendarId?: string;
  title: string;
  startAt: number;
  endAt: number;
  allDay?: boolean;
  description?: string;
  location?: string;
  conferencing?: 'google_meet';
  participants?: Array<{ email: string; name?: string }>;
  recurrence?: string[];
  busy?: boolean;
  // IANA timezone the naive start/end were interpreted in. Google rejects /
  // mis-places timed events without it, so it's stamped on the Nylas `when`.
  timezone?: string;
  // Whether the provider emails participants. Callers must confirm with the
  // user before passing participants at all (spec: outward-facing confirms).
  notifyParticipants?: boolean;
  // Ends an agent tool call. The create stops before the provider call when it fired.
  signal?: AbortSignal;
}

export interface UpdateEventPatch {
  title?: string;
  startAt?: number;
  endAt?: number;
  allDay?: boolean;
  description?: string;
  location?: string;
  participants?: Array<{ email: string; name?: string }>;
  busy?: boolean;
  // A non-empty rule replaces the series rule. An empty array is ignored: old
  // clients send one on every edit, and it would turn a series into one event.
  recurrence?: string[];
  // The only way to stop a series from repeating ("Never").
  clearRecurrence?: boolean;
}

export interface UnsubscribeCalendarInput {
  userId: string;
  accountId: string;
  calendarId: string;
  fallbackToHide?: boolean;
}

/** The account and a calendar it can write to. Only reads, so a failure here wrote nothing. */
async function resolveCreateTarget(input: CreateEventInput) {
  const account = await getAccount(input.userId, input.accountId);
  const accountId = account.accountId;
  if (input.conferencing === 'google_meet' && account.provider !== 'google') {
    throw new Error('Google Meet requires a connected Google calendar. Choose a Google account.');
  }
  // Resolve to a calendar this account can actually WRITE to. A requested
  // calendar is honored only if it belongs to this account AND is not read-only
  // — agents frequently pass a read-only/subscribed calendar id (holidays,
  // shared, birthdays) from calendar_list_events, and the provider answers with
  // an opaque "Bad Request". Otherwise fall back to the account's primary
  // writable calendar. This is the "some calendars work, some don't" bug.
  let calendarId = input.calendarId;
  if (calendarId) {
    const calendars = await convexQuery<any[]>(calendarApi.listCalendars, { userId: input.userId });
    const target = (calendars || []).find(
      (cal) => cal.accountId === accountId && cal.providerCalendarId === calendarId,
    );
    if (!target || target.readOnly) {
      calendarId = await getPrimaryCalendarId(input.userId, accountId);
    }
  } else {
    calendarId = await getPrimaryCalendarId(input.userId, accountId);
  }
  return { account, accountId, calendarId };
}

export async function createCalendarEvent(input: CreateEventInput) {
  const { account, accountId, calendarId } = await beforeWrite(() => resolveCreateTarget(input));

  let created: any;
  const createRequestId = newCreateRequestId();
  const requestBody = {
    title: input.title,
    description: input.description,
    location: input.location,
    ...(input.conferencing === 'google_meet'
      ? { conferencing: { provider: 'Google Meet', autocreate: {} } }
      : {}),
    busy: input.busy ?? true,
    when: toNylasWhen(input.startAt, input.endAt, input.allDay, input.timezone, input.timezone),
    participants: input.participants?.map((p) => ({ email: p.email, name: p.name })),
    recurrence: input.recurrence,
    metadata: {
      [CREATE_REQUEST_ID_KEY]: createRequestId,
      lab86CreatedBy: 'lab86-mail',
    },
  } as any;
  // The agent tool limit may have passed during the reads above.
  stopIfAborted(input.signal);
  try {
    const response = await requireNylas().events.create({
      identifier: account.grantId,
      requestBody,
      queryParams: {
        calendarId,
        notifyParticipants: input.notifyParticipants ?? Boolean(input.participants?.length),
      } as any,
      overrides: calendarWriteOverrides(),
    });
    created = response.data as any;
  } catch (err: any) {
    if (isAmbiguousCreateError(err)) {
      const recovered = await recoverCreatedEventByMetadata(account.grantId, calendarId, createRequestId);
      if (recovered) {
        console.warn(
          `[calendar] recovered created event after ambiguous response account=${accountId} provider=${account.provider} calendar=${calendarId} event=${recovered.id}`,
        );
        created = recovered;
      }
    }
    if (!created) {
      const providerError = describeNylasError(err);
      console.error(
        `[calendar] create failed account=${accountId} provider=${account.provider} calendar=${calendarId}: ${providerError}`,
      );
      const message = `Couldn't create the event on ${account.email || accountId} (${providerError}). The calendar may be read-only, or the account may need reconnecting.`;
      // A clear refusal from the provider proves that no event exists.
      if (!isAmbiguousCreateError(err))
        throw new ToolFailedBeforeWrite(message, {
          code: `nylas_${nylasErrorStatus(err)}`,
          errorClass: 'provider',
        });
      throw new Error(message);
    }
  }
  if (!created?.id) {
    throw new Error(
      `Couldn't create the event on ${account.email || accountId}: provider returned no event id.`,
    );
  }
  const row = toEventInput(created, calendarId);
  if (row) await upsertMirror(account, [row]);

  const operationId = await recordOperation({
    userId: input.userId,
    tool: 'calendar_create_event',
    surface: 'calendar',
    summary: `Created "${input.title}" on ${new Date(input.startAt).toLocaleString()}`,
    target: { kind: 'calendarEvent', id: created.id, accountId, calendarId },
    inverse: {
      kind: 'calendar.delete_event',
      payload: { accountId, calendarId, eventId: created.id },
    },
  });
  kickSyncAfterMutation(account);
  const conferenceUrl = safeExternalUrl(created.conferencing?.details?.url || '') || undefined;
  return {
    eventId: created.id as string,
    calendarId,
    operationId,
    htmlLink: row?.htmlLink,
    ...(conferenceUrl ? { conferenceUrl } : {}),
    ...(input.conferencing && !conferenceUrl ? { conferencingPending: true } : {}),
  };
}

async function recoverCreatedEventByMetadata(grantId: string, calendarId: string, requestId: string) {
  for (const delayMs of [500, 1500, 3000]) {
    await sleep(delayMs);
    try {
      const page = await withNylasRetry(
        () =>
          requireNylas().events.list({
            identifier: grantId,
            queryParams: {
              calendarId,
              metadataPair: { [CREATE_REQUEST_ID_KEY]: requestId },
              limit: 10,
            } as any,
            overrides: calendarWriteOverrides(),
          }),
        1,
      );
      const match = (page.data || []).find(
        (event: any) => event?.metadata?.[CREATE_REQUEST_ID_KEY] === requestId,
      );
      if (match) return match;
    } catch (err: any) {
      console.warn(`[calendar] create recovery lookup failed: ${describeNylasError(err)}`);
    }
  }
  return null;
}

function isAmbiguousCreateError(err: any): boolean {
  const status = nylasErrorStatus(err);
  return isNylasResponseParseError(err) || status === undefined || status >= 500;
}

function calendarWriteOverrides() {
  const timeout = Number(process.env.NYLAS_CALENDAR_WRITE_TIMEOUT_SECONDS);
  return {
    timeout: Number.isFinite(timeout) && timeout > 0 ? timeout : DEFAULT_CALENDAR_WRITE_TIMEOUT_SECONDS,
  };
}

function newCreateRequestId() {
  return (
    globalThis.crypto?.randomUUID?.().replaceAll('-', '') ||
    `cal_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 10)}`
  );
}

function sleep(ms: number) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function calendarMutationError(account: NylasAccountRow, err: any, action: string) {
  const providerError = describeNylasError(err);
  return new Error(
    `Couldn't ${action} on ${account.email || account.accountId} (${providerError}). The account may need reconnecting, or the provider may be temporarily unavailable.`,
  );
}

export async function updateCalendarEvent(input: {
  userId: string;
  accountId: string;
  calendarId: string;
  eventId: string;
  patch: UpdateEventPatch;
  notifyParticipants?: boolean;
  // The user's IANA zone. A timed write keeps the event's own zone when it is
  // known, and all-day dates are read in this zone.
  timezone?: string;
}) {
  const account = await getAccount(input.userId, input.accountId);
  const accountId = account.accountId;
  const mirrored = await getMirrorEvent(input.userId, accountId, input.eventId, input.calendarId);
  // Sync stores only the expanded instances of a series, not the master. With
  // no mirror row the target can be a master, so read it from the provider:
  // its rule goes back with the edit, and undo can restore it.
  const master = mirrored ? null : await findProviderEvent(account, input.calendarId, input.eventId);
  const previous = mirrored ?? (master ? toEventInput(master, input.calendarId) : null);
  const seriesRule = Array.isArray(master?.recurrence) ? (master.recurrence as string[]) : [];
  const requestBody: Record<string, unknown> = {};
  if (input.patch.title !== undefined) requestBody.title = input.patch.title;
  if (input.patch.description !== undefined) requestBody.description = input.patch.description;
  if (input.patch.location !== undefined) requestBody.location = input.patch.location;
  if (input.patch.busy !== undefined) requestBody.busy = input.patch.busy;
  if (input.patch.clearRecurrence) requestBody.recurrence = [];
  else if (input.patch.recurrence?.length) requestBody.recurrence = input.patch.recurrence;
  else if (seriesRule.length) requestBody.recurrence = seriesRule;
  if (input.patch.participants !== undefined) {
    requestBody.participants = input.patch.participants.map((p) => ({ email: p.email, name: p.name }));
  }
  if (
    input.patch.startAt !== undefined ||
    input.patch.endAt !== undefined ||
    (input.patch.allDay !== undefined && input.patch.allDay !== Boolean(previous?.allDay))
  ) {
    const startAt = input.patch.startAt ?? previous?.startAt;
    const endAt = input.patch.endAt ?? previous?.endAt;
    if (!startAt || !endAt) throw new Error('Event times unknown; sync the calendar first.');
    requestBody.when = toNylasWhen(
      startAt,
      endAt,
      input.patch.allDay ?? previous?.allDay,
      previous?.startTimezone || input.timezone,
      input.timezone,
    );
  }
  let response: any;
  try {
    response = await withNylasRetry(
      () =>
        requireNylas().events.update({
          identifier: account.grantId,
          eventId: input.eventId,
          requestBody: requestBody as any,
          queryParams: {
            calendarId: input.calendarId,
            notifyParticipants: input.notifyParticipants ?? false,
          } as any,
          overrides: calendarWriteOverrides(),
        }),
      input.notifyParticipants ? 0 : 1,
    );
  } catch (err: any) {
    throw calendarMutationError(account, err, 'update the event');
  }
  const updated = toEventInput(response.data as any, input.calendarId);
  if (updated) await upsertMirror(account, [updated]);

  const summaryBits = Object.keys(input.patch).join(', ');
  const operationId = await recordOperation({
    userId: input.userId,
    tool: 'calendar_update_event',
    surface: 'calendar',
    summary: `Updated ${summaryBits} of "${updated?.title || previous?.title || input.eventId}"`,
    target: {
      kind: 'calendarEvent',
      id: input.eventId,
      accountId,
      calendarId: input.calendarId,
    },
    inverse: previous
      ? {
          kind: 'calendar.restore_event',
          payload: {
            accountId,
            calendarId: input.calendarId,
            eventId: input.eventId,
            fields: {
              title: previous.title,
              description: previous.description,
              location: previous.location,
              busy: previous.busy,
              startAt: previous.startAt,
              endAt: previous.endAt,
              allDay: previous.allDay,
              startTimezone: previous.startTimezone,
              participants: previous.participants,
              recurrence: previous.recurrence,
            },
          },
        }
      : undefined,
  });
  kickSyncAfterMutation(account);
  return { ok: true, operationId };
}

async function findProviderEvent(account: NylasAccountRow, calendarId: string, eventId: string) {
  try {
    const response = await withNylasRetry(
      () =>
        requireNylas().events.find({
          identifier: account.grantId,
          eventId,
          queryParams: { calendarId } as any,
          overrides: calendarWriteOverrides(),
        }),
      1,
    );
    return (response?.data as any) ?? null;
  } catch (err: any) {
    // The edit can still go through without the master; it then sends no rule.
    console.warn(`[calendar] master lookup failed event=${eventId}: ${describeNylasError(err)}`);
    return null;
  }
}

export async function deleteCalendarEvent(input: {
  userId: string;
  accountId: string;
  calendarId: string;
  eventId: string;
  notifyParticipants?: boolean;
  deleteSeries?: boolean;
}) {
  const account = await getAccount(input.userId, input.accountId);
  const accountId = account.accountId;
  const previous = await getMirrorEvent(input.userId, accountId, input.eventId, input.calendarId);
  const eventId = input.deleteSeries && previous?.masterEventId ? previous.masterEventId : input.eventId;
  const previousTarget =
    eventId === input.eventId
      ? previous
      : await getMirrorEvent(input.userId, accountId, eventId, input.calendarId);
  try {
    await withNylasRetry(
      () =>
        requireNylas().events.destroy({
          identifier: account.grantId,
          eventId,
          queryParams: {
            calendarId: input.calendarId,
            notifyParticipants: input.notifyParticipants ?? false,
          } as any,
          overrides: calendarWriteOverrides(),
        }),
      input.notifyParticipants ? 0 : 1,
    );
  } catch (err: any) {
    if (nylasErrorStatus(err) !== 404 && nylasErrorStatus(err) !== 410) {
      throw calendarMutationError(account, err, 'delete the event');
    }
  }
  await convexMutation(calendarApi.deleteEvent, {
    userId: input.userId,
    accountId,
    providerCalendarId: input.calendarId,
    providerEventId: eventId,
    includeInstances: true,
  });
  const inverseSource = previousTarget || previous;

  const operationId = await recordOperation({
    userId: input.userId,
    tool: 'calendar_delete_event',
    surface: 'calendar',
    summary: `Deleted "${previousTarget?.title || previous?.title || eventId}"`,
    target: {
      kind: 'calendarEvent',
      id: eventId,
      accountId,
      calendarId: input.calendarId,
    },
    // Recreation mints a new provider id, but restores the substance.
    inverse: inverseSource
      ? {
          kind: 'calendar.recreate_event',
          payload: {
            accountId,
            calendarId: input.calendarId,
            fields: {
              title: inverseSource.title,
              description: inverseSource.description,
              location: inverseSource.location,
              busy: inverseSource.busy,
              startAt: inverseSource.startAt,
              endAt: inverseSource.endAt,
              allDay: inverseSource.allDay,
              startTimezone: inverseSource.startTimezone,
              participants: inverseSource.participants,
              recurrence: inverseSource.recurrence,
            },
          },
        }
      : undefined,
  });
  kickSyncAfterMutation(account);
  return { ok: true, operationId };
}

export async function unsubscribeCalendar(input: UnsubscribeCalendarInput) {
  const account = await getAccount(input.userId, input.accountId);
  const accountId = account.accountId;
  let providerUnsubscribed = false;
  let providerError: string | undefined;
  try {
    await withNylasRetry(
      () =>
        requireNylas().calendars.destroy({
          identifier: account.grantId,
          calendarId: input.calendarId,
          overrides: calendarWriteOverrides(),
        }),
      1,
    );
    providerUnsubscribed = true;
  } catch (err: any) {
    const status = nylasErrorStatus(err);
    if (status === 404 || status === 410) {
      // Provider already has no such calendar — the desired terminal state is
      // reached, so treat it as a successful unsubscribe (matches the event
      // delete path, which also suppresses 404/410).
      providerUnsubscribed = true;
    } else {
      providerError = describeNylasError(err, 'Provider calendar delete/unsubscribe failed.');
      if (!input.fallbackToHide) throw calendarMutationError(account, err, 'delete/unsubscribe the calendar');
    }
  }

  if (providerUnsubscribed) {
    await convexMutation(calendarApi.removeCalendar, {
      userId: input.userId,
      accountId,
      providerCalendarId: input.calendarId,
    });
  } else {
    await convexMutation(calendarApi.setCalendarHiddenInternal, {
      userId: input.userId,
      accountId,
      providerCalendarId: input.calendarId,
      hidden: true,
    });
  }

  return {
    ok: true,
    accountId,
    calendarId: input.calendarId,
    providerUnsubscribed,
    hiddenLocally: !providerUnsubscribed,
    providerError,
  };
}

export async function rsvpCalendarEvent(input: {
  userId: string;
  accountId: string;
  calendarId: string;
  eventId: string;
  status: 'yes' | 'no' | 'maybe';
  /** The start that the user saw when they answered. */
  expectedStartAt?: number;
}) {
  const account = await getAccount(input.userId, input.accountId);
  const accountId = account.accountId;
  const previous = await getMirrorEvent(input.userId, accountId, input.eventId, input.calendarId);
  // The organizer gets the answer at once, so an answer for the old time never goes out.
  if (input.expectedStartAt !== undefined) {
    if (previous?.startAt !== input.expectedStartAt) throw new Error(EVENT_CHANGED);
    await requireProviderStart(account, input.calendarId, input.eventId, input.expectedStartAt);
  }
  try {
    await withNylasRetry(
      () =>
        requireNylas().events.sendRsvp({
          identifier: account.grantId,
          eventId: input.eventId,
          requestBody: { status: input.status },
          queryParams: { calendarId: input.calendarId } as any,
          overrides: calendarWriteOverrides(),
        }),
      0,
    );
  } catch (err: any) {
    throw calendarMutationError(account, err, 'RSVP to the event');
  }
  const operationId = await recordOperation({
    userId: input.userId,
    tool: 'calendar_rsvp_event',
    surface: 'calendar',
    summary: `RSVP'd ${input.status} to "${previous?.title || input.eventId}"`,
    target: {
      kind: 'calendarEvent',
      id: input.eventId,
      accountId,
      calendarId: input.calendarId,
    },
    // No reliable previous-RSVP source; an RSVP change is re-doable but the
    // provider already notified the organizer, so we don't pretend to undo.
    inverse: undefined,
  });
  // Refresh the mirrored copy so the surface shows the new own-status.
  void syncEventIntoMirror(account, input.calendarId, input.eventId).catch(() => undefined);
  return { ok: true, operationId };
}

const EVENT_CHANGED = 'The event changed. Read it again, and then answer.';

/**
 * The mirror can be behind the provider, so the provider confirms the start.
 * Without that answer the RSVP stops: a failed read is an error, and nothing goes out.
 */
async function requireProviderStart(
  account: NylasAccountRow,
  calendarId: string,
  eventId: string,
  expectedStartAt: number,
) {
  let current: EventInputRow | null;
  try {
    current = await readProviderEvent(account, calendarId, eventId);
  } catch (err: any) {
    const { message } = calendarMutationError(account, err, 'read the time of the event');
    throw new ToolFailedBeforeWrite(`${message} No answer was sent.`, {
      code: `nylas_${nylasErrorStatus(err)}`,
      errorClass: 'provider',
      cause: err,
    });
  }
  if (current?.startAt === expectedStartAt) return;
  // The user reads the event again from the mirror, so the mirror gets the new time first.
  if (current) await upsertMirror(account, [current]).catch(() => undefined);
  throw new Error(EVENT_CHANGED);
}

// ---- undo executors -------------------------------------------------------

registerUndoExecutor('calendar.delete_event', async (payload, ctx) => {
  await deleteWithoutRecording(ctx.userId, payload.accountId, payload.calendarId, payload.eventId);
});

registerUndoExecutor('calendar.recreate_event', async (payload, ctx) => {
  const account = await getAccount(ctx.userId, payload.accountId);
  const fields = payload.fields || {};
  const createRequestId = newCreateRequestId();
  let created: any;
  try {
    const response = await requireNylas().events.create({
      identifier: account.grantId,
      requestBody: {
        title: fields.title,
        description: fields.description,
        location: fields.location,
        busy: fields.busy ?? true,
        when: toNylasWhen(fields.startAt, fields.endAt, fields.allDay, fields.startTimezone),
        participants: fields.participants,
        recurrence: fields.recurrence,
        metadata: {
          [CREATE_REQUEST_ID_KEY]: createRequestId,
          lab86CreatedBy: 'lab86-mail-undo',
        },
      } as any,
      queryParams: { calendarId: payload.calendarId, notifyParticipants: false } as any,
      overrides: calendarWriteOverrides(),
    });
    created = response.data as any;
  } catch (err: any) {
    if (isAmbiguousCreateError(err)) {
      created = await recoverCreatedEventByMetadata(account.grantId, payload.calendarId, createRequestId);
    }
    if (!created) throw err;
  }
  if (!created?.id) {
    throw new Error(
      `Couldn't recreate the event on ${account.email || account.accountId}: provider returned no event id.`,
    );
  }
  const row = toEventInput(created as any, payload.calendarId);
  if (row) await upsertMirror(account, [row]);
});

registerUndoExecutor('calendar.restore_event', async (payload, ctx) => {
  const account = await getAccount(ctx.userId, payload.accountId);
  const fields = payload.fields || {};
  const response = await withNylasRetry(
    () =>
      requireNylas().events.update({
        identifier: account.grantId,
        eventId: payload.eventId,
        requestBody: {
          title: fields.title,
          description: fields.description,
          location: fields.location,
          busy: fields.busy,
          when: toNylasWhen(fields.startAt, fields.endAt, fields.allDay, fields.startTimezone),
          participants: fields.participants,
          recurrence: fields.recurrence,
        } as any,
        queryParams: { calendarId: payload.calendarId, notifyParticipants: false } as any,
        overrides: calendarWriteOverrides(),
      }),
    1,
  );
  const row = toEventInput(response.data as any, payload.calendarId);
  if (row) await upsertMirror(account, [row]);
});

// ---- helpers ---------------------------------------------------------------

// The mirror write above shows the local copy at once. The forced sync then
// replaces it with the server copy (attendee status, provider ids for
// expanded instances) a few seconds later.
function kickSyncAfterMutation(account: NylasAccountRow) {
  maybeKickCalendarSync(account, { force: true, reason: 'post_mutation' });
}

async function deleteWithoutRecording(
  userId: string,
  accountId: string,
  calendarId: string,
  eventId: string,
) {
  const account = await getAccount(userId, accountId);
  const resolvedAccountId = account.accountId;
  try {
    await withNylasRetry(
      () =>
        requireNylas().events.destroy({
          identifier: account.grantId,
          eventId,
          queryParams: { calendarId, notifyParticipants: false } as any,
          overrides: calendarWriteOverrides(),
        }),
      1,
    );
  } catch (err: any) {
    if (nylasErrorStatus(err) !== 404 && nylasErrorStatus(err) !== 410) throw err;
  }
  await convexMutation(calendarApi.deleteEvent, {
    userId,
    accountId: resolvedAccountId,
    providerCalendarId: calendarId,
    providerEventId: eventId,
    includeInstances: true,
  });
}

/** The event as the provider has it now. Throws when the provider does not answer. */
async function readProviderEvent(account: NylasAccountRow, calendarId: string, eventId: string) {
  const response = await withNylasRetry(
    () =>
      requireNylas().events.find({
        identifier: account.grantId,
        eventId,
        queryParams: { calendarId } as any,
        overrides: calendarWriteOverrides(),
      }),
    1,
  );
  return response?.data ? toEventInput(response.data as any, calendarId) : null;
}

async function syncEventIntoMirror(account: NylasAccountRow, calendarId: string, eventId: string) {
  const row = await readProviderEvent(account, calendarId, eventId);
  if (row) await upsertMirror(account, [row]);
}

async function upsertMirror(account: NylasAccountRow, events: EventInputRow[]) {
  await convexMutation(calendarApi.upsertEventBatch, {
    userId: account.userId,
    accountId: account.accountId,
    grantId: account.grantId,
    provider: account.provider,
    events,
  });
}

export async function getPrimaryCalendarId(userId: string, accountId: string): Promise<string> {
  const calendars = await convexQuery<any[]>(calendarApi.listCalendars, { userId });
  const own = (calendars || []).filter((cal) => cal.accountId === accountId && !cal.readOnly);
  const primary = own.find((cal) => cal.isPrimary) || own[0];
  if (!primary) {
    throw new Error('No writable calendar synced for this account. Run calendar sync first.');
  }
  return primary.providerCalendarId;
}

async function getMirrorEvent(
  userId: string,
  accountId: string,
  eventId: string,
  providerCalendarId?: string,
) {
  return convexQuery<any | null>(calendarApi.getEventByProviderId, {
    userId,
    accountId,
    providerCalendarId,
    providerEventId: eventId,
  }).catch(() => null);
}

async function getAccount(userId: string, accountId: string): Promise<NylasAccountRow> {
  // Flexible resolution (accountId | grantId | email) with an actionable
  // error — the exact-id-only lookup was the main "no grant"/"not found"
  // source when the AI passed an email or a stale id.
  return requireConnectedAccount(userId, accountId);
}

// `timezone` is the zone stamped on a timed event: the event's own zone when it
// is known, else the user's. `userTimezone` reads all-day input.
export function toNylasWhen(
  startAt: number,
  endAt: number,
  allDay?: boolean,
  timezone?: string,
  userTimezone?: string,
) {
  if (allDay) {
    // Clients send date-only strings, which parse to local midnight in the
    // user's zone. Stored rows (undo) are already UTC-midnight dates.
    const range = normalizeAllDayRange(startAt, endAt, userTimezone || timezone);
    const startDate = new Date(range.startAt).toISOString().slice(0, 10);
    const endDate = new Date(range.endAt).toISOString().slice(0, 10);
    if (range.endAt - range.startAt <= 86_400_000) {
      return { date: startDate };
    }
    return { startDate, endDate };
  }
  // Google (via Nylas) needs the timezone alongside the unix seconds to place a
  // timed event correctly; without it events land in UTC / get rejected. UTC
  // is the last resort: a series placed in UTC moves by an hour at DST.
  const tz = timezone || userTimezone || 'UTC';
  return {
    startTime: Math.floor(startAt / 1000),
    endTime: Math.floor(endAt / 1000),
    startTimezone: tz,
    endTimezone: tz,
  };
}
