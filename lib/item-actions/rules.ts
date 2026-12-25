// The rules: an item and its facts give an ordered list of actions. Pure, so
// the rows, the reader, the tests, and the native apps agree. The first action
// is the button, and the rest are the menu in this order.

import { horizonClock } from '../albatross/horizon';
import { extractOneTimeCode } from '../mail/otp-detect';
import type { ObligationKind, ObligationView } from '../obligations/contract';
import { laterOptions } from '../obligations/groups';
import { safeSourceUrl, safeTimeZone } from '../obligations/labels';
import { ITEM_ACTIONS } from './catalog';
import {
  type EventPhase,
  type ItemAction,
  type ItemActionId,
  type ItemKind,
  type ItemSignal,
  type ItemSubject,
  type ItemVerb,
  JOIN_EARLY_MS,
  type NextStep,
  type RemindOption,
} from './contract';

export interface ItemClock {
  now: number;
  /** The user's IANA zone. */
  timezone?: string;
}

const HOUR_MS = 60 * 60_000;
const MORNING_HOUR = 9;

type Overrides = Partial<Omit<ItemAction, 'id'>>;

function action(id: ItemActionId, overrides: Overrides = {}): ItemAction {
  return { id, ...ITEM_ACTIONS[id], ...overrides };
}

/** "Dana Osei" gives "Dana". A company or an address stays whole. */
export function shortName(from: string | undefined): string {
  const name = (from || '').trim();
  if (!name || name.includes('@')) return name;
  const words = name.split(/\s+/);
  return words.length === 2 && words.every((word) => /^\p{Lu}[\p{Ll}'’-]+$/u.test(word)) ? words[0] : name;
}

const CODE_NOUN = String.raw`(?:(?:one[-\s]?time|verification|security|authentication|access|log[-\s]?in|sign[-\s]?in|2fa|two[-\s]?factor)\s+(?:code|passcode|password|pin)|passcode|otp)`;
// Four to eight letters and digits with a digit in it, and not a year.
const CODE_VALUE = String.raw`(?!(?:19|20)\d\d\b)(?=[a-z]*\d)[a-z0-9]{4,8}`;
const NAMES_CODE = new RegExp(String.raw`\b${CODE_NOUN}\b`, 'i');
const SHOWS_CODE = [
  new RegExp(String.raw`\b${CODE_NOUN}\b[\s\S]{0,60}?\b${CODE_VALUE}\b`, 'i'),
  new RegExp(String.raw`\b${CODE_VALUE}\b[^.\n]{0,40}\b${CODE_NOUN}\b`, 'i'),
  /\b(?:your|the) (?:[\w'’.-]+ ){0,3}code(?: is|:)?\s+\d{4,8}\b/i,
  /\b\d{4,8} is your (?:[\w'’.-]+ ){0,3}code\b/i,
  /\b(?:enter|use) (?:code )?\d{4,8}\b[^.\n]{0,60}\b(?:sign|log|verif)/i,
];

/**
 * True when a mail holds a sign-in code. The subject only has to name one. The
 * text must show it, because each bank writes "never share your security code".
 * This errs on the safe side: a wrong yes takes "Make a task" and "Ask" from
 * one mail, and a wrong no gives a secret away.
 */
export function holdsSignInCode(subject: string | undefined, text?: string): boolean {
  if (subject && NAMES_CODE.test(subject)) return true;
  // The detector that fills codes in on the phone: what it finds is a code here
  // too. It gives no code without a sender, and who sent it does not matter here.
  const mail = { subject: subject || '', textBody: text || '', from: 'code@sender.example', receivedAt: 0 };
  if (extractOneTimeCode(mail)) return true;
  const words = `${subject || ''}\n${text || ''}`.replace(/\b(\d{3})[ -](\d{3})\b/g, '$1$2');
  return SHOWS_CODE.some((pattern) => pattern.test(words));
}

const MAIL_KINDS: ReadonlySet<ItemKind> = new Set([
  'mail_row',
  'mail_open',
  'snoozed_mail',
  'agent_result',
  'failed_send',
]);

/** A sign-in code, or the mail that holds one, in any place that shows it. */
export function isSecretItem(item: ItemSubject): boolean {
  if (item.kind === 'code' || item.facts?.signInCode) return true;
  // Only a mail counts as secret when it names a code: "Review the security code policy" is a task.
  return MAIL_KINDS.has(item.kind) ? holdsSignInCode(item.title) : holdsSignInCode('', item.title);
}

/** What gives an item to Albatross or copies its words into a task. A secret item has none of these. */
export const SHARES_ITEM: ReadonlySet<ItemActionId> = new Set([
  'ask',
  'prepare',
  'check_impact',
  'make_task',
]);

// The first word of the title names the work: "Pay the August invoice".
const VERBS: Array<[RegExp, ItemVerb]> = [
  [/^(?:pay|settle)\b/i, 'pay'],
  [/^(?:sign|countersign|initial)\b/i, 'sign'],
  [/^(?:review|approve|check|read|look over|proofread)\b/i, 'review'],
  [/^(?:answer|reply|respond|confirm|tell|send|share|let)\b/i, 'answer'],
];

export function verbOf(title: string): ItemVerb | undefined {
  const words = title.trim().replace(/^(?:please|kindly)\s+/i, '');
  return VERBS.find(([pattern]) => pattern.test(words))?.[1];
}

const SIGNALS: Array<[RegExp, ItemSignal]> = [
  [/\b(?:checks?|build|pipeline|tests?) (?:have |has )?failed\b/i, 'checks_failed'],
  [
    /\bpayments?\b.*\b(?:failed|declined|(?:could|did|was|were) not|(?:could|did|was|were)n[’']t)\b/i,
    'payment_failed',
  ],
  [/\breview\b/i, 'review'],
];

function signalOf(title: string): ItemSignal | undefined {
  return SIGNALS.find(([pattern]) => pattern.test(title))?.[1];
}

/** Where an event is in time. Without an end, an event counts as one hour. */
export function eventPhase(startAt: number, endAt: number | undefined, now: number): EventPhase {
  const end = endAt && endAt > startAt ? endAt : startAt + HOUR_MS;
  if (now >= end) return 'past';
  if (now >= startAt) return 'now';
  return startAt - now <= JOIN_EARLY_MS ? 'soon' : 'later';
}

const LEDGER_KINDS: Partial<Record<ObligationView['source'], ItemKind>> = {
  atlassian: 'jira',
  slack: 'slack',
  github: 'github',
  bitbucket: 'github',
};

const PLACES: Partial<Record<ObligationView['source'], string>> = {
  mail: 'Mail',
  slack: 'Slack',
  atlassian: 'Jira',
  granola: 'Granola',
  drive: 'Drive',
  github: 'GitHub',
  bitbucket: 'Bitbucket',
  calendar: 'Calendar',
};

function ledgerKind(obligation: Pick<ObligationView, 'kind' | 'source'>): ItemKind {
  if (obligation.kind === 'code') return 'code';
  if (obligation.kind === 'waiting') return 'waiting';
  if (obligation.kind === 'prepare') return 'meeting';
  return LEDGER_KINDS[obligation.source] ?? 'needs_you';
}

/** The recommendation of an item, when the server sent one that this version understands. */
function stepOf(obligation: ObligationView): NextStep | undefined {
  const step = (obligation as { recommendation?: { step?: NextStep } }).recommendation?.step;
  return step && typeof step.kind === 'string' && typeof step.label === 'string' ? step : undefined;
}

const OPEN_LEDGER_STATES = new Set(['open', 'snoozed']);

/** A Needs you item as an item with actions. */
export function obligationSubject(obligation: ObligationView): ItemSubject {
  const step = stepOf(obligation);
  const url = safeSourceUrl(obligation) ?? httpsUrl(step?.url);
  return {
    kind: ledgerKind(obligation),
    id: obligation.id,
    obligationId: obligation.id,
    version: obligation.updatedAt,
    title: obligation.title,
    from: obligation.asker,
    email: obligation.askerAddress,
    place: PLACES[obligation.source],
    accountId: obligation.accountId ?? step?.accountId,
    threadId: obligation.threadId ?? step?.threadId,
    messageId: obligation.messageId ?? step?.messageId,
    eventId: obligation.eventId ?? step?.eventId,
    startAt: obligation.eventStart,
    workId: obligation.workId ?? step?.workId,
    ...(url ? { url } : {}),
    facts: {
      closed: !OPEN_LEDGER_STATES.has(obligation.state),
      owes: obligation.kind,
      verb: verbOf(obligation.title),
      ...(step ? { step } : {}),
      draftReady: Boolean(obligation.draftReady || (step?.kind === 'reply' && step.prepared)),
      inAlbatross: Boolean(obligation.workId),
      signal: signalOf(obligation.title),
    },
  };
}

function httpsUrl(raw: string | undefined): string | undefined {
  return raw ? (safeSourceUrl({ url: raw }) ?? undefined) : undefined;
}

// ---- Remind me ----------------------------------------------------------------

function weekday(ms: number, timezone: string | undefined) {
  return new Intl.DateTimeFormat('en-US', { weekday: 'long', timeZone: safeTimeZone(timezone) }).format(ms);
}

/**
 * The times that "Remind me" offers. Each one is a whole label, so the menu
 * needs no second level: "Remind me later today", "Remind me tomorrow",
 * "Remind me Friday", "Remind me next week". A time after the deadline is left
 * out, because it would be too late. So an event that starts soon has none, and
 * an event that started has none.
 */
export function remindOptions(clock: ItemClock, deadline?: number, verb = 'Remind me'): RemindOption[] {
  const zone = safeTimeZone(clock.timezone) ?? 'UTC';
  const later = laterOptions(clock.now, zone);
  const options: RemindOption[] = [];
  const today = later.find((option) => option.id === 'later_today');
  const tomorrow = later.find((option) => option.id === 'tomorrow_morning');
  const next = later.find((option) => option.id === 'next_week');
  if (today) options.push({ id: today.id, label: `${verb} later today`, until: today.until });
  if (tomorrow) options.push({ id: tomorrow.id, label: `${verb} tomorrow`, until: tomorrow.until });
  const horizon = horizonClock(zone);
  const day = horizon.today(clock.now);
  const toFriday = (5 - day.weekday + 7) % 7;
  // On Thursday, "tomorrow" is Friday. On Friday and the weekend, the week is over.
  if (toFriday >= 2 && day.weekday !== 0 && day.weekday !== 6) {
    const friday = horizon.midnight(day.year, day.month, day.day + toFriday) + MORNING_HOUR * HOUR_MS;
    options.push({ id: 'friday', label: `${verb} ${weekday(friday, zone)}`, until: friday });
  }
  if (next) options.push({ id: next.id, label: `${verb} next week`, until: next.until });
  return deadline === undefined ? options : options.filter((option) => option.until < deadline);
}

/**
 * The last moment that a reminder helps. An invitation and a preparation end
 * when the event starts. Other work can come after its event: "Send the notes".
 */
export function remindDeadline(
  owes: ObligationKind | undefined,
  startAt: number | undefined,
  now: number,
): number | undefined {
  if (!startAt) return undefined;
  return owes === 'rsvp' || owes === 'prepare' || startAt > now ? startAt : undefined;
}

/** The menu shows three times at most: a fourth makes the menu longer than its use. */
const REMIND_MAX = 3;

function remind(clock: ItemClock, deadline?: number): ItemAction | null {
  const options = remindOptions(clock, deadline).slice(0, REMIND_MAX);
  return options.length ? action('remind', { options }) : null;
}

// ---- The rules of each kind -----------------------------------------------------

function openPlace(item: ItemSubject): ItemAction | null {
  if (item.threadId && item.accountId) return action('open_mail');
  if (item.eventId && !item.url) return action('open_event');
  if (item.url) return action('open_source', { label: item.place ? `Open in ${item.place}` : 'Open' });
  if (item.eventId) return action('open_event');
  return null;
}

/** The action that a recommended step asks for, when the item has what it needs. */
function recommended(item: ItemSubject, step: NextStep): ItemAction | null {
  const label = step.label.trim();
  switch (step.kind) {
    case 'reply':
      if (!item.threadId) return item.url ? action('open_source', { label: `Reply in ${item.place}` }) : null;
      return item.facts?.draftReady ? action('open_draft') : action('reply', { label: label || 'Reply' });
    case 'rsvp':
      return item.eventId ? action('accept') : null;
    case 'copy_code':
      return item.kind === 'code' ? action('copy_code') : null;
    case 'open_link':
      if (!item.url) return null;
      if (/\bpay/i.test(label)) return action('pay', { label });
      if (/\bsign/i.test(label)) return action('sign', { label });
      return action('open_source', { label: label || `Open in ${item.place}` });
    case 'open_thread':
      if (!item.threadId) return null;
      if (/\bpay/i.test(label)) return action('pay', { label });
      if (/\bsign/i.test(label)) return action('sign', { label });
      return action('open_mail', { label: label || 'Open mail' });
    case 'open_event':
      return item.eventId ? action('open_event', { label: label || 'Open in calendar' }) : null;
    case 'delegate':
      return item.workId && step.prepared
        ? action('open_work', { label: label || 'Open work' })
        : action('prepare', { label: label || 'Prepare' });
    default:
      return null;
  }
}

/** A payment that failed: the notice, or its page, is where the user corrects it. */
function fixPayment(item: ItemSubject): ItemAction | null {
  if (item.facts?.signal !== 'payment_failed') return null;
  return item.url || (item.threadId && item.accountId) ? action('pay', { label: 'Fix payment' }) : null;
}

const OWES_BEST: Partial<Record<ObligationKind, (item: ItemSubject) => ItemAction | null>> = {
  reply(item) {
    if (item.threadId && item.accountId) return action(item.facts?.draftReady ? 'open_draft' : 'reply');
    return item.url ? action('open_source', { label: `Reply in ${item.place}` }) : null;
  },
  rsvp: () => action('accept'),
  waiting(item) {
    if (item.threadId && item.accountId) return action('follow_up');
    return item.url ? action('open_source', { label: `Follow up in ${item.place}` }) : null;
  },
  prepare: (item) => action(item.facts?.inAlbatross ? 'open_work' : 'prepare'),
  change(item) {
    if (item.facts?.inAlbatross) return action('open_work');
    return fixPayment(item) ?? action('check_impact');
  },
  action(item) {
    const payment = fixPayment(item);
    if (payment) return payment;
    if (item.facts?.signal === 'checks_failed' && item.url)
      return action('open_source', { label: 'See failed checks' });
    if (item.facts?.verb === 'pay' && (item.url || item.threadId)) return action('pay');
    if (item.facts?.verb === 'sign' && (item.url || item.threadId)) return action('sign');
    if (item.facts?.verb === 'answer' && item.threadId && item.accountId)
      return action(item.facts.draftReady ? 'open_draft' : 'reply');
    if (item.url && (item.facts?.verb === 'review' || item.facts?.signal === 'review'))
      return action('open_source', { label: `Review in ${item.place}` });
    if (item.facts?.verb === 'review' && item.threadId) return action('open_mail', { label: 'Review' });
    if (item.facts?.inAlbatross) return action('open_work');
    return openPlace(item);
  },
};

/** Every item of the obligations ledger: Needs you, Jira, Slack, GitHub, a meeting, a wait. */
function ledgerActions(item: ItemSubject, clock: ItemClock): Array<ItemAction | null> {
  if (item.facts?.closed) return [openPlace(item), action('ask'), action('make_task')];
  const step = item.facts?.step;
  const owes = item.facts?.owes ?? 'action';
  const best = (step && recommended(item, step)) || OWES_BEST[owes]?.(item) || null;
  const rsvp = owes === 'rsvp' ? [action('maybe'), action('decline')] : [];
  return [
    best,
    ...rsvp,
    owes === 'rsvp' ? null : action('done'),
    remind(clock, remindDeadline(owes, item.startAt, clock.now)),
    openPlace(item),
    item.facts?.inAlbatross ? action('open_work') : null,
    action('ask'),
    action('not_mine'),
  ];
}

function eventActions(item: ItemSubject): Array<ItemAction | null> {
  const phase = item.facts?.phase ?? 'later';
  const open = item.kind === 'event' ? null : action('open_event');
  const join = item.joinUrl ? action('join') : null;
  const source = item.url ? action('open_source', { label: 'Open in calendar app' }) : null;
  if (phase === 'past')
    return [
      item.email ? action('write', { label: 'Write a follow-up' }) : action('make_task'),
      action('make_task'),
      open,
      source,
      action('ask'),
    ];
  const answers =
    item.facts?.invitation && item.calendarId
      ? [action('accept'), action('maybe'), action('decline')]
      : [null];
  // It is too late to prepare when the event runs.
  const prepare = item.facts?.inAlbatross ? action('open_work') : phase === 'now' ? null : action('prepare');
  const soon = phase === 'soon' || phase === 'now';
  return [
    ...(soon && join ? [join] : []),
    ...answers,
    prepare,
    soon ? null : join,
    open,
    source,
    action('make_task'),
    action('ask'),
  ];
}

const RULES: Record<ItemKind, (item: ItemSubject, clock: ItemClock) => Array<ItemAction | null>> = {
  needs_you: ledgerActions,
  waiting: ledgerActions,
  meeting: ledgerActions,
  jira: ledgerActions,
  slack: ledgerActions,
  github: ledgerActions,
  // A sign-in code is a secret with a short life. It never goes to Albatross or into a task.
  code: (item) =>
    item.facts?.closed
      ? [openPlace(item)]
      : [action('copy_code'), openPlace(item), action('done'), action('not_mine')],
  mail_row: (item, clock) => [
    ...(item.facts?.needsReply
      ? [action(item.facts.draftReady ? 'open_draft' : 'reply'), action('archive'), remind(clock)]
      : [action('archive'), remind(clock), action('reply')]),
    action('make_task'),
    action('ask'),
    action('trash'),
  ],
  mail_open: (item, clock) => [
    action(item.facts?.draftReady ? 'open_draft' : 'reply'),
    action('archive'),
    remind(clock),
    action('make_task'),
    action('ask'),
    action('trash'),
  ],
  draft: () => [action('review_send'), action('make_task'), action('ask'), action('discard')],
  failed_send: (item) =>
    item.facts?.outcome === 'uncertain'
      ? [
          // It can already be out. A second send comes only after the user looks.
          action('open_mail', { label: 'Check Sent', via: 'The Sent folder' }),
          action('send_again'),
          action('make_task'),
          action('ask'),
        ]
      : [action('send_again'), action('make_task'), action('ask'), action('discard')],
  scheduled_send: () => [action('cancel_send'), action('open_mail'), action('make_task'), action('ask')],
  snoozed_mail: (_item, clock) => [
    action('back_to_inbox'),
    action('open_mail'),
    remind(clock),
    action('ask'),
  ],
  event: eventActions,
  schedule_line: eventActions,
  task: (item, clock) =>
    item.facts?.completed
      ? [action('reopen'), action('open_task'), action('ask')]
      : [
          action('complete'),
          action('remind', {
            label: 'Move to another day',
            done: 'Moved',
            options: remindOptions(clock, undefined, 'Move to').filter(
              (option) => option.id !== 'later_today',
            ),
          }),
          action('open_task'),
          item.facts?.inAlbatross ? action('open_work') : null,
          action('ask'),
        ],
  file: (item) => [
    action('open_file'),
    action('make_task'),
    item.url ? action('open_source', { label: `Open in ${item.place || 'its app'}` }) : null,
    action('ask'),
  ],
  agent_result: (item) => {
    const open = item.workId ? action('open_work') : null;
    if (item.facts?.outcome === 'failed') return [action('retry'), open, action('ask'), action('dismiss')];
    if (item.facts?.outcome === 'working')
      return [action('open_work', { label: 'See progress' }), action('ask')];
    return [action('review', { label: 'Review result' }), open, action('ask'), action('dismiss')];
  },
  approval: (item) => [
    action('approve'),
    action('refuse'),
    item.workId ? action('open_work') : null,
    action('ask', { label: 'Ask Albatross to change it' }),
  ],
  question: (item) => [
    action('answer'),
    item.workId ? action('open_work') : null,
    action('make_task'),
    action('ask', { label: 'Ask Albatross to find out' }),
  ],
  contact: (item) => [
    action('write', item.from ? { label: `Write to ${shortName(item.from)}` } : {}),
    action('find_mail'),
    action('make_task'),
    action('ask', { label: 'Ask where things stand' }),
  ],
  fact: (item) => [
    action('ask', { label: 'Ask about this' }),
    action('make_task'),
    item.workId ? action('open_work') : null,
    openPlace(item),
  ],
};

const LAST: ReadonlySet<ItemActionId> = new Set(['not_mine', 'dismiss', 'trash', 'discard']);

/**
 * The actions of one item, best first. Each action is there one time. An
 * action that puts the item away is at the end, apart from the rest.
 */
export function itemActions(item: ItemSubject, clock: ItemClock): ItemAction[] {
  const seen = new Set<ItemActionId>();
  const secret = isSecretItem(item);
  const own = RULES[item.kind](item, clock);
  // Work that started on an item stays one step away, on every kind of item.
  const work = item.workId && !own.some((entry) => entry?.id === 'open_work') ? [action('open_work')] : [];
  const list = [...own, ...work].filter((entry): entry is ItemAction => {
    if (!entry || seen.has(entry.id) || (secret && SHARES_ITEM.has(entry.id))) return false;
    seen.add(entry.id);
    return true;
  });
  if (!list.length) return secret ? [] : [action('ask')];
  const [best, ...rest] = list;
  return [
    best,
    ...rest.filter((entry) => !LAST.has(entry.id)),
    ...rest.filter((entry) => LAST.has(entry.id)),
  ];
}
