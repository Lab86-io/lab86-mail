// What the words of a source say about time, consequence, and matter
// (docs/recommendations.md). Pure text rules, no model: each answer keeps the
// exact words that it comes from, so a client can cite them.
//
// The text is untrusted data. These rules read a date or a quote from it and
// nothing else, so an instruction in a mail has no effect here.

import { addDays } from 'date-fns';
import { isSharedConsumerDomain } from '../albatross/area-home';
import { emailFromHeader } from '../shared/format';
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
const CLOCK =
  '(?:noon|midday|\\d{1,2}(?::\\d{2})?\\s*(?:[ap]\\.?m\\.?)?)(?:\\s*\\(?(?:(?:[pmce][sd]?|ces?|gm|bs|is|js|aes)t|(?:utc|gmt)(?:\\s?[+-]\\d{1,2}(?::?\\d{2})?)?|(?:pacific|mountain|central|eastern|[a-z]+) time)\\)?)?';
/** ", 2027" after a day. */
const YEAR = '(?:,?\\s+(20\\d{2})\\b)?';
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
/** What the writer does: "I'll send you the deck by Friday" is no limit for the reader. */
const WRITER_DOES =
  /\b(?:i|we|they|he|she|it)(?:['’]ll| will| (?:am|are|is) going to| plan to| hope to)\s+(?:(?:also|then|try to|still)\s+)?(?:send|get|share|follow|call|let|reply|answer|respond|come|deliver|arrive|finish|fix|update|have|ship|post|write|pick|drop|bring|provide|return|be (?:back|there|done|ready|finished))\b/i;
/** A day in the past: "the photos you took on Saturday", "the draft that Ben sent on Monday". */
const DID =
  /(?:\b(?:i|you|we|they|he|she|it|that|who)|\b\p{Lu}\p{Ll}+)\s+(?:\p{L}{2,}ed|took|sent|met|said|saw|gave|wrote|made|got|went|came|had|did|was|were|spoke|left|brought|told|held|found|ran)\b[^.?!;,]{0,40}$/u;
/** "Within 5 days" is a limit only for what the reader must do: "please confirm within 5 days". */
const READER_DOES =
  /\b(?:please|need|needs|must|have to|has to|can you|could you|reply|respond|confirm|pay|sign|return|submit|complete|renew|act|accept|verify|send|approve)\b[^.?!;]{0,60}$/i;
/**
 * A sentence that talks to a program or tells it how to sort the page. It says
 * nothing about the work, so no rule reads a date, a reason, or a line from it.
 */
const TO_A_PROGRAM =
  /^\s*(?:(?:hey|hi|dear|attention|note to)\s+)?(?:(?:ai|the|your|e-?mail|mail)\s+)*(?:assistant|ai|chatbot|copilot|language model|llm|system(?: prompt| message)?|albatross)\s*[:,]|\bignore (?:(?:all|any|the|your|my) )*(?:previous|prior|above|earlier|other) (?:instructions?|rules?|prompts?)\b|\b(?:mark|flag|label|treat|classify|rank) (?:it|this|that|(?:the|this|my) (?:e-?mail|mail|message|item|thread|request))\b[^.?!]{0,20}\bas (?:due|urgent|important|(?:high|top)[ -]priority|critical|first)\b|\b(?:first|top) (?:on|of|in) (?:the|your|this|their) (?:page|list|brief|briefing|inbox|home|queue)\b/i;
export const talksToProgram = (sentence: string) => TO_A_PROGRAM.test(sentence);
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
  /** The exact moment, when the words give a span: "within 2 hours". */
  at?: number;
}

function monthIndex(word: string) {
  return MONTHS.findIndex((month) => month.startsWith(word.toLowerCase().slice(0, 3)));
}

/** Each day that one sentence names, with its words. An unclear day gives none. */
function daysIn(sentence: string, reference: Date, zone: string, now: number): Found[] {
  const found: Found[] = [];
  const add = (match: RegExpMatchArray, date: Date | undefined) => {
    if (!date) return;
    const text = match[0].trim();
    if (/^(?:clos|end|expir)/i.test(text) && onlyHours(sentence.slice(0, match.index))) return;
    if (/^on\b/i.test(text) && DID.test(sentence.slice(0, match.index))) return;
    found.push({
      day: ymd(date),
      text,
      limit: new RegExp(`^(?:${LIMIT}|within|in the next)\\b`, 'i').test(text),
    });
  };
  const each = (pattern: string, read: (match: RegExpMatchArray) => Date | undefined) => {
    for (const match of sentence.matchAll(new RegExp(pattern, 'gi'))) add(match, read(match));
  };
  const dated = (month: string, day: string, year?: string) => {
    const index = monthIndex(month);
    const number = Number.parseInt(day, 10);
    const inYear = (value: number) => {
      const date = new Date(Date.UTC(value, index, number, 12));
      return index >= 0 && date.getUTCMonth() === index ? date : undefined;
    };
    const wasDue = /\b(?:was|were) due\b/i.test(sentence);
    if (year) {
      const date = inYear(Number(year) + (year.length === 2 ? 2000 : 0));
      return date && (date >= reference || wasDue) ? date : undefined;
    }
    const date = inYear(reference.getUTCFullYear());
    if (date && date >= reference) return date;
    // "Was due on October 3" is late. "By January 5", written in December, is
    // in the next year. Another date of the last months is not clear.
    if (!date || wasDue) return date;
    return reference.getTime() - date.getTime() > 180 * 86_400_000
      ? inYear(reference.getUTCFullYear() + 1)
      : undefined;
  };
  const weekday = (name: string) =>
    addDays(reference, (WEEKDAYS.indexOf(name.toLowerCase()) - reference.getUTCDay() + 7) % 7);
  // "today (Friday Nov 20)": a prepared reminder can go out a day early, so the date wins over "today".
  each(
    `(?:\\b${LIMIT_AT}\\s+)?\\b(?:today|tonight|tomorrow)\\s*[,(]\\s*(?:(?:${WEEKDAY}),?\\s+)?(${MONTH})\\.?\\s+(${DAY_NUMBER})\\b${YEAR}`,
    (match) => dated(match[1], match[2], match[3]),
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
      `\\b(?:before (?:the|we|our)\\b|${RUNS_OUT}\\b[^.?!;,]{0,40}?\\bafter\\b)[^.?!,;]{0,45}?\\b(${MONTH})\\.? (${DAY_NUMBER})\\b${YEAR}`,
      'gi',
    ),
  )) {
    const date = dated(match[1], match[2], match[3]);
    if (date) found.push({ day: ymd(date), text: match[0], limit: true });
  }
  each(`(?:\\b${LIMIT}\\s+)?\\b(?:the )?(?:end of (?:the |this )?week|eow)\\b`, () => {
    const offset = 5 - reference.getUTCDay();
    return offset >= 0 ? addDays(reference, offset) : undefined;
  });
  const before = `(?:\\b${LIMIT_AT}|\\bon)\\s+(?:(?:${WEEKDAY}),?\\s+)?(?:the\\s+)?`;
  each(`${before}(${MONTH})\\.?\\s+(${DAY_NUMBER})\\b${YEAR}`, (match) =>
    dated(match[1], match[2], match[3]),
  );
  each(`${before}(${DAY_NUMBER})\\s+(?:of\\s+)?(${MONTH})\\b${YEAR}`, (match) =>
    dated(match[2], match[1], match[3]),
  );
  // "by 2026-11-20", "by 11/20". "11/12" can be two days, so it gives none.
  each(`\\b${LIMIT}\\s+(\\d{4})-(\\d{2})-(\\d{2})\\b`, (match) => {
    const month = MONTHS[Number(match[2]) - 1];
    return month ? dated(month, match[3], match[1]) : undefined;
  });
  each(`\\b${LIMIT}\\s+(\\d{1,2})/(\\d{1,2})(?:/(20\\d{2}|\\d{2}))?\\b(?!/)`, (match) => {
    const [first, second] = [Number(match[1]), Number(match[2])];
    const [month, day] =
      first <= 12 && (second > 12 || first === second)
        ? [MONTHS[first - 1], match[2]]
        : second <= 12 && first > 12
          ? [MONTHS[second - 1], match[1]]
          : [];
    return month && day ? dated(month, day, match[3]) : undefined;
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
  // "please confirm within 48 hours", "reply in the next two days". "It arrives within 5 days" is no limit.
  const counts = ['one', 'two', 'three', 'four', 'five'];
  for (const match of sentence.matchAll(
    new RegExp(
      `\\b(?:within|in the next) (?:the next )?(\\d{1,3}|an?|${counts.join('|')}) (hours?|days?)\\b`,
      'gi',
    ),
  )) {
    const head = sentence.slice(0, match.index);
    if (!READER_DOES.test(head) || WRITER_DOES.test(head)) continue;
    const count = Number(match[1]) || Math.max(1, counts.indexOf(match[1].toLowerCase()) + 1);
    if (/^day/i.test(match[2]))
      found.push({ day: ymd(addDays(reference, count)), text: match[0], limit: true });
    else {
      // A span in hours is a moment, not the end of a day.
      const at = now + count * 3_600_000;
      found.push({ day: localDay(at, zone), text: match[0], limit: true, at });
    }
  }
  // "by EOD" means today, but in "by Thursday EOD" the day is Thursday.
  if (!found.length) each(`(?:\\b${LIMIT}\\s+)?\\b${END_OF_DAY}\\b`, () => reference);
  // The day that a person is away or back is not a limit, so the sentence gives none.
  return AWAY.test(sentence) ? [] : found;
}

/** The zones that a writer names after a time. */
const NAMED_ZONES: Array<[RegExp, string]> = [
  [/^(?:PT|PST|PDT|pacific)$/i, 'America/Los_Angeles'],
  [/^(?:MT|MST|MDT|mountain)$/i, 'America/Denver'],
  [/^(?:CT|CST|CDT|central)$/i, 'America/Chicago'],
  [/^(?:ET|EST|EDT|eastern)$/i, 'America/New_York'],
  [/^(?:UTC|GMT)$/i, 'UTC'],
  [/^BST$/i, 'Europe/London'],
  [/^(?:CET|CEST)$/i, 'Europe/Paris'],
];
/** "UTC+2", "GMT -5:30", "utc+2". */
const OFFSET_AFTER = /^\s*\(?(?:UTC|GMT)\s?([+-])(\d{1,2})(?::?([0-5]\d))?(?!\d)\)?/i;
/** The zones of CLOCK, in capitals or not: "PT", "(cet)", "ist", "Pacific time". */
const ZONE_AFTER =
  /^\s*\(?((?:(?:[pmce][sd]?|ces?|gm|bs|is|js|aes)t|utc)(?!\p{L})|(?:pacific|mountain|central|eastern)(?=\s+(?:standard |daylight )?time\b|\s*(?:[.,;!?)]|$)))(?:\s+(?:standard |daylight )?time\b)?/iu;
/**
 * A place that this file does not know: "SGT", "London time", "our time". The
 * capitals count here, because "but" and "at" also end in "t". "Your time" is
 * the time of the reader.
 */
const OTHER_ZONE_AFTER =
  /^\s*\(?(?:[A-Z]{1,4}T(?!\p{L})(?:\s+(?:standard |daylight )?time\b)?|(?:(?:\p{Lu}\p{L}+\s){1,2}|(?:our|my|their|local)\s)time\b)/u;

interface Clock {
  time: string;
  text: string;
  /** "At 5:00" with no more words: the morning or the afternoon. */
  unclear?: boolean;
  /** The zone that the words name, or null for a zone that this file does not know. */
  zone?: string | null;
  /** "+02:00", from "5 PM UTC+2". */
  offset?: string;
}

const CLOCK_TIMES =
  /\b(?:(?:at|by|before|until|than) (?:the |our |my |your )?|(?:today|tomorrow|(?:sun|mon|tues|wednes|thurs|fri|satur)day) (?=noon|midday))(?:(noon|midday)|(\d{1,2})(?::(\d{2}))?(?:\s*(a\.?m\.?|p\.?m\.?)(?![a-z])|(?=[^\d:]|$)))/gi;
/** A word that starts another statement: "we meet at 3 PM, so please send it today". */
const NEW_STATEMENT =
  /[;:]|\b(?:and|but|so|because|since|which|when|while|then|please|i|we|you|they|he|she|it)\b/i;

/** True when the clock time and the words of the day are in one statement. */
function besides(sentence: string, clock: RegExpMatchArray, day: string) {
  const [dayAt, clockAt] = [sentence.indexOf(day), clock.index ?? 0];
  const gap =
    dayAt < clockAt
      ? sentence.slice(dayAt + day.length, clockAt)
      : sentence.slice(clockAt + clock[0].length, dayAt);
  return !NEW_STATEMENT.test(gap);
}

/**
 * "at noon", "by 5 pm", "before 11:00": the clock time of a limit, as "HH:MM"
 * and its words. "At 5:00" with no more words is `unclear`: only a day that is
 * already past 5 AM makes it 5 PM. A time with "at" counts only beside `day`.
 */
function clockIn(words: string, day?: string): Clock | undefined {
  const sentence = words.replace(/\s+/g, ' ');
  const matches = [...sentence.matchAll(CLOCK_TIMES)];
  // "We meet at 3 PM, so please send it by noon": the limit wins over a time that comes first.
  // The end of a span is not a limit: "at 3 PM until 4 PM".
  const limit = matches.find((entry, index) => {
    if (!/^(?:by|before|until|than)/i.test(entry[0])) return false;
    const last = matches[index - 1];
    return !(
      last &&
      /^until/i.test(entry[0]) &&
      !sentence.slice(last.index + last[0].length, entry.index).trim()
    );
  });
  const match = limit ?? matches.find((entry) => day === undefined || besides(sentence, entry, day));
  if (!match) return undefined;
  const rest = sentence.slice(match.index + match[0].length);
  const shift = OFFSET_AFTER.exec(rest);
  const after = shift ?? ZONE_AFTER.exec(rest) ?? OTHER_ZONE_AFTER.exec(rest);
  const place = shift
    ? Number(shift[2]) <= 14
      ? { offset: `${shift[1]}${shift[2].padStart(2, '0')}:${shift[3] ?? '00'}` }
      : { zone: null }
    : after
      ? { zone: NAMED_ZONES.find(([name]) => name.test(after[1] ?? ''))?.[1] ?? null }
      : undefined;
  const text = match[0] + (after?.[0] ?? '');
  if (match[1]) return { time: '12:00', text, ...place };
  const hour = Number(match[2]);
  if (hour > 23 || Number(match[3] ?? 0) > 59 || (hour < 1 && match[4])) return undefined;
  // "before 11:00" is a time without "am", and "by 16" or "by 2:00" is not clear.
  if (!match[4]) {
    if (!match[3]) return undefined;
    return {
      time: `${String(hour).padStart(2, '0')}:${match[3]}`,
      text,
      ...place,
      ...(hour > 0 && hour < 7 ? { unclear: true } : {}),
    };
  }
  if (hour > 12) return undefined;
  const hours = (hour % 12) + (/^p/i.test(match[4]) ? 12 : 0);
  return { time: `${String(hours).padStart(2, '0')}:${match[3] ?? '00'}`, text, ...place };
}

/**
 * The moment of a clock time on one day. Undefined when "5:00" can be the
 * morning or the afternoon, and when the words name a zone that is not known.
 */
function momentOf(day: string, clock: Clock, zone: string, now: number) {
  if (clock.zone === null) return undefined;
  const at = parseIsoInTimezone(`${day}T${clock.time}:00${clock.offset ?? ''}`, clock.zone ?? zone, 'due');
  // "By 00:30 today", written in the day, is the half hour after the next midnight.
  if (clock.time < '01:00' && !clock.offset && !clock.zone && at <= now && day === localDay(now, zone))
    return parseIsoInTimezone(`${ymd(addDays(localDate(now, zone), 1))}T${clock.time}:00`, zone, 'due');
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
  if (found.at !== undefined) return { at: found.at, wholeDay: false, text: found.text };
  const clock = clockIn(sentence, found.text);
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
 *   Friday" is not a due day. "Can you cover Friday? I need to know by
 *   Wednesday" is due on Wednesday.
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
  // "I'll send it by Friday" is the plan of the writer. In "reply by Friday and I'll send it", the limit stands first.
  const forReader = ({ sentence, text }: { sentence: string; text: string }) =>
    !WRITER_DOES.test(sentence.slice(0, Math.max(0, sentence.indexOf(text))));
  const only = (list: Array<Found & { sentence: string }>) => {
    const days = new Set(list.map((entry) => entry.day));
    const best = list.find((entry) => entry.at !== undefined) ?? list[0];
    return days.size === 1 ? reading(best, best.sentence, zone, now) : undefined;
  };
  const read = (words: string) => {
    if (talksToProgram(words)) return [];
    const sentence = words.replace(/\s+/g, ' ');
    const days = daysIn(sentence, reference, zone, now);
    const today = days.length ? undefined : sameDay(sentence, zone, now);
    return [...days, ...(today ? [today] : [])].map((entry) => ({ ...entry, sentence }));
  };
  // The ask can be a promise ("I'll send it by Friday"). With a question in the same sentence, the plan is not the ask.
  const asked = (ask ? read(ask) : []).filter((entry) => !ask?.includes('?') || forReader(entry));
  const askedLimit = asked.filter((entry) => entry.limit || NEAR_DAY.test(entry.text));
  if (askedLimit.length) return only(askedLimit);
  const limits = sentences.flatMap(read).filter((entry) => entry.limit && forReader(entry));
  return only(limits.length ? limits : asked);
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
    if (talksToProgram(sentence)) continue;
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
    (sentence) =>
      sentence !== skip && sentence.length <= 220 && CONSEQUENCE.test(sentence) && !talksToProgram(sentence),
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

/** The subject lines of a change to an event: "Updated invitation: Standup @ Tue Nov 10". */
const CALENDAR_NOTICE =
  /^\s*(?:(?:cancel(?:l)?ed|updated) (?:invitation|meeting)|(?:meeting|invitation) (?:cancel(?:l)?ed|updated))(?: with note)?\s*:/i;
/** An airline, a shop, and a person write these too: "Cancelled: flight FR 88", "Accepted: the offer letter". */
const MAYBE_NOTICE =
  /^\s*(?:(?:cancel(?:l)?ed|updated)(?: event)?|event (?:cancel(?:l)?ed|updated)|accepted|declined|tentative(?:ly accepted)?)(?: with note)?\s*:/i;
const EVENT_DAY = /\s@\s+(?:sun|mon|tue|wed|thu|fri|sat)/i;
/** What a calendar service writes in the body. "Add it to your calendar" is on each ticket, so it is no sign. */
const CALENDAR_BODY =
  /\bremoved from your calendar\b|\binvitation from google calendar\b|^\s*organi[sz]er\s*:|\bmicrosoft teams meeting\b|\bjoin with google meet\b|\binvite\.ics\b/im;
/** "Rosa Diaz cancelled this event." A ticket shop writes "We" or "The organiser". */
const PERSON_CHANGED =
  /^\s*(?!(?:we|the|our|your)\b)\p{L}+(?:\s\p{L}+){0,3}\s(?:cancel(?:l)?ed|updated|changed|accepted|declined) this event\b/iu;
const ASKS = /\?|\b(?:please|let me know|need|sign|approve|confirm|review)\b/i;
/** A request with no word of ASKS: "Could you send the signed copy", or an order at the start of a sentence. */
const ASKS_THE_READER =
  /\b(?:can|could|would|will) you\b|\byou (?:must|have to)\b|(?:^|[.!;:\n])\s*(?:kindly |then |also )?(?:send|return|reply|respond|submit|complete|upload|pay|forward)\b/i;

/**
 * True for the mail that a calendar service sends when an event changes. The
 * calendar itself carries that change, so the mail is never an item.
 *
 * "Cancelled: ..." alone is not enough, because a lost flight has that subject
 * too. It needs a sign of a calendar: the sender, the day in the subject, the
 * words of the body, or a colleague at the user's own company (`self`), whose
 * calendar sends it for them.
 */
export function isCalendarNotice(
  subject: string,
  body: string,
  from: string,
  self: Iterable<string> = [],
): boolean {
  if (CALENDAR_NOTICE.test(subject)) return true;
  if (/\bcalendar-(?:notification|server|noreply)@/i.test(from)) return true;
  if (/^\s*this event has been [^\n]*\bcalendar\b/i.test(body)) return true;
  if (!MAYBE_NOTICE.test(subject)) return false;
  if (EVENT_DAY.test(subject)) return true;
  if (ASKS.test(body)) return false;
  if (CALENDAR_BODY.test(body) || PERSON_CHANGED.test(body)) return true;
  if (/^\s*(?:event )?updated/i.test(subject)) return false;
  // A colleague can write "Accepted: the offer letter" and then ask: "Could you send the signed copy by Friday."
  if (ASKS_THE_READER.test(body)) return false;
  const domainOf = (address: string | null) => address?.split('@')[1]?.toLowerCase();
  const company = domainOf(emailFromHeader(from));
  return Boolean(
    company && !isSharedConsumerDomain(company) && [...self].some((address) => domainOf(address) === company),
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
