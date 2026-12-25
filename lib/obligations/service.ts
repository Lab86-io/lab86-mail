// The server side of the Needs you API routes (phase 1 S7):
//   POST /api/obligations/[id]         an ObligationAction
//   POST /api/obligations/[id]/draft   a prepared reply
//   POST /api/obligations/[id]/reply   send the reply in the thread
// The route files authenticate and give the dependencies; this module holds
// the rules, so the tests run them without a network.

import { z } from 'zod';
import type { JevCorrection } from '../jev/contract';
import type {
  ObligationActionResponse,
  ObligationDraftResponse,
  ObligationReplyResponse,
  ObligationView,
} from './contract';
import { NEWER_MAIL, NEWER_MAIL_TO_CLOSE } from './contract';

export class ObligationApiError extends Error {
  constructor(
    message: string,
    readonly status: number,
  ) {
    super(message);
    this.name = 'ObligationApiError';
  }
}

export interface ObligationCaller {
  userId: string;
  email?: string;
  name?: string;
}

/** What `api.obligations.get` gives for one row of the caller. */
export interface ObligationRecord {
  obligation: ObligationView;
  sourceMessageId: string | null;
  /** Calendar items: the calendar of the event, for the RSVP write. */
  calendarId?: string | null;
  /** An open reply: the conversation has a mail from another person that no check read yet. */
  newerMail?: boolean;
  undo: { until: number; pendingId: string | null } | null;
  draft: ObligationDraftResponse['draft'] | null;
}

/** The event that an RSVP answers, and the answer. */
export interface RsvpTarget {
  accountId: string;
  calendarId: string;
  eventId: string;
  response: 'yes' | 'no' | 'maybe';
}

/** The calendar write module, loaded only when an RSVP is sent. */
export const loadCalendarWrites = () => import('../calendar/mutate');

/** Sends an RSVP through the existing calendar path (lib/calendar/mutate.ts rsvpCalendarEvent). */
export async function sendCalendarRsvp(
  caller: ObligationCaller,
  target: RsvpTarget,
  load: () => Promise<
    Pick<Awaited<ReturnType<typeof loadCalendarWrites>>, 'rsvpCalendarEvent'>
  > = loadCalendarWrites,
) {
  const { rsvpCalendarEvent } = await load();
  await rsvpCalendarEvent({
    userId: caller.userId,
    accountId: target.accountId,
    calendarId: target.calendarId,
    eventId: target.eventId,
    status: target.response,
  });
}

type ActResult =
  | { ok: true; obligation: ObligationView; undoUntil?: number }
  | { ok: false; error: string; pendingId?: string };

export interface ReplyTarget {
  accountId: string;
  threadId: string;
  messageId?: string;
}

export interface ObligationServiceDependencies {
  /** LAB86_NEEDS_YOU for the caller. */
  flag(userId: string): boolean;
  get(userId: string, id: string): Promise<ObligationRecord | null>;
  act(input: {
    userId: string;
    id: string;
    action: 'done' | 'later' | 'not_mine' | 'undo' | 'rsvp';
    until?: number;
    correction?: JevCorrection;
    sendCancelled?: boolean;
    /** The mail that the user saw. The ledger closes nothing when the item has a newer one. */
    messageId?: string;
    /** Undo: the end of the Undo window of the change to take back. The ledger undoes no other change. */
    undoUntil?: number;
    /** `rsvp`: the revision of the event that was answered. The ledger closes no other revision. */
    sourceRevision?: string;
  }): Promise<ActResult>;
  recordReply(input: {
    userId: string;
    id: string;
    pendingId?: string;
    fireAt?: number;
    /** The mail that the reply answers. */
    messageId?: string;
  }): Promise<ActResult>;
  saveDraft(input: {
    userId: string;
    id: string;
    /** The mail that the draft answers. The ledger keeps no draft for another one. */
    messageId?: string;
    draft: ObligationDraftResponse['draft'];
  }): Promise<unknown>;
  /** The scoped Jev correction of Not mine (lib/brief/steering.ts, "Not for me"). */
  correctionFor(target: ReplyTarget): JevCorrection;
  /** Cancels a reply that waits in the outbox. True when it did not go out. */
  cancelSend(userId: string, pendingId: string): Promise<boolean>;
  generateDraft(caller: ObligationCaller, target: ReplyTarget): Promise<ObligationDraftResponse['draft']>;
  /** Sends the reply through the compose path, with the user's undo-send delay. */
  sendReply(
    caller: ObligationCaller,
    target: ReplyTarget & { body: string },
  ): Promise<{ pendingId?: string; fireAt?: number }>;
  /** Sends a calendar answer. Left out: the existing calendar path (sendCalendarRsvp). */
  rsvp?(caller: ObligationCaller, target: RsvpTarget): Promise<unknown>;
}

/** What Done, Later, Not mine, Undo, and an RSVP need. The routes and the chat tools both give it. */
export type ObligationActionDependencies = Pick<
  ObligationServiceDependencies,
  'flag' | 'get' | 'act' | 'correctionFor' | 'cancelSend' | 'rsvp'
>;

/** The mail that the user saw. */
const seenMessage = z.string().min(1).max(512).optional();

const actionSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('done'), messageId: seenMessage }).strict(),
  z.object({ action: z.literal('later'), until: z.number().finite(), messageId: seenMessage }).strict(),
  z.object({ action: z.literal('not_mine'), messageId: seenMessage }).strict(),
  // `until` is the end of the Undo window on the screen, so it names one change.
  z.object({ action: z.literal('undo'), until: z.number().finite().optional() }).strict(),
  z
    .object({
      action: z.literal('rsvp'),
      response: z.enum(['yes', 'no', 'maybe']),
      version: z.number().int().nonnegative().optional(),
    })
    .strict(),
]);

const replySchema = z.object({ body: z.string().trim().min(1).max(20_000), messageId: seenMessage }).strict();

const ACT_ERRORS: Record<string, [string, number]> = {
  not_found: ['Not found.', 404],
  closed: ['This item is already closed.', 409],
  invalid: ['Choose a time in the future, at most 90 days away.', 400],
  undo_expired: ['Undo is no longer available.', 409],
  undo_changed: ['This item changed again, so this Undo is no longer available.', 409],
  send_pending: ['The reply is still waiting to send.', 409],
  newer_mail: [NEWER_MAIL_TO_CLOSE, 409],
  // The answer went out, and the event moved at the same time.
  event_changed: ['The event changed while your answer went out. Read it again, and then answer.', 409],
};

function failed(result: Extract<ActResult, { ok: false }>): never {
  const [message, status] = ACT_ERRORS[result.error] ?? ['The action did not complete.', 500];
  throw new ObligationApiError(message, status);
}

function isOpen(view: ObligationView) {
  return view.state === 'open' || view.state === 'snoozed';
}

/** The caller's row. Not in the flag, or another user's id: 404, so the two look the same. */
async function load(
  caller: ObligationCaller,
  id: string,
  deps: Pick<ObligationServiceDependencies, 'flag' | 'get'>,
) {
  if (!deps.flag(caller.userId)) throw new ObligationApiError('Not found.', 404);
  const record = await deps.get(caller.userId, id);
  if (!record) throw new ObligationApiError('Not found.', 404);
  return record;
}

function mailTarget(view: ObligationView): ReplyTarget {
  if (!view.accountId || !view.threadId || view.kind === 'code')
    throw new ObligationApiError('Only a mail conversation can have a reply.', 400);
  return {
    accountId: view.accountId,
    threadId: view.threadId,
    ...(view.messageId ? { messageId: view.messageId } : {}),
  };
}

export async function runObligationAction(
  caller: ObligationCaller,
  id: string,
  body: unknown,
  deps: ObligationActionDependencies,
): Promise<ObligationActionResponse> {
  const parsed = actionSchema.safeParse(body);
  if (!parsed.success)
    throw new ObligationApiError(
      'Send done, later with a time, not_mine, undo, or rsvp with yes, no, or maybe.',
      400,
    );
  const action = parsed.data;
  const record = await load(caller, id, deps);
  const base = { userId: caller.userId, id };
  // The user decided about the mail on the screen. A newer one has a new question.
  const newest = record.obligation.messageId;
  if ('messageId' in action && action.messageId && newest && action.messageId !== newest)
    throw new ObligationApiError(NEWER_MAIL_TO_CLOSE, 409);
  // The ledger looks again at the moment of the close: a mail can come between the two.
  const seen = 'messageId' in action && action.messageId ? { messageId: action.messageId } : {};
  let result: ActResult;
  if (action.action === 'undo') {
    const { undo } = record;
    // The user takes back the change on the screen, and not one that came after it.
    if (undo && action.until !== undefined && undo.until !== action.until)
      failed({ ok: false, error: 'undo_changed' });
    // An Undo after Send reply cancels the send first. A reply that already
    // left stays sent, and the item stays closed.
    const pendingId = undo?.pendingId;
    if (pendingId && !(await deps.cancelSend(caller.userId, pendingId)))
      throw new ObligationApiError('The reply already went out.', 409);
    // The ledger looks again: an Undo and a new change can come between the two.
    result = await deps.act({
      ...base,
      action: 'undo',
      ...(undo ? { undoUntil: undo.until } : {}),
      ...(pendingId ? { sendCancelled: true } : {}),
    });
  } else if (action.action === 'not_mine') {
    // Only mail has a Jev correction. A code, a connected source, or a calendar item just closes.
    const mail = record.obligation.source === 'mail' && record.obligation.kind !== 'code';
    const correction = mail ? deps.correctionFor(mailTarget(record.obligation)) : undefined;
    result = await deps.act({ ...base, action: 'not_mine', ...seen, ...(correction ? { correction } : {}) });
  } else if (action.action === 'rsvp') {
    const view = record.obligation;
    if (view.kind !== 'rsvp' || !view.accountId || !view.eventId || !record.calendarId)
      throw new ObligationApiError('Only an invitation has an answer.', 400);
    if (!isOpen(view)) throw new ObligationApiError('This item is already closed.', 409);
    // The user approved the event as it was on the screen. A new time needs a new answer.
    if (action.version !== undefined && action.version !== view.updatedAt)
      throw new ObligationApiError('The event changed. Read it again, and then answer.', 409);
    const target = {
      accountId: view.accountId,
      calendarId: record.calendarId,
      eventId: view.eventId,
      response: action.response,
    };
    // The answer goes first. A failed write leaves the item open; the error says why.
    await (deps.rsvp ? deps.rsvp(caller, target) : sendCalendarRsvp(caller, target));
    // The organizer can move the event during the write. The answer is not for that time.
    const revision = record.sourceMessageId;
    result = await deps.act({ ...base, action: 'rsvp', ...(revision ? { sourceRevision: revision } : {}) });
  } else if (action.action === 'later') {
    result = await deps.act({ ...base, action: 'later', until: action.until, ...seen });
  } else {
    result = await deps.act({ ...base, action: 'done', ...seen });
  }
  if (!result.ok) failed(result);
  return { obligation: result.obligation, ...(result.undoUntil ? { undoUntil: result.undoUntil } : {}) };
}

export async function prepareObligationDraft(
  caller: ObligationCaller,
  id: string,
  deps: ObligationServiceDependencies,
): Promise<ObligationDraftResponse> {
  const record = await load(caller, id, deps);
  const target = mailTarget(record.obligation);
  if (record.obligation.kind !== 'reply')
    throw new ObligationApiError('Only a reply has a prepared draft.', 400);
  if (!isOpen(record.obligation)) throw new ObligationApiError('This item is already closed.', 409);
  if (record.draft) return { draft: record.draft };
  const draft = await deps.generateDraft(caller, target);
  // The draft is kept for the current source message. A failed save only
  // costs a second draft on the next open.
  await deps
    .saveDraft({
      userId: caller.userId,
      id,
      ...(target.messageId ? { messageId: target.messageId } : {}),
      draft,
    })
    .catch(() => undefined);
  return { draft };
}

export async function sendObligationReply(
  caller: ObligationCaller,
  id: string,
  body: unknown,
  deps: ObligationServiceDependencies,
): Promise<ObligationReplyResponse> {
  const parsed = replySchema.safeParse(body);
  if (!parsed.success) throw new ObligationApiError('Write the reply first.', 400);
  const record = await load(caller, id, deps);
  const target = mailTarget(record.obligation);
  if (record.obligation.kind !== 'reply')
    throw new ObligationApiError('Only a reply can be answered here.', 400);
  if (!isOpen(record.obligation)) throw new ObligationApiError('This item is already closed.', 409);
  // The user answered the mail on the screen. A newer one needs another look
  // first, also when no check read it yet and the item still shows the old question.
  const seen = parsed.data.messageId;
  if (seen && ((target.messageId && seen !== target.messageId) || record.newerMail))
    throw new ObligationApiError(NEWER_MAIL, 409);
  const sent = await deps.sendReply(caller, { ...target, body: parsed.data.body });
  // The mail has left. A ledger failure now must not read as a failed send,
  // or a retry sends the mail a second time. The next Jev sync sees the reply
  // in the thread and closes the item as sent_reply. Without the record there
  // is no Undo.
  const closedAt = Date.now();
  const sentView: ObligationView = {
    ...record.obligation,
    state: 'done',
    closeReason: 'sent_reply',
    closedAt,
    updatedAt: closedAt,
  };
  const answered = target.messageId ? { messageId: target.messageId } : {};
  const result = await deps
    .recordReply({ userId: caller.userId, id, ...sent, ...answered })
    .catch(() => null);
  if (result?.ok === false && result.error === 'newer_mail') {
    // A newer mail came while the reply went out, and the item asks about it now.
    // The ledger keeps no Undo for this reply, so a reply that still waits stops here.
    const { pendingId } = sent;
    if (pendingId && (await deps.cancelSend(caller.userId, pendingId).catch(() => false)))
      throw new ObligationApiError(NEWER_MAIL, 409);
    // It left. The old time lets the new question replace this row in the next read.
    return { obligation: { ...sentView, updatedAt: record.obligation.updatedAt } };
  }
  if (!result?.ok) return { obligation: sentView };
  return { obligation: result.obligation, ...(result.undoUntil ? { undoUntil: result.undoUntil } : {}) };
}
