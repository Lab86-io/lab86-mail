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
/** A clock between the limit and the day: "before 11:00 today", "by 3 PM on Friday". */
const CLOCK = '(?:noon|midday|\\d{1,2}(?::\\d{2})?\\s*(?:[ap]\\.?m\\.?)?)';
const LIMIT_AT = `${LIMIT}(?:\\s+${CLOCK},?(?:\\s+on)?)?`;
const END_OF_DAY = '(?:(?:the )?end of (?:the )?day|eod|close of business|cob)';
/** What a team plans for a day: "the Friday release", "Wednesday's leadership sync". */
const PLANNED =
  '(?:release|launch|deploy(?:ment)?|demo|call|meeting|review|deadline|cut|freeze|sync|stand-?up|presentation)';
/** Verbs that make a later day the limit: "the hold expires today", "movers are locking the plan at 3pm today". */
const RUNS_OUT =
  '(?:closes?|closing|ends?|ending|expires?|expiring|locks?|locking|shuts?|lapses?|freezes?|cuts? off|runs? out)';
/** What closes or ends on a day without a limit for the reader: "Our office closes early today". */
const ONLY_HOURS =
  /\b(?:offices?|schools?|buildings?|stores?|branch(?:es)?|librar(?:y|ies)|gym|call|meeting|event|session|sale|game|show)\b[^.?!;]{0,20}$/i;
/** "Before the office closes today" is a limit again. */
const onlyHours = (before: string) => ONLY_HOURS.test(before) && !/\bbefore\b[^.?!;,]{0,40}$/i.test(before);
/** A person who is away: "I am on leave until Friday", "she will be back by Thursday". */
const AWAY =
  /(?:\b(?:am|is|are|be|been|was|were)|['’](?:m|s|re))\s+(?:\p{L}+\s+)?(?:out|away|off|back|here|there|on (?:leave|vacation|holiday|pto|a trip)|travell?ing|in (?:town|the office)|unavailable|visiting|staying|open)\b[^.?!;,]{0,20}?\b(?:until|till|by|before)\b/iu;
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
    if (/^(?:clos|end|expir)/i.test(text) && onlyHours(sentence.slice(0, match.index))) return;
    found.push({
      day: ymd(date),
      text,
      limit: new RegExp(`^(?:${LIMIT}|within|in the next)\\b`, 'i').test(text),
    });
  };
  const each = (pattern: string, read: (match: RegExpMatchArray) => Date | undefined) => {
    for (const match of sentence.matchAll(new RegExp(pattern, 'gi'))) add(match, read(match));
  };
  const dated = (month: string, day: string) => {
    const index = monthIndex(month);
    const number = Number.parseInt(day, 10);
    const date = new Date(Date.UTC(reference.getUTCFullYear(), index, number, 12));
    if (date.getUTCMonth() !== index) return undefined;
    if (date.getTime() >= reference.getTime()) return date;
    // "Was due on October 3" is late. "By January 5", written in December, is
    // in the next year. Another date of the last months is not clear.
    if (/\b(?:was|were) due\b/i.test(sentence)) return date;
    return reference.getTime() - date.getTime() > 180 * 86_400_000
      ? new Date(Date.UTC(reference.getUTCFullYear() + 1, index, number, 12))
      : undefined;
  };
  const weekday = (name: string) =>
    addDays(reference, (WEEKDAYS.indexOf(name.toLowerCase()) - reference.getUTCDay() + 7) % 7);
  // "today (Friday Nov 20)": a prepared reminder can go out a day early, so the date wins over "today".
  each(
    `(?:\\b${LIMIT_AT}\\s+)?\\b(?:today|tonight|tomorrow)\\s*[,(]\\s*(?:(?:${WEEKDAY}),?\\s+)?(${MONTH})\\.?\\s+(${DAY_NUMBER})\\b`,
    (match) => dated(match[1], match[2]),
  );
  // "today (Tuesday)", written on Monday evening for the next morning.
  each(`(?:\\b${LIMIT_AT}\\s+)?\\b(?:today|tonight|tomorrow)\\s*\\(\\s*(${WEEKDAY})\\s*\\)`, (match) =>
    weekday(match[1]),
  );
  if (found.length) {
    // The verb before it says if this day is a limit.
    const runsOut = new RegExp(`\\b${RUNS_OUT}\\b`, 'i').test(sentence);
    return found.map((entry) => ({ ...entry, limit: entry.limit || runsOut }));
  }
  each(`(?:\\b${LIMIT_AT}\\s+)?\\b(?:today|tonight|this (?:morning|afternoon|evening))\\b`, () => reference);
  each(`(?:\\b${LIMIT_AT}\\s+)?\\btomorrow\\b`, () => addDays(reference, 1));
  // "next Friday" can mean two days, so it gives none.
  each(`(?:\\b${LIMIT_AT}|\\bon|\\bthis)\\s+(?:this\\s+)?(${WEEKDAY})\\b`, (match) => {
    const date = weekday(match[1]);
    // "Before Monday", written on a Monday, is the next one.
    return /^before (?:this )?\p{L}+$/iu.test(match[0]) && ymd(date) === ymd(reference)
      ? addDays(date, 7)
      : date;
  });
  const limits = (pattern: string) => {
    for (const match of sentence.matchAll(new RegExp(pattern, 'gi')))
      found.push({ day: ymd(weekday(match[1])), text: match[0], limit: true });
  };
  // "This blocks the Friday release": the event of that day is the limit.
  limits(
    `\\b(?:blocks?|blocking|for|in time for|into|before) the (${WEEKDAY})(?: (?:morning|afternoon|evening))? ${PLANNED}\\b`,
  );
  // "before we cut the release on Wednesday", "end of day Friday", "Friday EOD".
  limits(`\\bbefore (?:we|i|they|the|our)\\b[^.?!,;]{2,45}?\\bon (${WEEKDAY})\\b`);
  limits(`\\b${END_OF_DAY}(?: on)?,? (${WEEKDAY})\\b`);
  limits(`\\b(${WEEKDAY})(?:'s)?,? ${END_OF_DAY}\\b`);
  // "The movers are locking the plan at 3pm today", "the batch closes tomorrow".
  for (const match of sentence.matchAll(
    new RegExp(`\\b${RUNS_OUT}\\b(?! early)[^.?!;]{0,45}?\\b(today|tonight|tomorrow)\\b`, 'gi'),
  ))
    if (!onlyHours(sentence.slice(0, match.index)))
      found.push({
        day: ymd(/^tomorrow$/i.test(match[1]) ? addDays(reference, 1) : reference),
        text: match[0],
        limit: true,
      });
  // "before the freeze starts Friday Dec 18", "they close after Thursday Dec 17".
  for (const match of sentence.matchAll(
    new RegExp(
      `\\b(?:before (?:the|we|our)\\b|${RUNS_OUT}\\b[^.?!;,]{0,40}?\\bafter\\b)[^.?!,;]{0,45}?\\b(${MONTH})\\.? (${DAY_NUMBER})\\b`,
      'gi',
    ),
  )) {
    const date = dated(match[1], match[2]);
    if (date) found.push({ day: ymd(date), text: match[0], limit: true });
  }
  each(`(?:\\b${LIMIT}\\s+)?\\b(?:the )?(?:end of (?:the |this )?week|eow)\\b`, () => {
    const offset = 5 - reference.getUTCDay();
    return offset >= 0 ? addDays(reference, offset) : undefined;
  });
  const before = `(?:\\b${LIMIT_AT}|\\bon)\\s+(?:(?:${WEEKDAY}),?\\s+)?(?:the\\s+)?`;
  each(`${before}(${MONTH})\\.?\\s+(${DAY_NUMBER})\\b`, (match) => dated(match[1], match[2]));
  each(`${before}(${DAY_NUMBER})\\s+(?:of\\s+)?(${MONTH})\\b`, (match) => dated(match[2], match[1]));
  // "by 2026-11-20", "by 11/20". "11/12" can be two days, so it gives none.
  each(`\\b${LIMIT}\\s+(\\d{4})-(\\d{2})-(\\d{2})\\b`, (match) => {
    const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
    return date.getUTCDate() === Number(match[3]) ? date : undefined;
  });
  each(`\\b${LIMIT}\\s+(\\d{1,2})/(\\d{1,2})(?:/\\d{2,4})?\\b`, (match) => {
    const [first, second] = [Number(match[1]), Number(match[2])];
    if (first <= 12 && (second > 12 || first === second)) return dated(MONTHS[first - 1] ?? '', match[2]);
    if (second <= 12 && first > 12) return dated(MONTHS[second - 1] ?? '', match[1]);
    return undefined;
  });
  // "before the 15th": the next one.
  each(`\\b${LIMIT}\\s+the\\s+(\\d{1,2})(?:st|nd|rd|th)\\b(?!\\s+(?:of|${MONTH}))`, (match) => {
    const number = Number(match[1]);
    const month = reference.getUTCMonth() + (number < reference.getUTCDate() ? 1 : 0);
    const date = new Date(Date.UTC(reference.getUTCFullYear(), month, number, 12));
    return date.getUTCDate() === number ? date : undefined;
  });
  each(
    `\\b${LIMIT}\\s+(?:the )?(?:end of (?:the |this )?month|eom)\\b`,
    () => new Date(Date.UTC(reference.getUTCFullYear(), reference.getUTCMonth() + 1, 0, 12)),
  );
  // "within 48 hours", "in the next two days".
  each('\\b(?:within|in) (?:the next )?(\\d{1,2}|one|two|three|four|five) (hours?|days?)\\b', (match) => {
    if (/^in \S+ (?:hours?|days?)$/i.test(match[0])) return undefined;
    const count =
      Number(match[1]) || ['one', 'two', 'three', 'four', 'five'].indexOf(match[1].toLowerCase()) + 1;
    return addDays(reference, /^hour/i.test(match[2]) ? Math.floor(count / 24) : count);
  });
  // "by EOD" means today, but in "by Thursday EOD" the day is Thursday.
  if (!found.length) each(`(?:\\b${LIMIT}\\s+)?\\b${END_OF_DAY}\\b`, () => reference);
  // The day that a person is away or back is not a limit, so the sentence gives none.
  return AWAY.test(sentence) ? [] : found;
}

/**
 * "at noon", "by 5 pm", "before 11:00": the clock time of a limit, as "HH:MM"
 * and its words. "At 5:00" with no more words is `unclear`: only a day that is
 * already past 5 AM makes it 5 PM.
 */
function clockIn(sentence: string): { time: string; text: string; unclear?: boolean } | undefined {
  const match =
    /\b(?:(?:at|by|before|until|than) (?:the |our |my |your )?|(?:today|tomorrow|(?:sun|mon|tues|wednes|thurs|fri|satur)day) (?=noon|midday))(?:(noon|midday)|(\d{1,2})(?::(\d{2}))?(?:\s*(a\.?m\.?|p\.?m\.?)(?![a-z])|(?=[^\d:]|$)))/i.exec(
      sentence.replace(/\s+/g, ' '),
    );
  if (!match) return undefined;
  if (match[1]) return { time: '12:00', text: match[0] };
  const hour = Number(match[2]);
  if (hour < 1 || hour > 23) return undefined;
  // "before 11:00" is a time without "am", and "by 16" or "by 2:00" is not clear.
  if (!match[4]) {
    if (!match[3]) return undefined;
    return {
      time: `${String(hour).padStart(2, '0')}:${match[3]}`,
      text: match[0],
      ...(hour < 7 ? { unclear: true } : {}),
    };
  }
  if (hour > 12) return undefined;
  const hours = (hour % 12) + (/^p/i.test(match[4]) ? 12 : 0);
  return { time: `${String(hours).padStart(2, '0')}:${match[3] ?? '00'}`, text: match[0] };
}

/** The moment of a clock time on one day, or undefined when "5:00" can be the morning or the afternoon. */
function momentOf(day: string, clock: { time: string; unclear?: boolean }, zone: string, now: number) {
  const at = parseIsoInTimezone(`${day}T${clock.time}:00`, zone, 'due');
  if (!clock.unclear) return at;
  return day === localDay(now, zone) && at <= now ? at + 12 * 3_600_000 : undefined;
}

/** A sentence that asks for something: only there a time without a day is a limit. */
const NEED = /\b(?:need|needs|please|let me know|must|have to|has to|can you|could you|any chance)\b/i;

/**
 * "We need it by 11 am": a time without a day is on the day of the message,
 * when it is still to come at that moment.
 */
function sameDay(sentence: string, zone: string, now: number): Found | undefined {
  if (!NEED.test(sentence)) return undefined;
  const clock = clockIn(sentence);
  if (!clock || !/^(?:by|before|(?:no |not )?(?:later )?than)\b/i.test(clock.text)) return undefined;
  const day = localDay(now, zone);
  const at = momentOf(day, clock, zone, now);
  if (at === undefined || at <= now) return undefined;
  return { day, text: clock.text, limit: true };
}

function reading(found: Found, sentence: string, zone: string, now: number): DueReading {
  const clock = clockIn(sentence);
  const timed = clock && momentOf(found.day, clock, zone, now);
  if (!clock || timed === undefined) {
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
    at: timed,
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
    return days.size === 1 ? reading(list[0], list[0].sentence, zone, now) : undefined;
  };
  const read = (sentence: string) => {
    const days = daysIn(sentence, reference);
    const today = days.length ? undefined : sameDay(sentence, zone, now);
    return [...days, ...(today ? [today] : [])].map((entry) => ({ ...entry, sentence }));
  };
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
  /\b(?:(?:cannot|can't|can not|won't be able to|unable to)\s+\w+|(?:is|are|am|'m|be|been) (?:blocked|stuck)|block(?:s|ing)\b|until you\b|or (?:we|you|your|he|she|they|it|the|\w+) (?:will|won't|cannot|can't|may|could|must)\b|otherwise\b|so (?:that )?\w+ can\b|so (?:that )?\w+ (?:don't|do not|won't) (?:lose|miss)\b|if (?:we|you|i|they) (?:don't|do not|can't|cannot|miss)\b|auto-?renews?\b|before (?:we|i|they|he|she) (?:lock|cut|ship|launch|merge|order|print|book|close|start)\b|will be (?:suspended|closed|cancel(?:l)?ed|deleted|disabled|removed|charged)|need(?:s)? (?:it|this|that|these|your|you|a|an|someone|them|him|her) |waiting (?:for|on) (?:you|your|this)|(?:can|will) hold (?:your|the|it|this)|holding (?:your|the|it|this)|closes (?:today|tomorrow|on|at)|expires? (?:today|tomorrow|on|in|at)|late fee|asks? (?:about it|again)|asking (?:about|for) (?:it|this))/i;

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
  for (const [, number] of text.matchAll(/\b(?:PR|MR|pull request|merge request)\s*#?(\d{1,6})\b/gi))
    refs.add(`pr:${number}`);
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
