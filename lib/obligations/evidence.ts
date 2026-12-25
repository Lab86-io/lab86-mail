// What the words of a source say about time, consequence, and matter
// (docs/recommendations.md). Pure text rules, no model: each answer keeps the
// exact words that it comes from, so a client can cite them.
//
// The text is untrusted data. These rules read a date or a quote from it and
// nothing else, so an instruction in a mail has no effect here.

import { addDays } from 'date-fns';
import { parseIsoInTimezone } from '../shared/timezones';

const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];
const MONTHS = [
  'january',
  'february',
  'march',
  'april',
  'may',
  'june',
  'july',
  'august',
  'september',
  'october',
  'november',
  'december',
];
const WEEKDAY = WEEKDAYS.join('|');
const MONTH = `(?:${MONTHS.join('|')}|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec)`;
const DAY_NUMBER = '\\d{1,2}(?:st|nd|rd|th)?';
/** Words that make a day a limit: "by Friday", "until Monday", "due on November 16". */
const LIMIT =
  '(?:by|before|until|till|due(?: on| by)?|no later than|not later than|deadline(?: is| of)?:?|(?:closes?|ends?|expires?)(?: on)?)';
/** Days that are a limit by themselves when the asking sentence names them. */
const NEAR_DAY =
  /\b(?:today|tonight|this (?:morning|afternoon|evening)|end of|eod|eow|cob|close of business)\b/i;

export function usableZone(timezone: string) {
  if (!timezone) return 'UTC';
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(0);
    return timezone;
  } catch {
    return 'UTC';
  }
}

/** Noon UTC of the local date, so whole-day arithmetic never crosses a date line. */
export function localDate(epoch: number, timezone: string) {
  const parts = new Intl.DateTimeFormat('en-US', {
    timeZone: timezone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(new Date(epoch));
  const get = (type: string) => Number(parts.find((part) => part.type === type)?.value);
  return new Date(Date.UTC(get('year'), get('month') - 1, get('day'), 12));
}

export function ymd(date: Date) {
  return date.toISOString().slice(0, 10);
}

/** The local date of a moment, "2026-11-10". */
export function localDay(epoch: number, timezone: string) {
  return ymd(localDate(epoch, usableZone(timezone)));
}

export interface DueReading {
  at: number;
  /** True when the words name a day and no time. `at` is then the end of that day. */
  wholeDay: boolean;
  /** The exact words: "by Friday", "today at noon". */
  text: string;
}

interface Found {
  day: string;
  text: string;
  /** A limit word stands before the day. */
  limit: boolean;
}

function monthIndex(word: string) {
  return MONTHS.findIndex((month) => month.startsWith(word.toLowerCase().slice(0, 3)));
}

/** Each day that one sentence names, with its words. An unclear day gives none. */
function daysIn(sentence: string, reference: Date): Found[] {
  const found: Found[] = [];
  const add = (match: RegExpMatchArray, date: Date | undefined) => {
    if (!date) return;
    const text = match[0].trim();
    found.push({ day: ymd(date), text, limit: new RegExp(`^${LIMIT}\\b`, 'i').test(text) });
  };
  const each = (pattern: string, read: (match: RegExpMatchArray) => Date | undefined) => {
    for (const match of sentence.matchAll(new RegExp(pattern, 'gi'))) add(match, read(match));
  };
  each(
    `(?:\\b${LIMIT}\\s+)?\\b(?:today|tonight|this (?:morning|afternoon|evening)|(?:the )?end of (?:the )?day|eod|close of business|cob)\\b`,
    () => reference,
  );
  each(`(?:\\b${LIMIT}\\s+)?\\btomorrow\\b`, () => addDays(reference, 1));
  // "next Friday" can mean two days, so it gives none.
  each(`(?:\\b${LIMIT}|\\bon|\\bthis)\\s+(?:this\\s+)?(${WEEKDAY})\\b`, (match) => {
    const offset = (WEEKDAYS.indexOf(match[1].toLowerCase()) - reference.getUTCDay() + 7) % 7;
    return addDays(reference, offset);
  });
  // "This blocks the Friday release": the event of that day is the limit.
  for (const match of sentence.matchAll(
    new RegExp(
      `\\b(?:blocks?|blocking|for|in time for) the (${WEEKDAY}) (?:release|launch|deploy|demo|call|meeting|review|deadline)\\b`,
      'gi',
    ),
  )) {
    const offset = (WEEKDAYS.indexOf(match[1].toLowerCase()) - reference.getUTCDay() + 7) % 7;
    found.push({ day: ymd(addDays(reference, offset)), text: match[0], limit: true });
  }
  each(`(?:\\b${LIMIT}\\s+)?\\b(?:the )?(?:end of (?:the |this )?week|eow)\\b`, () => {
    const offset = 5 - reference.getUTCDay();
    return offset >= 0 ? addDays(reference, offset) : undefined;
  });
  const dated = (month: string, day: string) => {
    const index = monthIndex(month);
    const number = Number.parseInt(day, 10);
    const date = new Date(Date.UTC(reference.getUTCFullYear(), index, number, 12));
    if (date.getUTCMonth() !== index) return undefined;
    // A date before the message is in the next year ("by January 5" in December).
    return date.getTime() < reference.getTime()
      ? new Date(Date.UTC(reference.getUTCFullYear() + 1, index, number, 12))
      : date;
  };
  const before = `(?:\\b${LIMIT}|\\bon)\\s+(?:(?:${WEEKDAY}),?\\s+)?(?:the\\s+)?`;
  each(`${before}(${MONTH})\\.?\\s+(${DAY_NUMBER})\\b`, (match) => dated(match[1], match[2]));
  each(`${before}(${DAY_NUMBER})\\s+(?:of\\s+)?(${MONTH})\\b`, (match) => dated(match[2], match[1]));
  return found;
}

/** "at noon", "by 5 pm": the clock time of a limit, as "HH:MM" and its words. */
function clockIn(sentence: string): { time: string; text: string } | undefined {
  const match =
    /\b(?:at|by|before|until)\s+(?:(noon|midday)|(\d{1,2})(?::(\d{2}))?\s*(a\.?m\.?|p\.?m\.?))(?![a-z])/i.exec(
      sentence,
    );
  if (!match) return undefined;
  if (match[1]) return { time: '12:00', text: match[0] };
  const hour = Number(match[2]);
  if (hour < 1 || hour > 12) return undefined;
  const hours = (hour % 12) + (/^p/i.test(match[4]) ? 12 : 0);
  return { time: `${String(hours).padStart(2, '0')}:${match[3] ?? '00'}`, text: match[0] };
}

function reading(found: Found, sentence: string, zone: string): DueReading {
  const clock = clockIn(sentence);
  if (!clock) {
    const at = parseIsoInTimezone(`${found.day}T23:59:59`, zone, 'due') + 999;
    return { at, wholeDay: true, text: found.text };
  }
  const start = Math.min(sentence.indexOf(found.text), sentence.indexOf(clock.text));
  const end = Math.max(
    sentence.indexOf(found.text) + found.text.length,
    sentence.indexOf(clock.text) + clock.text.length,
  );
  const together = sentence.slice(start, end);
  return {
    at: parseIsoInTimezone(`${found.day}T${clock.time}:00`, zone, 'due'),
    wholeDay: false,
    text: together.length <= 60 ? together : found.text,
  };
}

/**
 * The due time that the sentences give, or undefined. `now` is the time of
 * the message, so "by Friday" means the Friday after it.
 *
 * - The sentence that asks (`ask`) wins: every day in it counts, and a limit
 *   ("by Friday") wins over a plain day ("on Tuesday").
 * - In the other sentences only a limit counts. "The shop is closed on
 *   Friday" is not a due day.
 * - Two different days of the same strength are unclear, so they give none.
 */
export function dueFromSentences(
  sentences: readonly string[],
  ask: string | undefined,
  timezone: string,
  now: number,
): DueReading | undefined {
  const zone = usableZone(timezone);
  const reference = localDate(now, zone);
  const only = (list: Array<Found & { sentence: string }>) => {
    const days = new Set(list.map((entry) => entry.day));
    return days.size === 1 ? reading(list[0], list[0].sentence, zone) : undefined;
  };
  const read = (sentence: string) => daysIn(sentence, reference).map((entry) => ({ ...entry, sentence }));
  const asked = ask ? read(ask) : [];
  const askedLimit = asked.filter((entry) => entry.limit || NEAR_DAY.test(entry.text));
  if (askedLimit.length) return only(askedLimit);
  if (asked.length) return only(asked);
  return only(sentences.flatMap(read).filter((entry) => entry.limit));
}

/**
 * "before we meet on Thursday", "before the board call": the due time is the
 * start of an event. The words go to the row, and the calendar gives the time
 * (lib/obligations/recommend.ts).
 */
const EVENT_LIMIT =
  /\b(?:before|ahead of|in time for|ready for)\s+(?:we\s+(?:meet|talk|speak)|(?:our|the|your|tomorrow's|today's|this)\s+(?:[\w'&-]+\s+){0,4}?(?:call|meeting|review|sync|demo|interview|presentation|session|workshop|stand-?up|kick-?off|lunch|dinner|appointment))\b(?:\s+(?:on|this)\s+(?:sunday|monday|tuesday|wednesday|thursday|friday|saturday)|\s+(?:today|tomorrow))?/i;

export function eventLimitWords(sentences: readonly string[]): string | undefined {
  for (const sentence of sentences) {
    const match = EVENT_LIMIT.exec(sentence);
    if (match) return match[0];
  }
  return undefined;
}

/** A sentence that says what stops, ends, or costs when nothing happens. */
const CONSEQUENCE =
  /\b(?:(?:cannot|can't|can not|won't be able to|unable to)\s+\w+|(?:is|are|am|'m|be|been) (?:blocked|stuck)|blocks\b|until you\b|or (?:we|you|your|he|she|they|it|the|\w+) (?:will|won't|cannot|can't|may|could|must)\b|otherwise\b|will be (?:suspended|closed|cancel(?:l)?ed|deleted|disabled|removed|charged)|need(?:s)? (?:it|this|that|these|your|you|a|an|someone|them|him|her) |waiting (?:for|on) (?:you|your|this)|(?:can|will) hold (?:your|the|it|this)|holding (?:your|the|it|this)|closes (?:today|tomorrow|on|at)|expires? (?:today|tomorrow|on|in|at)|late fee|asks? (?:about it|again)|asking (?:about|for) (?:it|this))/i;

/** The first sentence that names a consequence, word for word. `skip` is the line that the row already shows. */
export function consequenceLine(sentences: readonly string[], skip?: string): string | undefined {
  return sentences.find(
    (sentence) => sentence !== skip && sentence.length <= 220 && CONSEQUENCE.test(sentence),
  );
}

/** Most names of a matter that one row keeps. */
const MAX_REFS = 8;

/**
 * The names that tie two sources to one matter: an issue key ("FERN-88"), an
 * invoice, order, or booking number, and a link to an item. A row keeps them,
 * so a chat message about an issue joins the issue.
 */
export function matterRefs(text: string): string[] {
  const refs = new Set<string>();
  for (const [, key] of text.matchAll(/\b([A-Z][A-Z0-9]{1,9}-\d{1,6})\b/g)) refs.add(`key:${key}`);
  for (const [, kind, number] of text.matchAll(
    /\b(invoice|order|booking|ticket|case|claim|policy)\s*(?:number|no\.?|#|id)?\s*:?\s*#?([A-Z0-9-]*\d[A-Z0-9-]{2,})\b/gi,
  ))
    refs.add(`${kind.toLowerCase()}:${number.toUpperCase()}`);
  for (const [url] of text.matchAll(/https:\/\/[^\s<>"')\]]+/g)) {
    const clean = url.replace(/[.,;:!?]+$/, '');
    if (clean.length <= 300) refs.add(`url:${clean}`);
  }
  return [...refs].slice(0, MAX_REFS);
}

/** The subject lines that a calendar service writes for its own events. */
const CALENDAR_NOTICE =
  /^\s*(?:(?:cancel(?:l)?ed|updated)(?: (?:event|invitation|meeting))?(?: with note)?|accepted|declined|tentative(?:ly accepted)?|event (?:cancel(?:l)?ed|updated)|meeting (?:cancel(?:l)?ed|updated))\s*:/i;

/**
 * True for the mail that a calendar service sends when an event changes. The
 * calendar itself carries that change, so the mail is never an item.
 */
export function isCalendarNotice(subject: string, body: string, from: string): boolean {
  if (CALENDAR_NOTICE.test(subject)) return true;
  return (
    /\bcalendar-(?:notification|server|noreply)@/i.test(from) ||
    /^\s*this event has been (?:cancel(?:l)?ed|updated|changed)\b/i.test(body)
  );
}

/** A bill that the owner must pay, with no automatic payment. A renewal reminder is not one. */
export function isOpenBill(text: string): boolean {
  return (
    /\b(?:payment is due|amount due|balance due|please pay|is (?:still )?(?:open|unpaid|outstanding|overdue)|past due|pay (?:it|this|the (?:invoice|bill|balance)) (?:by|before))\b/i.test(
      text,
    ) &&
    !/\b(?:auto-?pay|automatic(?:ally)? (?:pay|charge|renew|debit|payment)|will (?:be charged|charge your)|no action is (?:needed|required))/i.test(
      text,
    )
  );
}
