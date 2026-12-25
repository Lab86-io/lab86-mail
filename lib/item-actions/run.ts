// Runs one item action through the route, tool, or screen that already does it.
// Every side effect is a dependency, so the tests run each action with invented
// data and never call a provider. The approval of an action is checked here
// too: a control that forgets its confirm step cannot send an answer.

import type { ObligationAction } from '../obligations/contract';
import { UNDO_WINDOW_MS } from '../obligations/contract';
import type { ItemAction, ItemActionId, ItemSubject, RemindOption } from './contract';
import { proposedInstruction, workText } from './delegation';
import { isSecretItem, SHARES_ITEM } from './rules';

export interface ItemActionDeps {
  /** `callTool` (lib/api-client.ts): the registry that Ask uses too. */
  tool(name: string, args: Record<string, unknown>): Promise<{ operationId?: string } | null | undefined>;
  /** `POST /api/obligations/[id]`. */
  obligation(id: string, action: ObligationAction): Promise<{ undoUntil?: number }>;
  /** `POST /api/obligations/[id]/albatross`. */
  startObligation(
    id: string,
    input: { version?: number; instruction?: string },
  ): Promise<{ workId?: string; runId?: string }>;
  /** `POST /api/mail-agents` with `op: 'work'`. */
  startWork(text: string): Promise<{ workId?: string }>;
  openUrl(url: string): void;
  openMail(accountId: string, threadId: string): void;
  openEvent(item: ItemSubject): void;
  openTask(cardId: string): void;
  openWork(workId: string): void;
  /** The reply editor on the message of the item. */
  openReply(item: ItemSubject): void;
  /** A new mail to the address of the item. */
  write(item: ItemSubject): void;
  findMail(email: string): void;
  now(): number;
}

export interface ItemRunInput {
  /** `remind`: the time. */
  option?: RemindOption;
  /** `ask`: the words that the user read and could change. */
  instruction?: string;
  /** The user saw the exact content and pressed the button on it. */
  confirmed?: boolean;
}

export interface ItemOutcome {
  /** "Archived": what the row says now. */
  word: string;
  /** The action only opened something: the row stays as it is. */
  opened?: boolean;
  undo?: () => Promise<void>;
  undoUntil?: number;
  /** The Albatross that works on the item now. */
  workId?: string;
}

const RSVP: Partial<Record<ItemActionId, 'yes' | 'no' | 'maybe'>> = {
  accept: 'yes',
  maybe: 'maybe',
  decline: 'no',
};

const inMail = (item: ItemSubject) => Boolean(item.accountId && item.threadId);
const isEvent = (item: ItemSubject) => Boolean(item.accountId && item.calendarId && item.eventId);

/** What an action needs from the item. An id that is not here needs a handler of its own screen. */
const NEEDS: Partial<Record<ItemActionId, (item: ItemSubject) => boolean>> = {
  reply: (item) => inMail(item) && Boolean(item.messageId),
  open_draft: (item) => inMail(item) && Boolean(item.messageId),
  follow_up: (item) => inMail(item) && Boolean(item.messageId),
  write: (item) => Boolean(item.email),
  accept: (item) => Boolean(item.obligationId) || isEvent(item),
  maybe: (item) => Boolean(item.obligationId) || isEvent(item),
  decline: (item) => Boolean(item.obligationId) || isEvent(item),
  pay: (item) => Boolean(item.url) || inMail(item),
  sign: (item) => Boolean(item.url) || inMail(item),
  answer: (item) => Boolean(item.workId),
  review: (item) => Boolean(item.workId),
  join: (item) => Boolean(item.joinUrl),
  open_mail: inMail,
  open_event: (item) => Boolean(item.eventId),
  open_source: (item) => Boolean(item.url),
  open_task: (item) => Boolean(item.cardId),
  open_work: (item) => Boolean(item.workId),
  find_mail: (item) => Boolean(item.email),
  done: (item) => Boolean(item.obligationId),
  not_mine: (item) => Boolean(item.obligationId),
  complete: (item) => Boolean(item.cardId),
  reopen: (item) => Boolean(item.cardId),
  remind: (item) => Boolean(item.obligationId || item.cardId) || inMail(item),
  archive: inMail,
  trash: inMail,
  back_to_inbox: inMail,
  make_task: () => true,
  prepare: () => true,
  check_impact: () => true,
  ask: () => true,
};

/** False for an action that this item cannot do here. The control leaves it out: no dead buttons. */
export function canRunItemAction(item: ItemSubject, id: ItemActionId): boolean {
  return NEEDS[id]?.(item) ?? false;
}

/** What a new task keeps from its item, so that the card links back to it. */
export function taskSource(item: ItemSubject): Record<string, unknown> {
  const title = item.title.trim().slice(0, 200);
  if (item.threadId)
    return {
      kind: 'email',
      accountId: item.accountId,
      threadId: item.threadId,
      messageId: item.messageId,
      title,
    };
  if (item.eventId)
    return {
      kind: 'calendar',
      accountId: item.accountId,
      calendarId: item.calendarId,
      eventId: item.eventId,
      title,
    };
  return { kind: 'suggestion', url: item.url, title };
}

/** The title of a task that an item becomes. A title that already says what to do stays. */
export function taskTitle(item: ItemSubject): string {
  const title = item.title.replace(/\s+/g, ' ').trim().slice(0, 200);
  switch (item.kind) {
    case 'mail_row':
    case 'mail_open':
      return `Handle mail: ${title}`;
    case 'draft':
    case 'failed_send':
    case 'scheduled_send':
      return `Send mail: ${title}`;
    case 'contact':
      return `Write to ${title}`;
    case 'file':
      return `Review ${title}`;
    case 'event':
    case 'schedule_line':
      return item.facts?.phase === 'past' ? `Follow up: ${title}` : `Prepare: ${title}`;
    default:
      return title;
  }
}

const open = (action: ItemAction): ItemOutcome => ({ word: action.done, opened: true });

/** A tool call that Activity can take back. */
async function recorded(
  action: ItemAction,
  deps: ItemActionDeps,
  name: string,
  args: Record<string, unknown>,
): Promise<ItemOutcome> {
  const result = await deps.tool(name, args);
  const operationId = result?.operationId;
  if (!operationId) return { word: action.done };
  return {
    word: action.done,
    undoUntil: deps.now() + UNDO_WINDOW_MS,
    undo: async () => {
      await deps.tool('undo_operation', { operationId });
    },
  };
}

async function ledger(
  item: ItemSubject,
  action: ItemAction,
  deps: ItemActionDeps,
  change: ObligationAction,
): Promise<ItemOutcome> {
  const id = item.obligationId as string;
  const seen =
    change.action === 'undo' || !item.messageId ? change : { ...change, messageId: item.messageId };
  const { undoUntil } = await deps.obligation(id, seen);
  if (!undoUntil || undoUntil <= deps.now()) return { word: action.done };
  return {
    word: action.done,
    undoUntil,
    undo: async () => {
      await deps.obligation(id, { action: 'undo' });
    },
  };
}

async function start(
  item: ItemSubject,
  action: ItemAction,
  deps: ItemActionDeps,
  instruction: string | undefined,
): Promise<ItemOutcome> {
  const words = instruction?.trim();
  // The ledger starts no work on a closed item, so that work starts from the item alone.
  const { workId } =
    item.obligationId && !item.facts?.closed
      ? await deps.startObligation(item.obligationId, {
          version: item.version,
          ...(words ? { instruction: words } : {}),
        })
      : await deps.startWork(workText(item, words || proposedInstruction(item)));
  return { word: action.done, ...(workId ? { workId } : {}) };
}

export async function runItemAction(
  item: ItemSubject,
  action: ItemAction,
  deps: ItemActionDeps,
  input: ItemRunInput = {},
): Promise<ItemOutcome> {
  if (action.approval === 'confirm' && !input.confirmed)
    throw new Error('Read it and confirm first. Nothing was sent.');
  if (!canRunItemAction(item, action.id)) throw new Error('This item changed. Open it to continue.');
  if (SHARES_ITEM.has(action.id) && isSecretItem(item)) throw new Error('A sign-in code stays in your mail.');
  const mail = { account: item.accountId, threadId: item.threadId };
  switch (action.id) {
    case 'reply':
    case 'open_draft':
    case 'follow_up':
      deps.openReply(item);
      return open(action);
    case 'write':
      deps.write(item);
      return open(action);
    case 'pay':
    case 'sign':
      if (item.url) deps.openUrl(item.url);
      else deps.openMail(item.accountId as string, item.threadId as string);
      return open(action);
    case 'accept':
    case 'maybe':
    case 'decline': {
      const response = RSVP[action.id] as 'yes' | 'no' | 'maybe';
      if (item.obligationId)
        return ledger(item, action, deps, {
          action: 'rsvp',
          response,
          ...(item.version === undefined ? {} : { version: item.version }),
        });
      await deps.tool('calendar_rsvp_event', {
        account: item.accountId,
        calendarId: item.calendarId,
        eventId: item.eventId,
        status: response,
        // The time that the user read. The answer stops when the event moved since.
        ...(item.startAt === undefined ? {} : { expectedStartAt: item.startAt }),
      });
      return { word: action.done };
    }
    case 'answer':
    case 'review':
    case 'open_work':
      deps.openWork(item.workId as string);
      return open(action);
    case 'join':
      deps.openUrl(item.joinUrl as string);
      return open(action);
    case 'open_source':
      deps.openUrl(item.url as string);
      return open(action);
    case 'open_mail':
      deps.openMail(item.accountId as string, item.threadId as string);
      return open(action);
    case 'open_event':
      deps.openEvent(item);
      return open(action);
    case 'open_task':
      deps.openTask(item.cardId as string);
      return open(action);
    case 'find_mail':
      deps.findMail(item.email as string);
      return open(action);
    case 'done':
      return ledger(item, action, deps, { action: 'done' });
    case 'not_mine':
      return ledger(item, action, deps, { action: 'not_mine' });
    case 'complete':
    case 'reopen':
      return recorded(action, deps, 'tasks_update_card', {
        cardId: item.cardId,
        completed: action.id === 'complete',
      });
    case 'remind': {
      const option = input.option ?? action.options?.[0];
      if (!option) throw new Error('Choose a time first.');
      if (item.obligationId) return ledger(item, action, deps, { action: 'later', until: option.until });
      if (item.cardId)
        return recorded(action, deps, 'tasks_update_card', {
          cardId: item.cardId,
          dueIso: new Date(option.until).toISOString(),
        });
      return recorded(action, deps, 'snooze_thread', { ...mail, untilTs: option.until });
    }
    case 'archive':
      return recorded(action, deps, 'archive_thread', mail);
    case 'trash':
      return recorded(action, deps, 'trash_thread', mail);
    case 'back_to_inbox':
      return recorded(action, deps, 'unsnooze_thread', mail);
    case 'make_task':
      return recorded(action, deps, 'tasks_create_card', {
        title: taskTitle(item),
        source: taskSource(item),
      });
    case 'prepare':
    case 'check_impact':
    case 'ask':
      return start(item, action, deps, input.instruction);
    default:
      throw new Error('This item changed. Open it to continue.');
  }
}

const FAILED: Partial<Record<ItemActionId, string>> = {
  done: 'close it',
  not_mine: 'close it',
  remind: 'set the reminder',
  make_task: 'add the task',
  complete: 'mark it done',
  reopen: 'open it again',
  accept: 'send your answer',
  maybe: 'send your answer',
  decline: 'send your answer',
  prepare: 'start the work',
  check_impact: 'start the work',
  ask: 'start the work',
};

/** The line of a failed action: what did not happen, then the reason. */
export function failureText(action: Pick<ItemAction, 'id' | 'label'>, error: unknown): string {
  const what = `Couldn’t ${FAILED[action.id] ?? action.label.charAt(0).toLowerCase() + action.label.slice(1)}.`;
  const reason = error instanceof Error ? error.message.trim() : '';
  return `${what} ${reason || 'Nothing changed. Try again.'}`;
}
