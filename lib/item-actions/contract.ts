// Item actions: one model for "what can I do with this?" on every kind of item
// that the app shows. An item kind and its facts give an ordered list of
// actions. The first is the best one, and the control shows it as a button. The
// rest are in its menu. Web, iPhone, and Mac use the same rules
// (apps/ios/Lab86Mail/Features/NeedsYou/ItemActions.swift).
//
// The model never runs anything. It says what an action does, who sees the
// result, where the user approves it, and how to take it back. `via` names the
// route, tool, or screen that already does it: there is no second way to send,
// archive, or accept.

import type { ObligationKind } from '../obligations/contract';

/** Every kind of item that a user can see in a list, a reader, or a card. */
export const ITEM_KINDS = [
  'needs_you',
  'code',
  'waiting',
  'mail_row',
  'mail_open',
  'draft',
  'failed_send',
  'scheduled_send',
  'snoozed_mail',
  'event',
  'schedule_line',
  'meeting',
  'task',
  'file',
  'agent_result',
  'approval',
  'question',
  'jira',
  'slack',
  'github',
  'contact',
  'fact',
] as const;
export type ItemKind = (typeof ITEM_KINDS)[number];

export const ITEM_ACTION_IDS = [
  // Words that go to another person. The user reads them first.
  'reply',
  'open_draft',
  'follow_up',
  'write',
  'review_send',
  'send_again',
  // An answer or a commitment that another person sees.
  'accept',
  'maybe',
  'decline',
  'approve',
  'refuse',
  'pay',
  'sign',
  // Opens the place where the work is.
  'answer',
  'review',
  'copy_code',
  'join',
  'open_mail',
  'open_event',
  'open_source',
  'open_file',
  'open_task',
  'open_work',
  'find_mail',
  // Changes only the user's own things.
  'done',
  'complete',
  'reopen',
  'remind',
  'archive',
  'trash',
  'make_task',
  'not_mine',
  'dismiss',
  'retry',
  'cancel_send',
  'back_to_inbox',
  'discard',
  // Gives the item to Albatross.
  'prepare',
  'check_impact',
  'ask',
] as const;
export type ItemActionId = (typeof ITEM_ACTION_IDS)[number];

/**
 * Who the action touches.
 * - `opens`: shows something. It changes nothing.
 * - `private`: changes only the user's own mail, tasks, or list.
 * - `leaves`: another person or another company sees it.
 * - `delegates`: Albatross works on the item. The work is private: a send, a
 *   booking, or a payment that it prepares asks for approval again.
 */
export type ItemEffect = 'opens' | 'private' | 'leaves' | 'delegates';

/**
 * Where the user approves the exact content.
 * - `none`: nothing to approve. Never for `leaves`, and never for `ask`, which
 *   carries an instruction in the user's name.
 * - `review`: the action opens the exact content (the reply, the approval card,
 *   the payment page), and the user approves it there.
 * - `confirm`: the control shows the exact content and asks once more.
 */
export type ItemApproval = 'none' | 'review' | 'confirm';

/**
 * How to take it back.
 * - `window`: Undo in place for UNDO_WINDOW_MS.
 * - `record`: the same Undo, through the operation that Activity keeps.
 * - `none`: it cannot be undone. The control says so before it runs.
 */
export type ItemUndo = 'window' | 'record' | 'none';

/** What the title of an item says about its state. */
export type ItemSignal = 'review' | 'checks_failed' | 'payment_failed';

/** The verb that a request names, when its title says one. */
export type ItemVerb = 'pay' | 'sign' | 'review' | 'answer';

/**
 * The one next step that the server recommends for an open item
 * (`Recommendation.step` in lib/obligations/contract.ts). Read by shape, so an
 * item without a recommendation works the same way.
 */
export interface NextStep {
  kind: 'reply' | 'rsvp' | 'copy_code' | 'open_link' | 'open_thread' | 'open_event' | 'delegate';
  /** The words of the button: "Review", "Fix payment". */
  label: string;
  /** The work is ready, and the user only approves it. */
  prepared?: boolean;
  accountId?: string;
  threadId?: string;
  messageId?: string;
  eventId?: string;
  workId?: string;
  url?: string;
}

/** Where an event is in time. `soon` is the last JOIN_EARLY_MS before the start. */
export type EventPhase = 'later' | 'soon' | 'now' | 'past';

/** The state that changes the order of the actions. Everything is optional: an unknown fact changes nothing. */
export interface ItemFacts {
  closed?: boolean;
  /** `needs_you`: what the user owes. */
  owes?: ObligationKind;
  verb?: ItemVerb;
  /** The next step that the server recommends. It leads when the item can do it. */
  step?: NextStep;
  /** A reply is ready to read. */
  draftReady?: boolean;
  /** `mail_row`, `mail_open`: a person waits for an answer. */
  needsReply?: boolean;
  /** The item already belongs to an Albatross. */
  inAlbatross?: boolean;
  /** `event`, `schedule_line`: the user did not answer the invitation. */
  invitation?: boolean;
  phase?: EventPhase;
  /** Other people are in the event. */
  withPeople?: boolean;
  /** `task`: done. */
  completed?: boolean;
  /** `agent_result`, `failed_send`: how it ended. */
  outcome?: 'ready' | 'working' | 'failed' | 'uncertain';
  /** `github`: the item asks for a review, or its checks failed. */
  signal?: ItemSignal;
  /** The mail holds a sign-in code. The code is a secret, whatever place shows the mail. */
  signInCode?: boolean;
}

/** One item, in the words that the user sees, with the ids that the existing routes need. */
export interface ItemSubject {
  kind: ItemKind;
  /** Stable for the life of the row. */
  id: string;
  /** What the row says. */
  title: string;
  /** The person or company behind it. */
  from?: string;
  email?: string;
  /** "Slack", "Jira", "Mail": the name of the place. */
  place?: string;
  accountId?: string;
  threadId?: string;
  messageId?: string;
  calendarId?: string;
  eventId?: string;
  startAt?: number;
  obligationId?: string;
  /** The version of the item that the user saw (ObligationView.updatedAt). */
  version?: number;
  workId?: string;
  cardId?: string;
  /** Always https. */
  url?: string;
  /** Always https: the video call. */
  joinUrl?: string;
  facts?: ItemFacts;
}

/** A time for "Remind me". */
export interface RemindOption {
  id: string;
  /** "Remind me Friday": the whole label of the menu item. */
  label: string;
  until: number;
}

export interface ItemAction {
  id: ItemActionId;
  /** The words of the button: a concrete verb. */
  label: string;
  /** The words after it ran: "Archived". */
  done: string;
  effect: ItemEffect;
  approval: ItemApproval;
  undo: ItemUndo;
  /** The route, tool, or screen that already does it. */
  via: string;
  /** `remind` only: the times. */
  options?: RemindOption[];
  /** Shown at the end of the menu, in the danger color. */
  danger?: boolean;
}

/** An event can be joined this early. */
export const JOIN_EARLY_MS = 10 * 60_000;
