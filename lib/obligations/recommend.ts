// The picks of Home (docs/recommendations.md). Pure: it takes the open items,
// the compact calendar, and what the user did before, and gives each item its
// place, its order, one reason with its source fact, and one next step.
//
// No model runs here and no model writes a word. A reason is a quote of the
// source, an event of the calendar, or a state that the source reports.

import { horizonClock } from '@/lib/albatross/horizon';
import {
  OBLIGATION_SOURCE_LABELS,
  type ObligationSource,
  type ObligationView,
  type Recommendation,
  type RecommendationFact,
  type RecommendedStep,
} from './contract';
import { localDate, usableZone, ymd } from './evidence';
import {
  type CalendarEventFacts,
  clip,
  otherPeople,
  ownParticipant,
  PROMISED,
  type RowEvidence,
} from './rules';

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;
const WHAT_CHARS = 160;
const QUOTE_CHARS = 130;

/** One event of the next days, as the snapshot keeps it (convex userDocs `needsYouAgenda`). */
export interface AgendaEvent {
  id: string;
  title: string;
  startAt: number;
  endAt: number;
  /** The addresses of the other people, lower case. */
  people: string[];
  /** The user holds the time: the user organizes the event or said yes. */
  held: boolean;
}

/** What the user did with the items of one sender. */
export interface SenderSignals {
  /** Not mine. */
  notMine?: number;
  /** Done or a sent reply. */
  handled?: number;
  /** Closed by age, and the user did nothing. */
  ignored?: number;
  at: number;
}

export interface RecommendItem {
  view: ObligationView;
  evidence?: RowEvidence;
  /** The time of the source message or item. */
  sourceAt?: number;
}

export interface RecommendInput {
  items: readonly RecommendItem[];
  events: readonly AgendaEvent[];
  signals: Readonly<Record<string, SenderSignals>>;
  now: number;
  timezone: string;
}

/**
 * The key of a sender in the signals: the address, or the source with the
 * name. An item that names only its app ("Slack") has no sender, so it gives
 * none: one Not mine must not count against every item of the app.
 */
export function senderSignalKey(row: {
  source: ObligationSource;
  asker: string;
  askerAddress?: string;
}): string | undefined {
  const name = row.asker.trim();
  if (!row.askerAddress && (!name || name === OBLIGATION_SOURCE_LABELS[row.source])) return undefined;
  return (row.askerAddress || `${row.source}:${name}`).trim().toLowerCase().slice(0, 200);
}

/** Events that the snapshot keeps, and how far ahead. */
export const AGENDA_EVENTS = 100;
export const AGENDA_WINDOW_MS = 8 * DAY_MS;
const AGENDA_PEOPLE = 8;
/** Senders that the signals keep, and for how long. */
const SIGNAL_SENDERS = 300;
const SIGNAL_MAX_AGE_MS = 90 * DAY_MS;
const SAME_TAP_MS = 10_000;

/** The compact form of one calendar event, or null when it takes no time of the user. */
export function agendaEvent(event: CalendarEventFacts, selfAddresses: readonly string[]): AgendaEvent | null {
  if (/^cancel/i.test(event.status || '') || event.allDay) return null;
  const own = ownParticipant(event, selfAddresses);
  if (own?.status === 'no') return null;
  const organizer = String(event.organizer?.email || '').toLowerCase();
  const people = otherPeople(event, selfAddresses)
    .map((person) => String(person.email).trim().toLowerCase())
    .slice(0, AGENDA_PEOPLE);
  return {
    id: event.providerEventId,
    title: clip(event.title || '(no title)', 120),
    startAt: event.startAt,
    endAt: event.endAt,
    people,
    held: own?.status === 'yes' || !organizer || selfAddresses.includes(organizer),
  };
}

/** The kept events after a calendar change: `events` replaces or adds, `gone` removes. */
export function mergeAgenda(
  kept: readonly AgendaEvent[],
  changes: { events: readonly AgendaEvent[]; gone: readonly string[] },
  now: number,
): AgendaEvent[] {
  const byId = new Map(kept.map((event) => [event.id, event]));
  for (const id of changes.gone) byId.delete(id);
  for (const event of changes.events) byId.set(event.id, event);
  return [...byId.values()]
    .filter((event) => event.endAt > now && event.startAt <= now + AGENDA_WINDOW_MS)
    .sort((a, b) => a.startAt - b.startAt || a.id.localeCompare(b.id))
    .slice(0, AGENDA_EVENTS);
}

export type SignalKind = 'notMine' | 'handled' | 'ignored';

/** The signals after one more (or, for Undo, one less) of a kind for a sender. */
export function countSignal(
  signals: Readonly<Record<string, SenderSignals>>,
  key: string,
  kind: SignalKind,
  by: 1 | -1,
  now: number,
): Readonly<Record<string, SenderSignals>> {
  const saved = signals[key];
  // Old answers do not count again because a new one came.
  const row = saved && now - saved.at < SIGNAL_MAX_AGE_MS ? saved : { at: now };
  // One Not mine on a row of five notices closes five items, and that is one
  // answer about the sender. Two quick answers can count as one: the rules then
  // wait for one more before they hide a sender. For Done only "any" counts.
  if (by === 1 && kind !== 'handled' && (row[kind] ?? 0) > 0 && now - row.at < SAME_TAP_MS) return signals;
  const next = { ...signals, [key]: { ...row, [kind]: Math.max(0, (row[kind] ?? 0) + by), at: now } };
  return Object.fromEntries(
    Object.entries(next)
      .filter(([, entry]) => now - entry.at < SIGNAL_MAX_AGE_MS)
      .sort(([, a], [, b]) => b.at - a.at)
      .slice(0, SIGNAL_SENDERS),
  );
}

/** Not mine this many times, with nothing handled, keeps the sender off Home. */
const NOT_MINE_LIMIT = 2;
/** This many untouched requests of one service keep it off Home. */
const IGNORED_LIMIT = 3;
const IGNORED_AFTER_MS = 3 * DAY_MS;
/** An open question to another person comes to Home after this time without a date. */
const FOLLOW_UP_MS = 4 * DAY_MS;
/** An invitation comes to Home when its event starts in this time, or when it overlaps. */
const RSVP_HOME_MS = 3 * DAY_MS;
/** Below this confidence an item stays on the full page. */
export const HOME_CONFIDENCE = 0.6;
/** A limit this far away can wait on the full page. */
const FAR_DUE_MS = 7 * DAY_MS;
/** A meeting with more people says nothing about one question. */
const SMALL_MEETING = 6;

const LOCALE = 'en-US';

function words(at: number, zone: string, options: Intl.DateTimeFormatOptions) {
  return new Intl.DateTimeFormat(LOCALE, { ...options, timeZone: zone }).format(at);
}

const clock = (at: number, zone: string) =>
  words(at, zone, { hour: 'numeric', minute: '2-digit' }).replace(':00', '');
const hourOf = (at: number, zone: string) =>
  Number(words(at, zone, { hour: 'numeric', hourCycle: 'h23' })) +
  Number(words(at, zone, { minute: 'numeric' })) / 60;
const longDay = (at: number, zone: string) => words(at, zone, { month: 'long', day: 'numeric' });

interface Days {
  zone: string;
  now: number;
  startOfToday: number;
  startOfTomorrow: number;
  /** Whole local days from today to `at`. */
  distance: (at: number) => number;
}

function daysAt(now: number, timezone: string): Days {
  const zone = usableZone(timezone);
  const horizon = horizonClock(zone);
  const midnight = (at: number, offset = 0) => {
    const day = horizon.today(at);
    return horizon.midnight(day.year, day.month, day.day + offset);
  };
  const startOfToday = midnight(now);
  return {
    zone,
    now,
    startOfToday,
    startOfTomorrow: midnight(now, 1),
    distance: (at) => Math.round((midnight(at) - startOfToday) / DAY_MS),
  };
}

/** "today", "yesterday", "5 days ago". */
function ago(at: number, days: Days): string {
  const distance = -days.distance(at);
  if (distance <= 0) return 'today';
  return distance === 1 ? 'yesterday' : `${distance} days ago`;
}

/** "today", "since yesterday", "since Monday", "since October 30". */
function since(at: number, days: Days): string {
  const distance = -days.distance(at);
  if (distance <= 0) return 'today';
  if (distance === 1) return 'since yesterday';
  return `since ${distance < 7 ? words(at, days.zone, { weekday: 'long' }) : longDay(at, days.zone)}`;
}

/** "today at 2 PM", "tomorrow at 2 PM", "on Thursday at 2 PM". */
function moment(at: number, days: Days): string {
  const distance = days.distance(at);
  const day =
    distance === 0
      ? 'today'
      : distance === 1
        ? 'tomorrow'
        : distance < 7
          ? `on ${words(at, days.zone, { weekday: 'long' })}`
          : `on ${longDay(at, days.zone)}`;
  return `${day} at ${clock(at, days.zone)}`;
}

// ---- The event that a source names as its limit ------------------------------

const EVENT_WORDS =
  /\b(?:before|ahead|of|in|time|for|ready|we|meet|talk|speak|our|the|your|this|on|today'?s?|tomorrow'?s?|call|meeting|review|sync|demo|interview|presentation|session|workshop|stand-?up|kick-?off|lunch|dinner|appointment|sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/gi;
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/**
 * The event of "before we meet on Thursday" or "before the board call". The
 * name in the words must be in the title. Without a name, the asker must be
 * in the event. No such event gives none: the words alone are no time.
 */
export function eventForLimit(
  limit: string,
  item: { askerAddress?: string; at: number },
  events: readonly AgendaEvent[],
  now: number,
  timezone: string,
): AgendaEvent | undefined {
  const zone = usableZone(timezone);
  const text = limit.toLowerCase();
  const said = localDate(item.at, zone);
  const weekday = WEEKDAYS.findIndex((day) => text.includes(day));
  let day: string | undefined;
  if (weekday >= 0) {
    said.setUTCDate(said.getUTCDate() + ((weekday - said.getUTCDay() + 7) % 7));
    day = ymd(said);
  } else if (/\btoday\b/.test(text)) day = ymd(said);
  else if (/\btomorrow\b/.test(text)) {
    said.setUTCDate(said.getUTCDate() + 1);
    day = ymd(said);
  }
  const named = text
    .replace(EVENT_WORDS, ' ')
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length > 1);
  return [...events]
    .sort((a, b) => a.startAt - b.startAt)
    .find((event) => {
      if (event.startAt <= now || event.startAt > item.at + 8 * DAY_MS) return false;
      if (day && ymd(localDate(event.startAt, zone)) !== day) return false;
      // Whole words: "the board call" is not the "Onboarding" call.
      const title = new Set(event.title.toLowerCase().split(/[^\p{L}\p{N}]+/u));
      if (named.length) return named.every((word) => title.has(word) || title.has(`${word}s`));
      return Boolean(item.askerAddress && event.people.includes(item.askerAddress.toLowerCase()));
    });
}

// ---- One item ----------------------------------------------------------------

interface Judged {
  item: RecommendItem;
  view: ObligationView;
  evidence: RowEvidence;
  sourceAt: number;
  due?: NonNullable<Recommendation['due']>;
  /** The limit for the order when the row has a due time and no words for it. */
  dueAt?: number;
  /** The event that the words name as the limit. */
  limitEvent?: AgendaEvent;
  overlap?: AgendaEvent;
  meeting?: AgendaEvent;
  /** The user passes over this sender. */
  passedOver: boolean;
  confidence: number;
  home: boolean;
  /** How soon it needs the user, in days. A smaller number comes first. */
  pressure: number;
  /** A chat message that only points to another item: "I just sent you an email about it". */
  pointer?: boolean;
}

function isService(view: ObligationView, evidence: RowEvidence) {
  return view.source === 'mail' && !evidence.promise && (view.kind === 'change' || view.kind === 'action');
}

function quoteFact(judged: Pick<Judged, 'view' | 'sourceAt'>, text: string, at?: number, messageId?: string) {
  const { view } = judged;
  return {
    kind: 'quote' as const,
    text,
    source: view.source,
    sourceKey: view.sourceKey,
    ...((messageId ?? view.messageId) ? { messageId: messageId ?? view.messageId } : {}),
    at: at ?? judged.sourceAt,
  };
}

function eventFact(view: ObligationView, event: Pick<AgendaEvent, 'id' | 'title' | 'startAt'>) {
  return {
    kind: 'event' as const,
    text: event.title,
    source: 'calendar' as const,
    sourceKey:
      view.source === 'calendar' && view.eventId === event.id ? view.sourceKey : `calendar:${event.id}`,
    eventId: event.id,
    at: event.startAt,
  };
}

function stateFact(view: ObligationView, text: string, at?: number): RecommendationFact {
  return {
    kind: 'state',
    text,
    source: view.source,
    sourceKey: view.sourceKey,
    ...(at !== undefined ? { at } : {}),
  };
}

function judge(
  item: RecommendItem,
  input: RecommendInput,
  days: Days,
  untouched: Map<string, number>,
): Judged {
  const { view } = item;
  const evidence = item.evidence ?? {};
  const sourceAt = item.sourceAt ?? view.createdAt;
  const { events, now } = input;
  const base = { view, sourceAt };
  let due: Judged['due'];
  let limitEvent: AgendaEvent | undefined;
  if (view.kind === 'code' && view.code?.expiresAt !== undefined) {
    due = {
      at: view.code.expiresAt,
      wholeDay: false,
      fact: stateFact(view, 'The code expires', view.code.expiresAt),
    };
  } else if (view.eventStart !== undefined && (view.kind === 'rsvp' || view.kind === 'prepare')) {
    const event = {
      id: view.eventId ?? '',
      title: view.sourceLabel || view.title,
      startAt: view.eventStart,
    };
    due = { at: view.eventStart, wholeDay: false, fact: eventFact(view, event) };
  } else {
    if (evidence.eventLimit)
      limitEvent = eventForLimit(
        evidence.eventLimit,
        { askerAddress: view.askerAddress, at: evidence.eventLimitAt ?? sourceAt },
        events,
        now,
        input.timezone,
      );
    // The due date field of a tracker is a fact, so the words of the issue do not change it.
    if (view.dueAt !== undefined && evidence.dueField)
      due = {
        at: view.dueAt,
        wholeDay: true,
        fact: stateFact(view, `Due date in ${OBLIGATION_SOURCE_LABELS[view.source]}`, view.dueAt),
      };
    else if (limitEvent) due = { at: limitEvent.startAt, wholeDay: false, fact: eventFact(view, limitEvent) };
    else if (view.dueAt !== undefined && evidence.dueText)
      due = {
        at: view.dueAt,
        wholeDay: evidence.dueWholeDay !== false,
        fact: quoteFact(base, evidence.dueText, evidence.dueSaidAt, evidence.dueMessageId),
      };
  }
  const dueAt = due?.at ?? view.dueAt;
  const overlap =
    view.kind === 'rsvp' && view.eventStart !== undefined
      ? events.find((event) => {
          if (event.id === view.eventId || !event.held) return false;
          const own = events.find((entry) => entry.id === view.eventId);
          const start = view.eventStart ?? 0;
          return event.startAt < (own?.endAt ?? start + 30 * 60_000) && event.endAt > start;
        })
      : undefined;
  const address = view.askerAddress?.toLowerCase();
  const meeting =
    address && (view.kind === 'reply' || view.kind === 'action' || view.kind === 'waiting')
      ? events.find(
          (event) =>
            event.held &&
            event.startAt > now &&
            event.startAt < days.startOfTomorrow &&
            event.people.length <= SMALL_MEETING &&
            event.people.includes(address),
        )
      : undefined;

  const key = senderSignalKey(view);
  const saved = key ? input.signals[key] : undefined;
  const signal = saved && now - saved.at < SIGNAL_MAX_AGE_MS ? saved : undefined;
  const handled = signal?.handled ?? 0;
  const passedOver =
    handled === 0 &&
    view.kind !== 'code' &&
    ((signal?.notMine ?? 0) >= NOT_MINE_LIMIT ||
      (isService(view, evidence) &&
        !evidence.problem &&
        (signal?.ignored ?? 0) + (untouched.get(key ?? '') ?? 0) >= IGNORED_LIMIT));
  const stated = evidence.named || evidence.promise ? Math.max(view.probability, 0.8) : view.probability;
  const confidence = Math.round((passedOver ? stated / 2 : stated) * 100) / 100;

  const judged: Judged = {
    item,
    view,
    evidence,
    sourceAt,
    ...(due ? { due } : {}),
    ...(dueAt !== undefined ? { dueAt } : {}),
    ...(limitEvent ? { limitEvent } : {}),
    ...(overlap ? { overlap } : {}),
    ...(meeting ? { meeting } : {}),
    passedOver,
    confidence,
    home: false,
    pressure: 0,
  };
  judged.pressure = pressureOf(judged, days);
  judged.home = !passedOver && confidence >= HOME_CONFIDENCE && belongsOnHome(judged, now);
  return judged;
}

/** Some kinds need more than a clear answer: they come to Home only when the time is right. */
function belongsOnHome({ view, evidence, dueAt, sourceAt, overlap }: Judged, now: number): boolean {
  // A limit in a week or more waits on the full page, unless something hangs on it.
  if (dueAt !== undefined && dueAt - now >= FAR_DUE_MS && !evidence.reason && view.kind !== 'rsvp')
    return false;
  switch (view.kind) {
    // Another person has it: only a late answer is work for the user.
    case 'waiting':
      return dueAt !== undefined ? dueAt < now : now - sourceAt >= FOLLOW_UP_MS;
    case 'rsvp':
      return Boolean(overlap) || (view.eventStart ?? 0) - now <= RSVP_HOME_MS;
    // A change that is no problem is news, not work.
    case 'change':
      return Boolean(evidence.problem) || view.pushLevel !== 'none' || dueAt !== undefined;
    default:
      return true;
  }
}

/**
 * How soon an item needs the user, in days. A due time counts first (the
 * owner's rule: due items lead). An item without one gets the place that its
 * consequence, its asker, and its age give it, so a question that blocks a
 * person does not fall under a list of dated notices.
 */
function pressureOf(judged: Judged, days: Days): number {
  const { view, evidence, dueAt, sourceAt } = judged;
  const { now } = days;
  if (view.kind === 'code') return 0;
  const consequence = Boolean(evidence.reason);
  const age = Math.max(0, now - sourceAt) / DAY_MS;
  const service = view.kind === 'change' || view.source === 'granola' || view.source === 'drive';
  let pressure: number;
  if (view.kind === 'waiting') pressure = dueAt !== undefined && dueAt < now ? 3 : 5;
  else if (dueAt !== undefined) {
    const distance = days.distance(dueAt);
    const weight = (consequence ? -0.1 : 0) + (service ? 0.05 : 0);
    // On one day, work that a person needs comes before an invitation to answer.
    const answer = view.kind === 'rsvp' ? 0.1 : 0;
    // A limit that passed long ago did not hold the user: it does not lead for ever.
    if (dueAt < now) pressure = now - dueAt > 7 * DAY_MS ? 2 : 0.05;
    else if (distance === 0) {
      const timed = Boolean(judged.due && !judged.due.wholeDay);
      const hours = timed ? (dueAt - now) / HOUR_MS : 10;
      // On one day the clock decides, and the weight only splits a tie: it is less than one minute.
      pressure = 0.15 + hours / 48 + weight * (timed ? 0.001 : 0.3) + answer;
    } else {
      // On a later day the clock decides too. A limit without a time is the end of the work day.
      const hour = judged.due && !judged.due.wholeDay ? hourOf(dueAt, days.zone) : 17;
      pressure = distance + hour / 48 + weight * 0.001;
    }
  } else if (view.kind === 'change') {
    pressure = !evidence.problem && view.pushLevel === 'none' ? 8 : evidence.problem === 'booking' ? 2 : 0.9;
    // After what is due in the next 3 days, and before a plain question.
  } else if (consequence) pressure = 3.6 - 0.04 * Math.min(age, 5);
  else if (view.kind === 'reply') pressure = 5 - 0.3 * Math.min(age, 7);
  else if (evidence.state === 'checks_failed') pressure = 6;
  else pressure = service ? 5.5 : 4.5;
  // The classifier read a near limit that the words do not give as a date.
  if (dueAt === undefined && view.kind !== 'waiting') {
    if (view.due === 'today') pressure = Math.min(pressure, age < 1 ? 0.5 : 2.5);
    else if (view.due === 'soon') pressure = Math.min(pressure, Math.max(1, 2.5 - age));
  }
  // The user can answer in the meeting. What has a near date still leads.
  if (judged.meeting && view.kind === 'reply') pressure = Math.min(pressure, 3.5);
  return pressure;
}

// ---- One matter ----------------------------------------------------------------

/** Letters and a number that are a name of something else, not an issue key. */
const NOT_A_KEY = /^key:(?:UTF|ISO|SHA|MD|COVID|GPT|RFC|HTTP|MP|FY|Q[1-4]|A|B|CVE|US|EU|UK)-/;

const COMMON_WORDS = new Set(
  'the and for you your our with this that from are can could would will please before after review prepare look over have has was not call meeting'.split(
    ' ',
  ),
);

function tokens(text: string): Set<string> {
  return new Set(
    text
      .toLowerCase()
      .split(/[^\p{L}\p{N}]+/u)
      .filter((word) => word.length > 1 && !COMMON_WORDS.has(word)),
  );
}

function shared(a: Set<string>, b: Set<string>) {
  return [...a].filter((word) => b.has(word)).length;
}

/** The number of a paper: an invoice, an order, or a booking. */
const NUMBERED = /^(?:invoice|order|booking|ticket|case|claim|policy):/;
/** A link to one issue or one pull request. */
const WORK_URL = /^url:.*\/(?:pull|pull-requests|merge_requests|issues|browse)\/[\w-]+/;

/** What an item is, and what its text names. */
interface MatterNames {
  /** The piece of work that this item is, by its kind. A row holds at most one of each. */
  task?: { kind: 'issue' | 'pull' | 'event'; id: string };
  /** Two items with one of these are the same item, or notices of one sender. */
  own: string[];
  /** The names that other items can point to. */
  known: string[];
  /** The names in the text of this item. */
  named: string[];
}

function matterNames(
  { view, evidence }: Judged,
  pulls: ReadonlyMap<string, number>,
  ownUrls: ReadonlySet<string>,
): MatterNames {
  if (view.kind === 'code') return { own: [], known: [], named: [] };
  const task: MatterNames['task'] =
    view.source === 'atlassian'
      ? { kind: 'issue', id: view.sourceKey }
      : view.source === 'github' || view.source === 'bitbucket'
        ? { kind: 'pull', id: view.sourceKey }
        : view.source === 'calendar'
          ? { kind: 'event', id: view.url ?? view.sourceKey }
          : undefined;
  const own = view.source === 'calendar' ? [] : [`source:${view.sourceKey}`];
  const known: string[] = [];
  const domain = view.askerAddress?.split('@')[1]?.toLowerCase() ?? '';
  // The notices of one sender: the same name at the same domain.
  if (view.kind === 'change')
    own.push(`sender:${view.accountId}:${view.asker.trim().toLowerCase()}:${domain}`);
  if (view.url) own.push(`url:${view.url}`);
  const issue =
    view.source === 'atlassian' ? /^[A-Z][A-Z0-9]*-\d+/.exec(view.sourceLabel ?? '')?.[0] : undefined;
  if (issue) own.push(`key:${issue}`);
  // Two repositories can have the same number, and then "PR 412" is not clear.
  const pull = pullNumber(view);
  if (pull && pulls.get(pull) === 1) own.push(`pr:${pull}`);
  // Two events can have one title, so a title is a name to point to and no identity.
  if (view.kind === 'rsvp' && view.sourceLabel) known.push(`event:${view.sourceLabel.toLowerCase()}`);
  const all = (evidence.refs ?? []).filter((ref) => !NOT_A_KEY.test(ref));
  // "Ticket OPS-101" is one name, not a key and a ticket number.
  const refs = all.filter((ref) => !NUMBERED.test(ref) || !all.includes(`key:${ref.replace(NUMBERED, '')}`));
  // A message about two issues is about neither of them alone, also when only one is open.
  // An issue and an invoice are two pieces of work too.
  const several =
    ['key:', 'pr:', 'event:'].some((kind) => refs.filter((ref) => ref.startsWith(kind)).length > 1) ||
    (refs.some((ref) => NUMBERED.test(ref)) && refs.some((ref) => /^(?:key|pr|event):/.test(ref)));
  const works = refs.filter((ref) => WORK_URL.test(ref)).length;
  const named = (!task && (several || works > 1) ? [] : refs).flatMap((ref) => {
    // An issue that names another issue is still its own work, and so is a pull request.
    if (ref.startsWith('key:')) return issue ? [] : [ref];
    if (ref.startsWith('pr:')) return pull || pulls.get(ref.slice(3)) !== 1 ? [] : [ref];
    // A link joins only to the item that it opens, never to another mention.
    if (ref.startsWith('url:')) return ownUrls.has(ref.slice(4)) ? [ref] : [];
    if (ref.startsWith('event:')) return [ref];
    // An invoice or order number means something only at its own company.
    return domain ? [`${ref}@${domain}`] : [];
  });
  return {
    ...(task ? { task } : {}),
    own,
    known: [...own, ...known],
    named: named.filter((ref) => !own.includes(ref)),
  };
}

/** Words that each message can hold, so two messages that share them are not about one thing. */
const SMALL_WORDS = new Set(
  'about after again also another any anything asap back because been being both check chance come could does done each else email even ever everything first from give going good have hello here into just know last later least left like little long look made mail make many maybe message mind more most much must need needs next only other over please point question quick quickly really reply right same send sent should since some something soon still sure take tell than thank thanks that their them then there these they thing things this those time today tomorrow tonight under until update very want wants week weeks well were what when where which while will with work would yesterday your yours monday tuesday wednesday thursday friday saturday sunday morning afternoon evening noon'.split(
    ' ',
  ),
);

/** The words of a text that name something. */
function namingWords(text: string): Set<string> {
  return new Set([...tokens(text)].filter((word) => word.length > 3 && !SMALL_WORDS.has(word)));
}

const POINTS_TO_MAIL =
  /\b(?:e-?mailed you|(?:sent|send|dropped) you (?:an?|the) (?:e-?mail|mail|note)|(?:my|the|an?) (?:e-?mail|mail) (?:about|on|re)\b|in your inbox)/i;
const POINTER_WINDOW_MS = 2 * DAY_MS;

/** True when two texts name different issues, pull requests, or numbers of one kind. */
function otherMatter(a: readonly string[] = [], b: readonly string[] = []) {
  const kindOf = (ref: string) => ref.slice(0, ref.indexOf(':'));
  const named = (refs: readonly string[]) =>
    refs.filter((ref) => kindOf(ref) !== 'url' && !NOT_A_KEY.test(ref));
  return named(a).some((ref) => {
    const same = named(b).filter((entry) => kindOf(entry) === kindOf(ref));
    return same.length > 0 && !same.includes(ref);
  });
}

/** The item that a chat message is about, or -1. The person must be the same, and the words must agree. */
function pointsTo(judged: Judged, all: readonly Judged[]): number {
  const { view, sourceAt } = judged;
  if (view.source !== 'slack' || !view.asker.trim()) return -1;
  const text = `${view.title} ${view.excerpt ?? ''}`;
  const own = namingWords(text);
  const name = view.asker.trim().toLowerCase();
  // "I just sent you an email" needs one shared name of a thing. Without it, the words must agree closely.
  const needed = POINTS_TO_MAIL.test(text) ? 1 : 5;
  const people = tokens(name);
  let best = -1;
  let most = needed - 1;
  all.forEach((other, index) => {
    if (other.view.kind === 'code') return;
    const written = `${other.view.title} ${other.view.excerpt ?? ''}`;
    // A document names the person in its text. A mail and a comment have an author.
    const same =
      other.view.asker.trim().toLowerCase() === name ||
      (other.view.source === 'drive' && written.toLowerCase().includes(name));
    if (!same || (other.view.source !== 'mail' && other.view.source !== 'drive')) return;
    if (Math.abs(other.sourceAt - sourceAt) > POINTER_WINDOW_MS) return;
    const words = namingWords(`${written} ${other.view.sourceLabel ?? ''}`);
    const count = [...own].filter((word) => words.has(word) && !people.has(word)).length;
    if (count > most) {
      most = count;
      best = index;
    }
  });
  return best;
}

/** The number of a pull request in the label of its row, "northwind/web #482". */
function pullNumber(view: ObligationView): string | undefined {
  if (view.source !== 'github' && view.source !== 'bitbucket') return undefined;
  return /#(\d+)$/.exec(view.sourceLabel ?? '')?.[1];
}

function groupMatters(all: Judged[]): Judged[][] {
  const parent = all.map((_, index) => index);
  const find = (index: number): number => {
    let at = index;
    while (parent[at] !== at) at = parent[at] = parent[parent[at]];
    return at;
  };
  const pulls = new Map<string, number>();
  for (const { view } of all) {
    const number = pullNumber(view);
    if (number) pulls.set(number, (pulls.get(number) ?? 0) + 1);
  }
  const ownUrls = new Set(all.flatMap(({ view }) => (view.url ? [view.url] : [])));
  const names = all.map((judged) => matterNames(judged, pulls, ownUrls));
  // Done closes the whole row, so no chain of names puts two issues, two pull
  // requests, or two events in one row.
  const tasks = new Map(names.map(({ task }, index) => [index, task ? { [task.kind]: task.id } : {}]));
  const join = (index: number, other: number) => {
    const [from, to] = [find(index), find(other)];
    if (from === to) return;
    const [a, b] = [tasks.get(from) as Record<string, string>, tasks.get(to) as Record<string, string>];
    if (Object.keys(a).some((kind) => b[kind] !== undefined && b[kind] !== a[kind])) return;
    parent[from] = to;
    tasks.set(to, { ...a, ...b });
  };
  const byOwn = new Map<string, number>();
  const known = new Map<string, number[]>();
  names.forEach((entry, index) => {
    for (const key of entry.own) {
      const other = byOwn.get(key);
      if (other === undefined) byOwn.set(key, index);
      else join(index, other);
    }
    for (const key of entry.known) known.set(key, [...(known.get(key) ?? []), index]);
  });
  // Done on a row closes each item of it, so an item joins only when its words
  // point to one matter. "Can you compare OPS-101 and OPS-202?" stays alone.
  const byName = new Map<string, number[]>();
  const pointTo = (index: number) => {
    const { named } = names[index];
    const targets = new Set(
      named
        .flatMap((ref) => known.get(ref) ?? [])
        .map(find)
        .filter((root) => root !== find(index)),
    );
    if (targets.size === 1) join(index, [...targets][0]);
    if (targets.size) return;
    // No open item has the name: two messages that give the same names are one matter.
    // One that names an invoice and an order can ask for two things, so it does
    // not join a message about the invoice alone.
    const single = named.filter((ref) => !ref.startsWith('event:') && !ref.startsWith('url:'));
    const kinds = new Set(single.map((ref) => ref.slice(0, ref.indexOf(':'))));
    if (!single.length || kinds.size < single.length || single.some((ref) => known.has(ref))) return;
    const key = [...single].sort().join(' ');
    byName.set(key, [...(byName.get(key) ?? []), index]);
  };
  const isPull = (index: number) => Boolean(pullNumber(all[index].view));
  // A pull request joins its issue first, so a message that names both sees one
  // matter. Two pull requests for one issue are two reviews.
  const pullsOf = new Map<string, number>();
  names.forEach(({ named }, index) => {
    if (isPull(index)) for (const ref of named) pullsOf.set(ref, (pullsOf.get(ref) ?? 0) + 1);
  });
  all.forEach((_, index) => {
    if (isPull(index) && names[index].named.every((ref) => pullsOf.get(ref) === 1)) pointTo(index);
  });
  all.forEach((_, index) => {
    if (!isPull(index)) pointTo(index);
  });
  for (const [first, ...others] of byName.values()) for (const other of others) join(other, first);
  // Work for a meeting joins the preparation of that meeting when both name the
  // same thing. Two requests for one meeting are two pieces of work, so neither joins.
  const forMeeting = new Map<number, number[]>();
  all.forEach((judged, index) => {
    if (!judged.limitEvent) return;
    const prepare = all.findIndex(
      // A repeated event has one id for the series, so the start names the instance.
      ({ view }) =>
        view.kind === 'prepare' &&
        view.eventStart === judged.limitEvent?.startAt &&
        view.sourceLabel === judged.limitEvent?.title,
    );
    if (prepare < 0) return;
    const other = all[prepare].view;
    if (shared(tokens(judged.view.title), tokens(`${other.title} ${other.excerpt ?? ''}`)) >= 2)
      forMeeting.set(prepare, [...(forMeeting.get(prepare) ?? []), index]);
  });
  for (const [prepare, work] of forMeeting) if (new Set(work.map(find)).size === 1) join(work[0], prepare);
  // A chat message about a mail or a document of the same person is one matter with it.
  all.forEach((judged, index) => {
    const target = pointsTo(judged, all);
    if (target < 0 || otherMatter(judged.evidence.refs, all[target].evidence.refs)) return;
    // The mail leads the message about it. The person who asks leads the document.
    (all[target].view.source === 'mail' ? judged : all[target]).pointer = true;
    join(index, target);
  });
  const groups = new Map<number, Judged[]>();
  all.forEach((judged, index) => {
    const root = find(index);
    const group = groups.get(root);
    if (group) group.push(judged);
    else groups.set(root, [judged]);
  });
  return [...groups.values()].map((group) =>
    group.sort(
      (a, b) =>
        Number(b.home) - Number(a.home) ||
        Number(Boolean(a.pointer)) - Number(Boolean(b.pointer)) ||
        // What the user must do leads the notice about it.
        Number(a.view.kind === 'change') - Number(b.view.kind === 'change') ||
        Number(a.view.kind === 'prepare') - Number(b.view.kind === 'prepare') ||
        a.pressure - b.pressure ||
        b.sourceAt - a.sourceAt ||
        a.view.id.localeCompare(b.view.id),
    ),
  );
}

// ---- The words -----------------------------------------------------------------

function whatLine({ view, evidence }: Judged): string {
  if (view.kind === 'waiting') return clip(`Follow up with ${view.asker}: “${view.title}”`, WHAT_CHARS);
  // The line stands alone here, so it names the person too.
  if (evidence.promise) return clip(view.title.replace(PROMISED, `${PROMISED} ${view.asker}`), WHAT_CHARS);
  return clip(view.title, WHAT_CHARS);
}

/** The mention that opens a chat message. The reader knows their own name. */
const MENTION = /^@[\p{L}\p{N}_.'-]+(?:\s+\p{Lu}[\p{L}'-]+)?[,:]?\s+/u;

interface Reason {
  text: string;
  fact: RecommendationFact;
}

/** Why it matters now: the strongest one or two facts, the strongest first. */
function reasonsFor(lead: Judged, group: Judged[], days: Days): Reason[] {
  const { view, evidence, sourceAt } = lead;
  const reasons: Reason[] = [];
  const add = (text: string, fact: RecommendationFact) => reasons.push({ text, fact });
  const quoted = group.find(
    (entry) => !entry.pointer && entry.evidence.reason && entry.evidence.reason !== view.title,
  );
  const quote = () => {
    if (!quoted) return;
    const text = clip((quoted.evidence.reason ?? '').replace(MENTION, ''), QUOTE_CHARS);
    add(`“${text}”`, quoteFact(quoted, text, quoted.evidence.reasonAt, quoted.evidence.reasonMessageId));
  };
  if (view.kind === 'code') return reasons;
  if (lead.overlap) {
    const { overlap } = lead;
    add(
      `Overlaps “${clip(overlap.title, 60)}” at ${clock(overlap.startAt, days.zone)}, which you accepted.`,
      eventFact(view, overlap),
    );
    return reasons;
  }
  if (view.kind === 'prepare') {
    if (view.eventStart !== undefined)
      add(`Starts ${moment(view.eventStart, days)}.`, lead.due?.fact ?? stateFact(view, 'Starts'));
    quote();
    return reasons;
  }
  if (view.kind === 'rsvp') {
    if (lead.due)
      add(`${view.asker} waits for your answer. It starts ${moment(lead.due.at, days)}.`, lead.due.fact);
    return reasons;
  }
  if (view.kind === 'waiting') {
    if (lead.due && lead.due.at < days.now)
      add(
        `That was due on ${words(lead.due.at, days.zone, { weekday: 'long', month: 'long', day: 'numeric' })}.`,
        lead.due.fact,
      );
    else add(`Open since ${longDay(sourceAt, days.zone)}.`, stateFact(view, 'Sent', sourceAt));
    return reasons;
  }
  const notices = group.filter((entry) => entry.view.kind === 'change');
  const threads = new Set(notices.map((entry) => entry.view.sourceKey));
  if (threads.size > 1) {
    const first = Math.min(...notices.map((entry) => entry.sourceAt));
    add(`${threads.size} notices ${since(first, days)}.`, stateFact(view, `${threads.size} notices`, first));
  }
  quote();
  if (lead.limitEvent)
    add(
      `Before “${clip(lead.limitEvent.title, 60)}”, ${moment(lead.limitEvent.startAt, days)}.`,
      eventFact(view, lead.limitEvent),
    );
  const asks = evidence.asks ?? 1;
  if (asks > 1)
    add(
      `${view.asker} asked ${asks === 2 ? 'twice' : `${asks} times`} ${since(sourceAt, days)}.`,
      stateFact(view, `Asked ${asks} times`, sourceAt),
    );
  if (lead.meeting)
    add(`You meet ${view.asker} ${moment(lead.meeting.startAt, days)}.`, eventFact(view, lead.meeting));
  if (reasons.length) return reasons;
  // "Please reply YES to hold the slot" does not say which slot. The subject of the mail does.
  const line = namingWords(view.title);
  const topic = [...namingWords(evidence.topic ?? '')].some((word) => !line.has(word)) && evidence.topic;
  if (evidence.promise)
    add(`You wrote this ${ago(sourceAt, days)}.`, stateFact(view, 'You wrote this', sourceAt));
  else if (evidence.state === 'checks_failed')
    add('Checks failed on your branch.', stateFact(view, 'Checks failed', sourceAt));
  else if (evidence.state === 'review_requested')
    add(`${view.asker} waits for your review.`, stateFact(view, 'Review requested', sourceAt));
  else if (view.source === 'atlassian')
    if (evidence.named)
      // The tracker names the user as the assignee, or this is only an issue that asks for work.
      add('This issue is assigned to you.', stateFact(view, 'Assigned to you', sourceAt));
    else add(`Changed in Jira ${ago(sourceAt, days)}.`, stateFact(view, 'Changed', sourceAt));
  else if (view.source === 'granola')
    add(
      `From the notes of “${clip(view.sourceLabel || 'your meeting', 60)}”, ${ago(sourceAt, days)}.`,
      stateFact(view, 'Meeting notes', sourceAt),
    );
  else if (view.kind === 'change')
    add(`${view.asker} sent this ${ago(sourceAt, days)}.`, stateFact(view, 'Sent', sourceAt));
  else if (topic) add(`About “${clip(topic, 90)}”, asked ${ago(sourceAt, days)}.`, quoteFact(lead, topic));
  else add(`${view.asker} asked ${ago(sourceAt, days)}.`, stateFact(view, 'Asked', sourceAt));
  return reasons;
}

/** One line of at most two facts. */
function whyLineOf(reasons: Reason[]): { why?: string; fact?: RecommendationFact } {
  const [first, second] = reasons;
  if (!first) return {};
  const both = second ? `${first.text} ${second.text}` : first.text;
  // The quote or the event is the fact to cite, not the count beside it.
  const cited = reasons.slice(0, 2).find((reason) => reason.fact.kind === 'quote') ?? first;
  return both.length <= 170 ? { why: both, fact: cited.fact } : { why: first.text, fact: first.fact };
}

/** The one next step. Every label is in this list; no source text reaches a button. */
function stepFor({ view, evidence }: Judged): RecommendedStep {
  const mail = {
    ...(view.accountId ? { accountId: view.accountId } : {}),
    ...(view.threadId ? { threadId: view.threadId } : {}),
    ...(view.messageId ? { messageId: view.messageId } : {}),
  };
  const link = view.url ? { url: view.url } : {};
  if (view.kind === 'code') return { kind: 'copy_code', label: 'Copy code', prepared: true, ...mail };
  if (view.kind === 'rsvp')
    return {
      kind: 'rsvp',
      label: 'Answer',
      prepared: true,
      ...(view.accountId ? { accountId: view.accountId } : {}),
      ...(view.eventId ? { eventId: view.eventId } : {}),
      ...link,
    };
  if (view.kind === 'prepare')
    return {
      kind: 'open_event',
      label: 'Open event',
      prepared: false,
      ...(view.accountId ? { accountId: view.accountId } : {}),
      ...(view.eventId ? { eventId: view.eventId } : {}),
      ...link,
    };
  if (view.kind === 'reply' && view.source === 'mail')
    return { kind: 'reply', label: 'Reply', prepared: Boolean(view.draftReady), ...mail };
  if (view.source === 'mail')
    return {
      kind: 'open_thread',
      label: view.kind === 'waiting' ? 'Follow up' : 'Open mail',
      prepared: false,
      ...mail,
    };
  if (!view.url)
    return {
      kind: 'delegate',
      label: 'Start',
      prepared: false,
      ...(view.workId ? { workId: view.workId } : {}),
    };
  const label =
    evidence.state === 'review_requested'
      ? 'Review'
      : evidence.state === 'checks_failed'
        ? 'Open checks'
        : view.source === 'slack'
          ? 'Answer in Slack'
          : view.source === 'granola'
            ? 'Open notes'
            : view.source === 'drive'
              ? 'Open document'
              : 'Open item';
  return { kind: 'open_link', label, prepared: false, url: view.url };
}

/** A stated limit of the matter wins over the age of its other notices. */
function groupPressure(group: Judged[]): number {
  const dated = group.filter((entry) => entry.due);
  return Math.min(...(dated.length ? dated : group).map((entry) => entry.pressure));
}

/** The items that need an answer now: open, or put off to a time that passed. */
function isActive(view: ObligationView, now: number) {
  if (view.state === 'snoozed') return (view.snoozedUntil ?? 0) <= now;
  return view.state === 'open';
}

/**
 * The recommendation of each open item, by id. Items about one matter get
 * one place: the lead names the others in `related`, and each of the others
 * is `list`, after the lead.
 */
export function recommend(input: RecommendInput): Map<string, Recommendation> {
  const days = daysAt(input.now, input.timezone);
  const active = input.items.filter((item) => isActive(item.view, input.now));
  const untouched = new Map<string, number>();
  for (const { view, evidence, sourceAt } of active) {
    if (!isService(view, evidence ?? {}) || input.now - (sourceAt ?? view.createdAt) < IGNORED_AFTER_MS)
      continue;
    const key = senderSignalKey(view);
    if (key) untouched.set(key, (untouched.get(key) ?? 0) + 1);
  }
  const groups = groupMatters(active.map((item) => judge(item, input, days, untouched)));
  const ranked = groups
    .map((group) => ({ group, lead: group[0], pressure: groupPressure(group) }))
    .sort(
      (a, b) =>
        Number(b.lead.home) - Number(a.lead.home) ||
        a.pressure - b.pressure ||
        b.lead.confidence - a.lead.confidence ||
        b.lead.sourceAt - a.lead.sourceAt ||
        a.lead.view.id.localeCompare(b.lead.view.id),
    );
  const result = new Map<string, Recommendation>();
  let rank = 0;
  for (const { group } of ranked) {
    group.forEach((judged, index) => {
      rank += 1;
      const lead = index === 0;
      // The earliest limit of the matter is the limit of its row.
      const dues = (lead ? group : [judged]).flatMap(({ due }) => (due ? [due] : []));
      const due = dues.length
        ? dues.reduce((first, entry) => (entry.at < first.at ? entry : first))
        : undefined;
      result.set(judged.view.id, {
        what: whatLine(judged),
        ...whyLineOf(reasonsFor(judged, lead ? group : [judged], days)),
        ...(due ? { due } : {}),
        confidence: lead ? Math.max(...group.map((entry) => entry.confidence)) : judged.confidence,
        place: lead && judged.home ? 'home' : 'list',
        rank,
        step: stepFor(judged),
        related: lead ? group.slice(1).map((entry) => entry.view.id) : [],
      });
    });
  }
  return result;
}
