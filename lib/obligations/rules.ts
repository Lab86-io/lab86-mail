// Needs you, part 2 (docs/needs-you.md, "Part 2: rules decide the message").
// Jev gives the probabilities; these rules turn one assessment into the
// obligations of one thread. Pure: Convex (convex/obligations.ts) and the
// tests run the same code. Jev writes no text, so every line here comes from
// the source: the subject, the evidence message, and fixed copy.

import { assessmentDue, type JevAssessment, routineNoticeProbability } from '../jev/contract';
import { isVipSender } from '../notifications/mail-push';
import { emailFromHeader } from '../shared/format';
import { parseIsoInTimezone } from '../shared/timezones';
import {
  CHANGE_AUTO_CLOSE_MS,
  CHANGE_NOW_WINDOW_MS,
  OBLIGATION_SOURCE_LABELS,
  type ObligationDue,
  type ObligationKind,
  type ObligationSource,
  PUSH_PROBABILITY,
  type PushLevel,
} from './contract';
import {
  consequenceLine,
  type DueReading,
  dueFromSentences,
  eventLimitWords,
  isCalendarNotice,
  isOpenBill,
  localDate,
  matterRefs,
  talksToProgram,
  usableZone,
  ymd,
} from './evidence';

/** One message of the thread, as Jev read it (oldest to newest). */
export interface ObligationSourceMessage {
  id: string;
  from: string;
  to?: string;
  subject?: string;
  body: string;
  date: number;
}

export interface MailThreadFacts {
  accountId: string;
  threadId: string;
  subject: string;
  messages: ObligationSourceMessage[];
  /** The mailbox addresses of the user, lower case. */
  selfAddresses: string[];
  /** The Albatross that this thread belongs to, when one is known. */
  workId?: string;
}

export interface MailObligationSettings {
  vipSenders: string[];
  timezone: string;
  /** The Albatrosses that the user used in the last 7 days. */
  recentWorkIds?: string[];
  /** The names of the user, for a task in notes or a document ("Nora will send ..."). */
  ownerNames?: string[];
  /** A Jev correction (Not mine) excludes the thread or its sender. */
  excluded?: boolean;
  /** The probability that a push needs. The default is PUSH_PROBABILITY. */
  pushProbability?: number;
  /**
   * The 30-day fill (phase 1.1): the rows open in-app only, because the caller
   * does not push, and no row is time-sensitive, however new its source is. A
   * reply or an action of mail keeps its normal level: with a lower one, the
   * next check of the same old mail is a rise, and a rise pushes.
   */
  fill?: boolean;
}

/**
 * What the source says about time and consequence, kept on the row so that a
 * recommendation can cite it (lib/obligations/recommend.ts). Each text is
 * word for word.
 */
export interface RowEvidence {
  /** The words that give the due time: "by Friday", "today at noon". */
  dueText?: string;
  /** False when the words also give a clock time. */
  dueWholeDay?: boolean;
  /** The due time is a field of the source system, not words of its text. */
  dueField?: boolean;
  /** The time and the message of `dueText`, when a later message of the thread gives it. */
  dueSaidAt?: number;
  dueMessageId?: string;
  /** The words that name an event as the limit: "before the board call". */
  eventLimit?: string;
  /** The time of `eventLimit`, when a later message of the thread gives it. */
  eventLimitAt?: number;
  /** The sentence that says what stops, ends, or costs. */
  reason?: string;
  /** The message or item time of `reason`, and its message. */
  reasonAt?: number;
  reasonMessageId?: string;
  /** How many messages of the asker ask for it, when more than one does. */
  asks?: number;
  /** The user made this promise. */
  promise?: boolean;
  /** The source itself names the user as the one who must act. */
  named?: boolean;
  /** A change that reports a problem: the subject kind of it ("finance", "booking", "account"). */
  problem?: string;
  /** What the source system reports: a requested review, or failed checks. */
  state?: 'review_requested' | 'checks_failed';
  /** The names of the matter: issue keys, invoice numbers, links. */
  refs?: string[];
  /** The subject of the mail. It names the matter when the line of the row does not. */
  topic?: string;
}

/** The start of the line of a promise that the user made. */
export const PROMISED = 'You promised';

/** One obligation that a thread wants, before it is stored. */
export interface WantedObligation {
  evidence?: RowEvidence;
  kind: ObligationKind;
  title: string;
  asker: string;
  askerAddress?: string;
  why: string;
  excerpt?: string;
  due: ObligationDue;
  dueAt?: number;
  probability: number;
  pushLevel: PushLevel;
  /** The evidence message: the reply anchor and the deep link. Mail and codes only. */
  messageId?: string;
  workId?: string;
  /** The time of the source message or item. The age rules of a change read it. */
  sourceAt?: number;
  /** Where in the source ("#release", "LAB-212", the meeting title). */
  sourceLabel?: string;
  /** An https link that opens the item in its own app. */
  url?: string;
  /** Calendar items: the event (the series for a repeated event), its calendar, and its start. */
  eventId?: string;
  calendarId?: string;
  eventStart?: number;
}

const TITLE_CHARS = 160;
const EXCERPT_CHARS = 400;
const SOON_MS = 3 * 86_400_000;

/**
 * Phase 1.1: a change is time-sensitive only when it is new and it reports a
 * problem. A problem is a failed payment, a cancelled or moved booking, or a
 * locked account or a revoked credential. These cues find the problem in the
 * subject and the start of the evidence, by the subject kind of the verdict.
 */
const PROBLEM_CUES: Record<string, RegExp> = {
  finance:
    /\b(fail(?:ed|ure|s)?|declined?|unsuccessful|past due|overdue|insufficient funds|bounced|payment (?:problem|issue)|(?:could ?n[o']?t|unable to|did not|didn't) (?:be )?(?:process|charge|collect|complete)\w*)\b/i,
  booking:
    /\b(cancel(?:l?ed|lation|s)|resched\w*|moved|postponed|delayed|now departs|new (?:time|date)|time (?:has )?changed|no longer (?:available|scheduled|takes place)|rebooked|diverted)\b/i,
  account:
    /\b(lock(?:ed)?|suspend(?:ed)?|disabled|revoked|deactivated|compromised|unauthori[sz]ed|terminated|banned|blocked|restricted|expired)\b/i,
};

/**
 * Phase 1.1 cues of a routine notice: terms, privacy, and policy updates,
 * renewal and billing reminders, and feature news. Only a verdict without the
 * `routine_notice` answer (stored before the question existed) reads them.
 */
const ROUTINE_CUE =
  /\b(terms of (?:service|use)|terms and conditions|privacy (?:policy|notice|statement)|(?:services?|user|cardholder|customer|account) agreement|(?:updat\w*|chang\w*) (?:to )?(?:our|the|your) (?:terms|policies|policy|agreement|privacy)|policy updates?|will (?:automatically )?renew|renews? (?:on|soon)|renewal (?:notice|reminder)|auto-?renew\w*|new features?|introducing|what's new|service (?:notice|announcement)|billing reminder|statement is (?:ready|available))\b/i;

/** A `routine_notice` answer at or above this value drops the notice. */
export const ROUTINE_NOTICE_HIGH = 0.75;

/** The start of the evidence that the cues read: the opening, not the footer. */
function cueText(subject: string, evidence: string) {
  return `${subject}\n${clip(ownText(evidence) || evidence, 600)}`;
}

/** True when the subject and the evidence of a change name a problem of its subject kind. */
export function changeIsProblem(subjectKind: string, subject: string, evidence: string): boolean {
  const cue = PROBLEM_CUES[subjectKind];
  return Boolean(cue?.test(cueText(subject, evidence)));
}

function anyProblem(text: string) {
  return Object.values(PROBLEM_CUES).some((cue) => cue.test(text));
}

/**
 * True when the latest inbound message is a routine notice: a terms,
 * privacy, or policy update, a renewal or billing reminder, or a feature
 * announcement with no problem to fix (phase 1.1). Jev answers the
 * `routine_notice` question. A verdict from before the question reads the
 * routine cues of the subject and the evidence, and a problem cue cancels
 * them. The cues read notices only: mail from a person ("Introducing Priya",
 * "Please sign the services agreement") is never a routine notice by cue.
 */
export function isRoutineNotice(assessment: JevAssessment, subject: string): boolean {
  const probability = routineNoticeProbability(assessment);
  if (probability !== undefined) return probability >= ROUTINE_NOTICE_HIGH;
  if (assessment.purpose === 'conversation') return false;
  const text = cueText(subject, assessment.changeEvidence?.text ?? '');
  return ROUTINE_CUE.test(text) && !anyProblem(text);
}

/** Cuts text at a word end and adds an ellipsis when it is too long. */
export function clip(text: string, max: number): string {
  const clean = text.replace(/\s+/g, ' ').trim();
  if (clean.length <= max) return clean;
  const cut = clean.slice(0, max - 1);
  const space = cut.lastIndexOf(' ');
  return `${(space > max * 0.6 ? cut.slice(0, space) : cut).replace(/[\s,;:.-]+$/, '')}…`;
}

/** The display name of a header ("Maya Chen <maya@x.test>"), or its address. */
export function headerName(header: string | undefined): string {
  const raw = String(header || '').trim();
  const named = raw.match(/^\s*"?([^"<]*?)"?\s*<[^>]*>/);
  const name = named?.[1]?.trim();
  if (name) return name;
  return emailFromHeader(raw) || raw || 'Someone';
}

/** Mailbox names that belong to a function, not to a person. */
const ROLE_MAILBOX =
  /^(no-?reply|do-?not-?reply|donotreply|notifications?|notify|alerts?|updates?|mailer|support|help|billing|payments?|invoices?|accounts?|info|hello|hi|team|admin|service|services|security|news|newsletter|contact|sales)$/i;

/** A mailbox provider says nothing about the sender: two people there are not one company. */
const PERSONAL_MAIL_DOMAIN =
  /^(gmail|googlemail|outlook|hotmail|live|msn|yahoo|ymail|icloud|me|mac|aol|proton|protonmail|pm|gmx|fastmail|hey|zoho)\./i;
/** The second label of a two-part public suffix: "co" in bt.co.uk. */
const SUFFIX_LABEL = /^(co|com|org|net|ac|gov|edu|ne|or)$/i;

/** The company label of a domain: "stripe" in billing.stripe.com, "bt" in bt.co.uk. */
function companyLabel(domain: string) {
  const labels = domain.split('.');
  const second = labels.at(-2);
  return second && SUFFIX_LABEL.test(second) && labels.length >= 3 ? labels.at(-3) : second;
}

function titleWord(word: string) {
  return word.charAt(0).toUpperCase() + word.slice(1).toLowerCase();
}

/**
 * The name to show for an asker. A stored address reads as a name: the local
 * part of a person's mailbox ("pat.ohara@x.test" gives "Pat Ohara"), or the
 * company of a role mailbox ("billing@stripe.com" gives "Stripe"). Any other
 * asker stays as it is.
 */
export function readableAsker(asker: string): string {
  const raw = asker.trim();
  const match = /^([^\s@]+)@([^\s@]+\.[^\s@]+)$/.exec(raw);
  if (!match) return raw;
  const [, local, domain] = match;
  const parts = local.split(/[._-]+/).filter(Boolean);
  if (!ROLE_MAILBOX.test(local) && parts.length >= 2 && parts.every((part) => /^[a-z']+$/i.test(part)))
    return parts.map(titleWord).join(' ');
  if (PERSONAL_MAIL_DOMAIN.test(domain)) return raw;
  const host = companyLabel(domain);
  return host ? titleWord(host) : raw;
}

function firstAddress(list: string | undefined, self: Set<string>): string | undefined {
  for (const part of String(list || '').split(/[,;]/)) {
    const email = emailFromHeader(part);
    if (email && !self.has(email)) return part.trim();
  }
  return undefined;
}

/**
 * The text that the user wrote or read in one message: no quoted lines, no
 * earlier message below "On ... wrote:", and no signature.
 */
export function ownText(body: string): string {
  const lines: string[] = [];
  for (const line of String(body || '').split(/\r?\n/)) {
    if (/^\s*>/.test(line)) continue;
    if (/^\s*(--|__)\s*$/.test(line)) break;
    if (/^\s*On .{4,200}wrote:\s*$/i.test(line)) break;
    if (/^\s*-{2,}\s*(Original|Forwarded) Message/i.test(line)) break;
    lines.push(line);
  }
  return lines.join('\n').trim();
}

/** A Markdown heading names a section. It asks nothing, so it is never the line of a row. */
const MARKDOWN_HEADING = /^\s*#{1,6}\s/;

/** The words of one line without its Markdown marks: list marks, emphasis, and code ticks. */
export function plainLine(line: string): string {
  return line
    .replace(/^\s*(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ x]\]\s+)?)/i, '')
    .replace(/(\*\*|__|`)/g, '')
    .replace(/\s+/g, ' ')
    .trim();
}

/** The end of a sentence. The full stop of "Sept. 25" and "5 p.m. today" does not end one. */
const SENTENCE_END =
  /(?<=[.!?])(?<!\b(?:mr|mrs|ms|dr|st|no|vs|jan|feb|mar|apr|jun|jul|aug|sept?|oct|nov|dec|[ap]\.m|e\.g|i\.e)\.)\s+/i;

export function sentences(text: string): string[] {
  return ownText(text)
    .split(/\n+/)
    .filter((line) => !MARKDOWN_HEADING.test(line))
    .flatMap((line) => plainLine(line).split(SENTENCE_END))
    .map((sentence) => sentence.trim())
    .filter((sentence) => sentence.length >= 8 && /[a-z]/i.test(sentence) && !talksToProgram(sentence));
}

/** The text without the sentences that talk to a program: a name in one of them joins nothing. */
function aboutTheWork(text: string): string {
  return text
    .split(/\n+/)
    .flatMap((line) => line.split(SENTENCE_END))
    .filter((sentence) => !talksToProgram(sentence))
    .join('\n');
}

/** Section names of a pull request body. They say nothing about the work. */
const SECTION_NAMES =
  'summary|description|overview|context|motivation|background|changes|what(?: changed)?|why|notes?|test(?:ing| plan)|how to test|checklist';

/**
 * A connector stores the body of an item on one line, so the Markdown marks
 * stand in the middle of the text. This gives the lines back: at each mark,
 * and where a sentence starts after a list item with no full stop.
 */
export function unflattened(text: string): string {
  if (text.includes('\n') || !/(?:^|\s)(?:#{1,6}|[-*]) /.test(text)) return text;
  return text
    .replace(new RegExp(`(?:^|\\s)#{1,6} (?:(?:${SECTION_NAMES})\\b:?)?`, 'gi'), '\n')
    .replace(/\s(?=[-*] (?:\[[ x]\] )?\S)/gi, '\n')
    .replace(/(?<=[a-z0-9)`]) (?=(?:This|These|It|We|Please|Blocks|Closes|Fixes|Needs) )/g, '\n')
    .trim();
}

const REQUEST_CUE =
  /\b(please|can you|could you|would you|will you|let me know|need you|needs you|confirm|approve|review|sign|send|reply|respond|upload|pay|submit|complete)\b/i;
const PROMISE_CUE = /\b(i will|i'll|we will|we'll|i am going to|we are going to|will send|will get back)\b/i;
const CHANGE_CUE =
  /\b(cancel(?:l?ed)?|moved|changed|reschedul\w*|delayed|failed|declined|overdue|locked|suspended|now departs|new time)\b/i;

/**
 * A sentence that opens with "This may happen if..." leans on the sentence
 * before it, so it cannot stand alone as the line of a row.
 */
const NEEDS_REFERENT = /^(this|that|these|those|it|they)\b/i;

/** A question that points back at the sentence before it: "Does that work for you?" */
const LEANS_BACK =
  /^(?:(?:does|do|is|would|will|can|could) (?:that|this|it|these|those|either|any of)\b|ok\b|okay\b|sound|thoughts\b)/i;

/** A request whose object is only a pronoun: "Please pay it by November 16." The sentence before names the thing. */
const LEANING_OBJECT =
  /^(?:please |kindly |can you |could you |would you )*(?:pay|sign|send|return|review|approve|confirm|complete|check|fix|update|read|forward|share) (?:it|this|that|them|these|those)(?=\s*(?:[.?!,]|$)|\s+(?:in|out|over|by|before|today|tomorrow|back|when|if|as|and|to|on|until)\b)/iu;

/** The words that a document service puts before a comment. The first group is its author. */
const COMMENT_FROM =
  /^(?:comment from ([^:@]{2,60})|([^:@]{2,60}?) mentioned [^:]{2,60} in a comment)(?: on [^:]{2,40})?:\s*['"‘“]?/i;

/**
 * "The kits are late—can you pick a carrier?": the request alone is the line
 * of the row. The words before it stay in the source.
 */
const REQUEST_AFTER_DASH =
  /^[^?]{12,}?\s*[—–]\s*(?=(?:please|can|could|would|will|do|does|did|are|is|have|any chance|let me know)\b)(?!(?:\S+\s+){1,2}(?:it|this|that|these|those|they|them)\b)(?=(?:\S+\s+){4})/iu;

/** The words that open a message to one person: "Hi Nora,", "Nora,", "@Nora Castell". They say nothing. */
function withoutGreeting(sentence: string): string {
  const cut = sentence
    .replace(COMMENT_FROM, '')
    .replace(
      /^(?:hi|hello|hey|dear|good (?:morning|afternoon|evening))(?:\s+[\p{L}'.-]+){0,3}\s*[,!:-]\s*/iu,
      '',
    )
    .replace(/^(?:(?:hi|hello|hey)\s+)?@[\p{L}\p{N}_.'-]+(?:\s+\p{Lu}[\p{L}'-]+)?[,:]?\s+/iu, '')
    .replace(/^(?:hi|hello|hey)\s+(?=\p{Ll})/iu, '')
    .replace(/^[—–-]\s+/u, '')
    .replace(REQUEST_AFTER_DASH, '')
    .replace(
      /^(?!(?:today|tomorrow|tonight|(?:sun|mon|tues|wednes|thurs|fri|satur)day),)\p{Lu}[\p{L}'-]+,\s+(?=(?:please|can|could|would|will|which|what|when|where|who|how|do|does|did|are|is|have|any)\b)/iu,
      '',
    )
    .trim();
  const kept = cut.length >= 8 ? cut : sentence;
  return kept.charAt(0).toUpperCase() + kept.slice(1);
}

interface Ask {
  /** The line for the row. */
  line: string;
  /** The sentence, and the one that it leans on, word for word. */
  full: string;
  /** The sentence that asks, word for word. */
  sentence: string;
}

/** The part of a long sentence that holds the promise: "Here it is — I'll fix the link later." */
function promiseClause(sentence: string): string | undefined {
  const parts = sentence.split(/\s+[—–-]\s+|;\s+/);
  // A sentence that asks first is a request, whatever it promises later.
  if (REQUEST_CUE.test(parts[0])) return undefined;
  const part = parts.length > 1 ? parts.find((entry) => PROMISE_CUE.test(entry)) : undefined;
  if (!part || part.length < 12) return undefined;
  return part.charAt(0).toUpperCase() + part.slice(1);
}

/** The sentence of the evidence that says what is owed, or undefined. */
function askOf(all: readonly string[], kind: ObligationKind): Ask | undefined {
  const find = (test: (sentence: string) => boolean) => all.findIndex(test);
  const first = (...tests: Array<(sentence: string) => boolean>) => {
    for (const test of tests) {
      const index = find(test);
      if (index >= 0) return index;
    }
    return -1;
  };
  const index =
    kind === 'waiting'
      ? find((sentence) => PROMISE_CUE.test(sentence) || sentence.endsWith('?'))
      : kind === 'reply'
        ? first(
            (sentence) => sentence.endsWith('?'),
            (sentence) => REQUEST_CUE.test(sentence),
          )
        : kind === 'change'
          ? find((sentence) => CHANGE_CUE.test(sentence) && !NEEDS_REFERENT.test(sentence))
          : find((sentence) => REQUEST_CUE.test(sentence) || PROMISE_CUE.test(sentence));
  if (index < 0) return undefined;
  const sentence = all[index];
  const promise = kind === 'action' || kind === 'waiting' ? promiseClause(sentence) : undefined;
  if (promise) return { sentence, full: sentence, line: clip(promise, TITLE_CHARS) };
  const leans = LEANS_BACK.test(sentence) || LEANING_OBJECT.test(sentence);
  const before = index > 0 && leans ? all[index - 1] : undefined;
  const joined = before ? `${withoutGreeting(before)} ${sentence}` : undefined;
  // Too long together: the sentence that names the thing says more than "Please send it in".
  const alone = before && LEANING_OBJECT.test(sentence) ? before : sentence;
  return {
    sentence,
    full: before ? `${before} ${sentence}` : sentence,
    line: joined && joined.length <= TITLE_CHARS ? joined : clip(withoutGreeting(alone), TITLE_CHARS),
  };
}

/** The line that says what is owed, from the evidence, or undefined. */
export function requestLine(text: string, kind: ObligationKind): string | undefined {
  return askOf(sentences(text), kind)?.line;
}

function subjectOf(subject: string) {
  return clip(subject.replace(/^\s*((re|fwd?|aw|wg)\s*:\s*)+/i, '').trim() || '(no subject)', 120);
}

/** The line when the evidence has no clear request sentence. */
export function fallbackTitle(kind: ObligationKind, subject: string): string {
  const topic = subjectOf(subject);
  if (kind === 'reply') return `Reply about ${topic}`;
  if (kind === 'action') return `Action needed: ${topic}`;
  if (kind === 'waiting') return `Waiting for an answer: ${topic}`;
  // The subject says what changed. A prefix adds no fact, and the row already has the sender.
  if (kind === 'change') return topic;
  return `Sign-in code: ${topic}`;
}

const CHANGE_TOPICS: Record<string, string> = {
  finance: 'a payment or a bill',
  booking: 'a booking',
  account: 'an account',
  order: 'an order',
};

/** "Why this needs you": one fixed sentence for each kind. */
export function whyLine(kind: ObligationKind, asker: string, subjectKind?: string): string {
  if (kind === 'reply')
    return `${asker} asked you something that is still open. No reply from you came after it.`;
  if (kind === 'action') return `This thread asks you to do something that is not done yet.`;
  if (kind === 'waiting') return `You wait for ${asker}. No answer is in the thread yet.`;
  if (kind === 'change')
    return `${asker} reports a change to ${CHANGE_TOPICS[subjectKind || ''] || 'something you have'}.`;
  return `${asker} sent a sign-in code. This closes when you use the code or when it expires.`;
}

/**
 * The due time that the words of a source give, or undefined: "by Friday",
 * "today at noon", "until November 16". `now` is the time of the message, so
 * "by Friday" means the Friday after it. An unclear day ("next Friday", two
 * different days) gives none. The rules of the reading are in evidence.ts.
 */
export function dueFromText(
  text: string,
  timezone: string,
  now: number,
  kind: ObligationKind = 'reply',
): DueReading | undefined {
  const all = sentences(text);
  return dueFromSentences(all, kind === 'change' ? undefined : askOf(all, kind)?.full, timezone, now);
}

/** The start of the local day of `now` in the zone (UTC for an unknown zone). */
export function startOfLocalDay(now: number, timezone: string): number {
  const zone = usableZone(timezone);
  return parseIsoInTimezone(`${ymd(localDate(now, zone))}T00:00:00`, zone, 'dayStart');
}

function evidenceMessage(facts: MailThreadFacts, messageId: string) {
  return facts.messages.find((message) => message.id === messageId) ?? facts.messages.at(-1);
}

/** The person or service to name for an obligation, and their address. */
function askerOf(message: ObligationSourceMessage | undefined, self: Set<string>) {
  const fromEmail = emailFromHeader(message?.from);
  const ownMessage = Boolean(fromEmail && self.has(fromEmail));
  // A message by the user (a request it sent, or its own promise) names the
  // other person: the first recipient that is not the user.
  const header = (ownMessage && firstAddress(message?.to, self)) || message?.from;
  return { asker: headerName(header), askerAddress: emailFromHeader(header) || undefined };
}

/** A message that asks again: "any news?", "just following up". */
const NUDGE_CUE =
  /\b(any (?:news|update|thoughts|progress)|follow(?:ing)?[- ]?up|check(?:ing)? in|(?:gentle |quick )?reminder|still (?:need|wait)\w*|bump(?:ing)?|second (?:notice|request))\b/i;

/** The promise of the other person, when it came after the owner's question. */
function promiseEvidence(
  evidence: { messageId: string; text: string },
  facts: MailThreadFacts,
  self: Set<string>,
) {
  const from = facts.messages.findIndex((message) => message.id === evidence.messageId);
  const promise = facts.messages.slice(from + 1).findLast((message) => {
    const sender = emailFromHeader(message.from);
    return sender && !self.has(sender) && sentences(message.body).some((line) => PROMISE_CUE.test(line));
  });
  return promise ? { messageId: promise.id, text: promise.body } : evidence;
}

/**
 * The due time and the cited words of one mail item. A later message of
 * another person counts too ("We can hold your booth until Monday"), and the
 * newest one wins.
 */
function mailEvidence(
  kind: ObligationKind,
  text: string,
  message: ObligationSourceMessage | undefined,
  facts: MailThreadFacts,
  self: Set<string>,
  timezone: string,
  now: number,
): { due?: DueReading; evidence: RowEvidence } {
  const own = Boolean(message && self.has(emailFromHeader(message.from) || ''));
  const index = message ? facts.messages.indexOf(message) : -1;
  const later =
    kind === 'change' || index < 0
      ? []
      : facts.messages.slice(index + 1).filter((entry) => !self.has(emailFromHeader(entry.from) || ''));
  const ask = kind === 'change' ? undefined : askOf(sentences(text), kind);
  const sources = [
    { lines: sentences(text), at: message?.date ?? now, id: message?.id, ask: ask?.full },
    ...later.map((entry) => ({
      lines: sentences(entry.body),
      at: entry.date,
      id: entry.id,
      ask: undefined as string | undefined,
    })),
  ].reverse();
  let due: DueReading | undefined;
  let dueSource: { at: number; id?: string } | undefined;
  let eventLimit: { words: string; at: number; id?: string } | undefined;
  let reason: { text: string; at: number; id?: string } | undefined;
  for (const source of sources) {
    if (!due) {
      due = dueFromSentences(source.lines, source.ask, timezone, source.at);
      if (due) dueSource = source;
    }
    const limit = eventLimit || kind === 'change' ? undefined : eventLimitWords(source.lines);
    if (limit) eventLimit = { words: limit, at: source.at, id: source.id };
    const line = reason ? undefined : consequenceLine(source.lines, ask?.sentence);
    if (line) reason = { text: line, at: source.at, ...(source.id ? { id: source.id } : {}) };
  }
  const asker = emailFromHeader(message?.from);
  const asks =
    kind === 'reply' && !own
      ? 1 +
        later.filter(
          (entry) =>
            emailFromHeader(entry.from) === asker &&
            sentences(entry.body).some((line) => line.endsWith('?') || NUDGE_CUE.test(line)),
        ).length
      : 1;
  const refs = matterRefs(`${facts.subject}\n${aboutTheWork(ownText(text))}`);
  // The mail of an invitation joins the calendar item of the same event.
  const invitation = /^\s*(?:updated )?invitation(?: with note)?:\s*(.+?)\s+@\s/i.exec(facts.subject)?.[1];
  if (invitation) refs.unshift(`event:${invitation.toLowerCase()}`);
  return {
    ...(due ? { due } : {}),
    evidence: {
      ...(due ? { dueText: due.text, dueWholeDay: due.wholeDay } : {}),
      ...(dueSource?.id && dueSource.id !== message?.id
        ? { dueSaidAt: dueSource.at, dueMessageId: dueSource.id }
        : {}),
      ...(eventLimit ? { eventLimit: eventLimit.words } : {}),
      ...(eventLimit && eventLimit.id !== message?.id ? { eventLimitAt: eventLimit.at } : {}),
      ...(reason
        ? { reason: reason.text, reasonAt: reason.at, ...(reason.id ? { reasonMessageId: reason.id } : {}) }
        : {}),
      ...(asks > 1 ? { asks } : {}),
      ...(own && kind === 'action' ? { promise: true } : {}),
      ...(refs.length ? { refs } : {}),
      ...((kind === 'reply' || kind === 'action') && facts.subject.trim()
        ? { topic: subjectOf(facts.subject) }
        : {}),
    },
  };
}

/**
 * The obligations that one Jev assessment of one thread wants. It follows the
 * rule table in docs/needs-you.md:
 *
 * - A promotion or a newsletter gives none. A thread that a correction
 *   excludes (Not mine) gives none.
 * - `reply` and `action` push (normal) when the asker is a person and the
 *   item is due today or soon, the sender is a VIP, or the item belongs to an
 *   Albatross that the user used in the last 7 days. Otherwise they are
 *   in-app only.
 * - `change` with a finance, booking, or account subject pushes at the
 *   time-sensitive level. Another change is in-app only.
 * - `waiting` is in-app only.
 * - A kind in the uncertain band is not in `assessment.obligations` (Jev
 *   keeps only clear kinds with evidence), so it gives none.
 *
 * Each push also needs the probability of the push bar (PUSH_PROBABILITY).
 */
/** From this routine-notice answer on, a weak ask stays closed. */
const LIKELY_ROUTINE_MAX = 0.35;

/**
 * "Reply with your sign-off by 3 PM today" is a reply and an action, so the
 * classifier splits its yes and neither answer passes the bar. The item opens
 * when three facts agree: one answer is at least NAMED_PROBABILITY, the
 * newest message is from another person and asks in words, and those words
 * give a limit. It opens in the app only.
 */
function likelyAsk(
  assessment: JevAssessment,
  facts: MailThreadFacts,
  self: Set<string>,
  timezone: string,
): { kind: 'reply' | 'action'; messageId: string; text: string; probability: number } | undefined {
  const { reply = 0, action = 0 } = assessment.probabilities;
  const routine = routineNoticeProbability(assessment) ?? 0;
  const kind = reply >= action ? 'reply' : 'action';
  const probability = Math.max(reply, action);
  // Above the bar, the classifier already gave its item, or it found no message for it.
  if (probability < NAMED_PROBABILITY || probability >= OPEN_PROBABILITY) return undefined;
  if (routine > LIKELY_ROUTINE_MAX) return undefined;
  const message = facts.messages.at(-1);
  const from = emailFromHeader(message?.from);
  if (!message || !from || self.has(from)) return undefined;
  if (isCalendarNotice(message.subject || facts.subject, message.body, message.from, self)) return undefined;
  const lines = sentences(message.body);
  if (!lines.some((line) => REQUEST_CUE.test(line))) return undefined;
  const reading = dueFromSentences(lines, askOf(lines, kind)?.full, timezone, message.date);
  if (!reading) return undefined;
  // The classifier sees the limit too, or the words give a clock time: "before our 3pm pickup".
  if (assessment.due !== 'today' && assessment.due !== 'soon' && reading.wholeDay) return undefined;
  return { kind, messageId: message.id, text: message.body, probability };
}

/**
 * A date in the words orders the row, but it does not push alone: the
 * classifier must also see a limit. A better reader must not mean more pushes.
 */
function pushesByDue(due: ObligationDue, dueAt: number | undefined, now: number) {
  return (
    due === 'today' || due === 'soon' || (due !== 'none' && dueAt !== undefined && dueAt <= now + SOON_MS)
  );
}

export function mailObligations(
  assessment: JevAssessment,
  facts: MailThreadFacts,
  settings: MailObligationSettings,
  now: number,
): WantedObligation[] {
  if (settings.excluded) return [];
  if (assessment.purpose === 'promotion' || assessment.purpose === 'newsletter') return [];
  const self = new Set(facts.selfAddresses.map((address) => address.toLowerCase()));
  const bar = settings.pushProbability ?? PUSH_PROBABILITY;
  const due = assessmentDue(assessment);
  const person = assessment.purpose === 'conversation';
  const workRecent = Boolean(facts.workId && (settings.recentWorkIds || []).includes(facts.workId));
  // Phase 1.1: a routine notice never opens a change or an action.
  const routine = isRoutineNotice(assessment, facts.subject);
  const wanted: WantedObligation[] = [];
  const build = (
    kind: ObligationKind,
    evidence: { messageId: string; text: string },
    probability: number,
  ): WantedObligation => {
    const message = evidenceMessage(facts, evidence.messageId);
    const { asker, askerAddress } = askerOf(message, self);
    const words = mailEvidence(kind, evidence.text, message, facts, self, settings.timezone, now);
    const excerpt = clip(ownText(evidence.text) || evidence.text, EXCERPT_CHARS);
    const line = requestLine(evidence.text, kind) ?? fallbackTitle(kind, facts.subject);
    return {
      kind,
      // The row names the other person, so without these words the promise reads as theirs.
      title:
        words.evidence.promise && PROMISE_CUE.test(line)
          ? `${PROMISED}: “${clip(line.replace(/\.$/, ''), TITLE_CHARS - 20)}”`
          : line,
      asker,
      ...(askerAddress ? { askerAddress } : {}),
      why: whyLine(kind, asker, assessment.subjectKind),
      ...(excerpt ? { excerpt } : {}),
      due,
      ...(words.due ? { dueAt: words.due.at } : {}),
      probability,
      pushLevel: 'none',
      messageId: message?.id ?? evidence.messageId,
      ...(facts.workId ? { workId: facts.workId } : {}),
      sourceAt: message?.date ?? now,
      ...(Object.keys(words.evidence).length ? { evidence: words.evidence } : {}),
    };
  };
  const messageOf = (messageId: string) => evidenceMessage(facts, messageId);
  const isOwn = (message: ObligationSourceMessage | undefined) => {
    const from = emailFromHeader(message?.from);
    return Boolean(from && self.has(from));
  };
  // The calendar carries a change of its own events, so its mail is no item.
  const calendarNotice = (messageId: string) => {
    const message = messageOf(messageId);
    return isCalendarNotice(
      message?.subject || facts.subject,
      message?.body ?? '',
      message?.from ?? '',
      self,
    );
  };
  for (const obligation of assessment.obligations) {
    // A bill that the owner must pay is work, also when it reads as a routine notice.
    if (routine && obligation.kind === 'action' && !isOpenBill(ownText(obligation.evidence.text))) continue;
    if (calendarNotice(obligation.evidence.messageId)) continue;
    // The owner's own question is not a question to answer.
    if (obligation.kind === 'reply' && isOwn(messageOf(obligation.evidence.messageId))) continue;
    const evidence =
      obligation.kind === 'waiting' ? promiseEvidence(obligation.evidence, facts, self) : obligation.evidence;
    const item = build(obligation.kind, evidence, obligation.probability);
    if (
      obligation.kind !== 'waiting' &&
      person &&
      !obligation.weakEvidence &&
      obligation.probability >= bar
    ) {
      const dueSoon = pushesByDue(due, item.dueAt, now);
      const vip = isVipSender(item.askerAddress, settings.vipSenders);
      if (dueSoon || vip || workRecent) item.pushLevel = 'normal';
    }
    wanted.push(item);
  }
  const likely = likelyAsk(assessment, facts, self, settings.timezone);
  if (likely && !wanted.some((item) => item.kind === 'reply' || item.kind === 'action'))
    wanted.push(build(likely.kind, likely, likely.probability));
  if (
    assessment.meaningfulChange &&
    assessment.changeEvidence &&
    !routine &&
    !calendarNotice(assessment.changeEvidence.messageId)
  ) {
    const probability = assessment.probabilities.change ?? 1;
    const item = build('change', assessment.changeEvidence, probability);
    const age = now - (item.sourceAt ?? now);
    const problem = changeIsProblem(assessment.subjectKind, facts.subject, assessment.changeEvidence.text);
    if (problem) item.evidence = { ...item.evidence, problem: assessment.subjectKind };
    // A change older than CHANGE_AUTO_CLOSE_MS has aged out: it does not open.
    if (age < CHANGE_AUTO_CLOSE_MS) {
      if (!settings.fill && age < CHANGE_NOW_WINDOW_MS && probability >= bar && problem)
        item.pushLevel = 'time_sensitive';
      wanted.push(item);
    }
  }
  return wanted;
}

/** The fields of a recorded one-time code that its obligation reads. */
export interface CodeFacts {
  messageId: string;
  from: string;
  subject: string;
  issuer?: string;
  label?: string;
  confidence: number;
  expiresAt: number;
}

/**
 * A one-time code is an obligation of kind `code`: it pushes at once at the
 * time-sensitive level, and quiet hours and the hourly limit never hold it.
 */
export function codeObligation(code: CodeFacts): WantedObligation {
  const asker = clip(code.issuer?.trim() || headerName(code.from), 80);
  const askerAddress = emailFromHeader(code.from) || undefined;
  return {
    kind: 'code',
    title: `Sign-in code for ${asker}`,
    asker,
    ...(askerAddress ? { askerAddress } : {}),
    why: whyLine('code', asker),
    excerpt: clip(code.subject || code.label || 'Sign-in code', EXCERPT_CHARS),
    due: 'today',
    dueAt: code.expiresAt,
    probability: Math.max(0, Math.min(1, code.confidence)),
    pushLevel: 'time_sensitive',
    messageId: code.messageId,
  };
}

// ---------------------------------------------------------------------------
// Connected sources (phase 2): Slack, Atlassian, Granola, Drive, GitHub, and
// Bitbucket. Jev labels each content item (lib/content/intelligence.ts); an
// actionable item that is not resolved is an `action` of the owner.
// ---------------------------------------------------------------------------

/** A content item older than this opens no obligation (the same window as the mail fill). */
export const CONTENT_OBLIGATION_WINDOW_MS = 30 * 86_400_000;
/**
 * A probability at or above this opens a content item in which the source
 * itself names the user: a direct message with a question, an assigned issue,
 * a requested review. The bar without a name is `actionable` (0.85).
 */
export const NAMED_PROBABILITY = 0.55;
/** A probability at or above this opens an item. The noulHigh of Jev 1.13. */
export const OPEN_PROBABILITY = 0.75;

/** The obligation source of a content index source, or undefined for mail, attachments, and documents. */
export function contentObligationSource(source: string): ObligationSource | undefined {
  switch (source) {
    case 'slack':
      return 'slack';
    case 'jira':
    case 'atlassian':
      return 'atlassian';
    case 'granola':
      return 'granola';
    case 'google_drive':
    case 'onedrive':
      return 'drive';
    case 'github':
      return 'github';
    case 'bitbucket':
      return 'bitbucket';
    default:
      return undefined;
  }
}

/**
 * What the GitHub and Bitbucket loaders know about the owner and one item
 * (lib/mcp/sync.ts). The content text says it in words, so Jev can classify
 * the item for the owner.
 */
export type OwnerFact = 'review_requested' | 'mentioned' | 'assigned' | 'checks_failed' | 'authored';

const OWNER_FACT_LINES: Record<OwnerFact, string> = {
  review_requested: 'A review of this pull request is requested from the owner.',
  mentioned: 'The owner is mentioned in this item.',
  assigned: 'This item is assigned to the owner.',
  checks_failed: "Checks failed on the owner's branch.",
  authored: 'The owner opened this item.',
};

const OWNER_FACT_TITLES: Partial<Record<OwnerFact, string>> = {
  checks_failed: 'Fix the failed checks',
  review_requested: 'Review',
  assigned: 'Assigned to you',
  mentioned: 'Mentioned',
};

/** The known owner facts in a stored list, in a fixed order. Unknown values are left out. */
export function ownerFacts(value: unknown): OwnerFact[] {
  const list = Array.isArray(value) ? value : [];
  return (Object.keys(OWNER_FACT_LINES) as OwnerFact[]).filter((fact) => list.includes(fact));
}

/** The owner facts as sentences for the content text. */
export function ownerFactText(value: unknown): string {
  return ownerFacts(value)
    .map((fact) => OWNER_FACT_LINES[fact])
    .join('\n');
}

/** True when a fact asks something of the owner. `authored` alone asks nothing. */
function hasOwnerAsk(facts: readonly OwnerFact[] | undefined) {
  return (facts ?? []).some((fact) => fact !== 'authored');
}

/** The content labels that the rules read (lib/content/contract.ts). */
export interface ContentLabelFacts {
  kind: string;
  actionable: boolean;
  resolved: boolean;
  workId: string | null;
  due?: ObligationDue;
  actionableProbability?: number;
}

/** One content item, with the facts of its source row. */
export interface ContentItemFacts {
  /** The content index source ("slack", "jira", "google_drive", ...). */
  source: string;
  title: string;
  text: string;
  url?: string;
  modifiedAt: number;
  deleted: boolean;
  /** The person who wrote the item, from the source row. */
  author?: string;
  /** Where in the source: a channel, an issue key, a repository and number. */
  sourceLabel?: string;
  ownerFacts?: OwnerFact[];
  /** The words of the item without its title and the search terms. */
  body?: string;
  /** The source names the user: a mention, a direct message, or an assignment. */
  directed?: boolean;
  /** The due date field of the source system, "2026-11-17". */
  dueDate?: string;
}

/** The connector row of one content item (convex/schema.ts `mcpItems`), as the rules read it. */
export interface ConnectorRowFacts {
  externalId: string;
  kind?: string;
  author?: string;
  repository?: string;
  /** The words of the item without the search terms: the Slack message, the pull request body. */
  summary?: string;
  /** What the source says about the user: "mentioned you", or the state of the item. */
  state?: string;
  assignedToUser?: boolean;
  raw?: any;
}

/** Where in the source an item is: "#release", "LAB-212", "northwind/web #482", a meeting or file title. */
export function connectorSourceLabel(
  source: string,
  title: string,
  row?: ConnectorRowFacts,
): string | undefined {
  const raw = row?.raw && typeof row.raw === 'object' ? row.raw : {};
  if (source === 'slack')
    return raw.directMessage ? 'Direct message' : raw.channelName ? `#${raw.channelName}` : 'Slack';
  if (source === 'jira') return typeof raw.key === 'string' && raw.key ? raw.key : undefined;
  if (source === 'github') {
    const match = /^github:[a-z_]+:(.+)#(\d+)$/.exec(row?.externalId || '');
    return match ? `${match[1]} #${match[2]}` : row?.repository;
  }
  if (source === 'bitbucket') {
    const repository = raw.destination?.repository?.full_name || raw.source?.repository?.full_name;
    return repository && raw.id !== undefined ? `${repository} #${raw.id}` : repository || undefined;
  }
  return title || undefined;
}

/** The rule facts of one content item and its connector row. */
export function contentItemFacts(
  item: { source: string; title: string; text: string; url?: string; modifiedAt: number; deleted: boolean },
  row?: ConnectorRowFacts,
): ContentItemFacts {
  const raw = row?.raw && typeof row.raw === 'object' ? row.raw : {};
  const facts = ownerFacts(raw.ownerFacts);
  const label = connectorSourceLabel(item.source, item.title, row);
  const directed =
    item.source === 'slack'
      ? Boolean(raw.directMessage) || /^(?:mentioned you|direct message)$/i.test(row?.state ?? '')
      : item.source === 'jira' && row?.assignedToUser === true && raw.statusCategory !== 'done';
  return {
    source: item.source,
    title: item.title,
    text: item.text,
    ...(item.url ? { url: item.url } : {}),
    modifiedAt: item.modifiedAt,
    deleted: item.deleted,
    ...(row?.author ? { author: row.author } : {}),
    ...(label ? { sourceLabel: label } : {}),
    ...(facts.length ? { ownerFacts: facts } : {}),
    ...(row?.summary ? { body: row.summary } : {}),
    ...(directed ? { directed } : {}),
    ...(typeof raw.due === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(raw.due) ? { dueDate: raw.due } : {}),
  };
}

/** A message to a whole channel names no one. */
const BROADCAST = /@(?:channel|here|everyone)\b/i;

/**
 * The sentence in which the source itself asks the user, or true for a fact of
 * the source system (an assigned issue, a requested review, a failed check).
 * Undefined when the source names no one: then only Jev's answer counts.
 */
function namedAsk(
  item: ContentItemFacts,
  source: ObligationSource,
  lines: readonly string[],
  names: readonly string[],
) {
  if (source === 'github' || source === 'bitbucket') return hasOwnerAsk(item.ownerFacts) || undefined;
  if (source === 'atlassian') return item.directed || undefined;
  if (source === 'slack') {
    if (!item.directed || BROADCAST.test(lines.join(' '))) return undefined;
    return askOf(lines, 'reply')?.sentence;
  }
  // Notes and documents: a sentence that gives the user a task by name.
  const name = names.flatMap((full) => [full, full.split(/\s+/)[0]]).filter((part) => part.length >= 3);
  if (!name.length) return undefined;
  const who = name.map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  const task = new RegExp(
    `(?:@(?:${who})\\b.*\\b(?:please|can you|could you|to)\\b|\\b(?:${who})\\s+(?:will|to|must|should|needs to|has to|agreed to)\\b|\\b(?:${who}),\\s+(?:please|can|could|would|will) \\w)`,
  );
  return lines.find((line) => task.test(line));
}

function httpsUrl(value: string | undefined) {
  if (!value) return undefined;
  try {
    const url = new URL(value);
    return url.protocol === 'https:' ? url.href : undefined;
  } catch {
    return undefined;
  }
}

/**
 * The `action` that one labelled content item wants, or null. It follows the
 * rule table of docs/needs-you.md: an item that Jev labels actionable for the
 * owner, and not resolved, is an action. It pushes by the same rules as a
 * mail action: the asker is a person, the item passes the push bar, and it
 * is due today or soon, the asker is a VIP, or the item belongs to an
 * Albatross that the user used in the last 7 days. Noise, a deleted item, an
 * item older than CONTENT_OBLIGATION_WINDOW_MS, and an item that a Not mine
 * excludes give none.
 */
export function contentObligation(
  item: ContentItemFacts,
  labels: ContentLabelFacts,
  settings: MailObligationSettings,
  now: number,
): WantedObligation | null {
  const source = contentObligationSource(item.source);
  if (!source || settings.excluded || item.deleted) return null;
  if (labels.resolved || labels.kind === 'noise') return null;
  if (now - item.modifiedAt > CONTENT_OBLIGATION_WINDOW_MS) return null;
  // A code host names what it asks of the owner: a review, a mention, an
  // assignment, or a failed check. Without that fact the item is only the
  // owner's own open work. The Bitbucket loader lists the owner's own pull
  // requests, so the text of each one reads as a request to the owner.
  if ((source === 'github' || source === 'bitbucket') && !hasOwnerAsk(item.ownerFacts)) return null;
  // The content text starts with the item title: the request is in the body.
  const body =
    item.body ??
    (item.title && item.text.startsWith(item.title) ? item.text.slice(item.title.length) : item.text);
  const lines = sentences(unflattened(body));
  // Words to a program and nothing else ask nothing of the user.
  if (!lines.length && body.trim() && !aboutTheWork(unflattened(body)).trim()) return null;
  const named = namedAsk(item, source, lines, settings.ownerNames ?? []);
  const probability = labels.actionableProbability ?? (labels.actionable ? PUSH_PROBABILITY : 0);
  // The source names the user: a smaller probability is enough.
  if (!labels.actionable && !(named && probability >= NAMED_PROBABILITY)) return null;
  const sourceName = OBLIGATION_SOURCE_LABELS[source];
  const comment = typeof named === 'string' ? COMMENT_FROM.exec(named) : null;
  const author = item.author?.trim() || (comment?.[1] ?? comment?.[2])?.trim();
  const asker = clip(author || sourceName, 80);
  const askerAddress = emailFromHeader(author) || undefined;
  const due = labels.due ?? 'none';
  const ask = typeof named === 'string' ? named : askOf(lines, 'action')?.full;
  // The due field of a tracker is a fact. The words of the item count only without it.
  const dueReading = item.dueDate
    ? undefined
    : dueFromSentences(lines, ask, settings.timezone, item.modifiedAt);
  const dueAt = item.dueDate
    ? parseIsoInTimezone(`${item.dueDate}T23:59:59`, usableZone(settings.timezone), 'due') + 999
    : dueReading?.at;
  const facts = item.ownerFacts ?? [];
  const lead = facts.map((fact) => OWNER_FACT_TITLES[fact]).find(Boolean);
  const topic = clip(plainLine(item.title || sourceName), 120);
  // A task of a tracker is its own title. The first sentence of its text is only a detail.
  const line =
    source === 'atlassian'
      ? topic
      : typeof named === 'string'
        ? clip(withoutGreeting(named), TITLE_CHARS)
        : requestLine(unflattened(body), 'action');
  // The stored title of a chat message starts with its channel and its author.
  const plain = source === 'slack' && lines[0] ? clip(withoutGreeting(lines[0]), TITLE_CHARS) : undefined;
  const title = lead ? `${lead}: ${topic}` : (line ?? plain ?? `Action needed: ${topic}`);
  const workId = labels.workId && !labels.workId.startsWith('proposal:') ? labels.workId : undefined;
  const excerpt = clip(item.text, EXCERPT_CHARS);
  // The title of a review names the change, so the row also shows what the author asks.
  const reason =
    consequenceLine(lines, typeof named === 'string' ? named : undefined) ??
    (lead ? askOf(lines, 'reply')?.sentence : undefined);
  const eventLimit = eventLimitWords(lines);
  const refs = matterRefs(aboutTheWork(`${item.sourceLabel ?? ''}\n${item.title}\n${body}`));
  const evidence: RowEvidence = {
    ...(dueReading ? { dueText: dueReading.text, dueWholeDay: dueReading.wholeDay } : {}),
    ...(item.dueDate ? { dueField: true } : {}),
    ...(eventLimit ? { eventLimit } : {}),
    ...(reason ? { reason, reasonAt: item.modifiedAt } : {}),
    ...(named ? { named: true } : {}),
    ...(facts.includes('review_requested')
      ? { state: 'review_requested' as const }
      : facts.includes('checks_failed')
        ? { state: 'checks_failed' as const }
        : {}),
    ...(refs.length ? { refs } : {}),
  };
  const wanted: WantedObligation = {
    kind: 'action',
    title: clip(title, TITLE_CHARS),
    asker,
    ...(askerAddress ? { askerAddress } : {}),
    why: `This ${sourceName} item asks you to do something that is not done yet.`,
    ...(excerpt ? { excerpt } : {}),
    due,
    ...(dueAt !== undefined ? { dueAt } : {}),
    probability,
    pushLevel: 'none',
    ...(workId ? { workId } : {}),
    sourceAt: item.modifiedAt,
    ...(item.sourceLabel ? { sourceLabel: clip(item.sourceLabel, 120) } : {}),
    ...(httpsUrl(item.url) ? { url: httpsUrl(item.url) } : {}),
    ...(Object.keys(evidence).length ? { evidence } : {}),
  };
  // Drive and Granola name no person who asked: their items are in-app only.
  const person = source !== 'drive' && source !== 'granola';
  const bar = settings.pushProbability ?? PUSH_PROBABILITY;
  if (!settings.fill && person && probability >= bar) {
    const dueSoon = pushesByDue(due, dueAt, now);
    const vip = isVipSender(askerAddress, settings.vipSenders);
    const workRecent = Boolean(workId && (settings.recentWorkIds || []).includes(workId));
    if (dueSoon || vip || workRecent) wanted.pushLevel = 'normal';
  }
  return wanted;
}

// ---------------------------------------------------------------------------
// Calendar (phase 4): invitations without an answer (`rsvp`), and meetings
// in the next 24 hours that need preparation (`prepare`).
// ---------------------------------------------------------------------------

/** An invitation opens an `rsvp` item when its event starts in this window. */
export const RSVP_WINDOW_MS = 14 * 86_400_000;
/** Jev asks the `prepare` question for events that start in this window. */
export const PREPARE_WINDOW_MS = 24 * 3_600_000;
/** A closed row stays this long, then the sweep removes it. */
export const CLOSED_RETENTION_MS = 30 * 86_400_000;

export interface CalendarPerson {
  email?: string;
  name?: string;
  /** Participants: yes, no, maybe, or noreply. */
  status?: string;
}

/** One calendar event row (convex/schema.ts `calendarEvents`), as the rules read it. */
export interface CalendarEventFacts {
  accountId: string;
  providerCalendarId: string;
  providerEventId: string;
  masterEventId?: string;
  title: string;
  description?: string;
  location?: string;
  status?: string;
  startAt: number;
  endAt: number;
  allDay?: boolean;
  organizer?: CalendarPerson | null;
  participants?: CalendarPerson[] | null;
  htmlLink?: string;
}

/** The event that an item names: the series of a repeated event, else the event. */
export function calendarEventId(event: Pick<CalendarEventFacts, 'providerEventId' | 'masterEventId'>) {
  return event.masterEventId || event.providerEventId;
}

/** The source key of one calendar item: `calendar:<accountId>:<eventId>`. */
export function calendarSourceKey(accountId: string, eventId: string) {
  return `calendar:${accountId}:${eventId}`;
}

function personEmail(person: CalendarPerson | null | undefined) {
  return String(person?.email || '')
    .trim()
    .toLowerCase();
}

function personName(person: CalendarPerson | null | undefined) {
  return String(person?.name || '').trim() || personEmail(person);
}

/** The owner's own participant row, by the mailbox addresses. */
export function ownParticipant(
  event: Pick<CalendarEventFacts, 'participants'>,
  selfAddresses: readonly string[],
): CalendarPerson | undefined {
  const self = new Set(selfAddresses.map((address) => address.toLowerCase()));
  return (event.participants || []).find((person) => self.has(personEmail(person)));
}

/** The other people of an event: participants that are not the owner and not a room. */
export function otherPeople(
  event: Pick<CalendarEventFacts, 'participants' | 'organizer'>,
  selfAddresses: readonly string[],
): CalendarPerson[] {
  const self = new Set(selfAddresses.map((address) => address.toLowerCase()));
  return (event.participants || []).filter((person) => {
    const email = personEmail(person);
    return email && !self.has(email) && !/resource\.calendar\.google\.com$/.test(email);
  });
}

function cancelled(event: Pick<CalendarEventFacts, 'status'>) {
  return /^cancel/i.test(String(event.status || ''));
}

function eventDue(startAt: number, now: number): ObligationDue {
  if (startAt - now <= PREPARE_WINDOW_MS) return 'today';
  if (startAt - now <= SOON_MS) return 'soon';
  return 'later';
}

/**
 * The `rsvp` item of one event, or null: an invitation from another person
 * that still waits for the owner's answer, for an event that starts in the
 * next 14 days. It is in-app only: the invitation mail is the first notice.
 */
export function rsvpObligation(
  event: CalendarEventFacts,
  selfAddresses: readonly string[],
  now: number,
): WantedObligation | null {
  if (cancelled(event) || event.startAt <= now || event.startAt > now + RSVP_WINDOW_MS) return null;
  const organizerEmail = personEmail(event.organizer);
  const self = new Set(selfAddresses.map((address) => address.toLowerCase()));
  if (!organizerEmail || self.has(organizerEmail)) return null;
  const own = ownParticipant(event, selfAddresses);
  if (!own || (own.status && own.status !== 'noreply')) return null;
  const asker = clip(personName(event.organizer), 80);
  const title = clip(event.title || '(no title)', 120);
  const url = httpsUrl(event.htmlLink);
  return {
    kind: 'rsvp',
    title: `Answer the invitation: ${title}`,
    asker,
    askerAddress: organizerEmail,
    why: `${asker} invited you. You have not answered yet.`,
    ...(event.description ? { excerpt: clip(event.description, EXCERPT_CHARS) } : {}),
    due: eventDue(event.startAt, now),
    dueAt: event.startAt,
    probability: 1,
    pushLevel: 'none',
    sourceAt: event.startAt,
    sourceLabel: title,
    ...(url ? { url } : {}),
    eventId: calendarEventId(event),
    calendarId: event.providerCalendarId,
    eventStart: event.startAt,
  };
}

/**
 * True when Jev must ask the `prepare` question about an event: it starts in
 * the next 24 hours, it is not cancelled or all-day, other people attend,
 * and the owner did not decline.
 */
export function prepareCandidate(
  event: CalendarEventFacts,
  selfAddresses: readonly string[],
  now: number,
): boolean {
  if (cancelled(event) || event.allDay) return false;
  if (event.startAt <= now || event.startAt > now + PREPARE_WINDOW_MS) return false;
  if (!otherPeople(event, selfAddresses).length) return false;
  return ownParticipant(event, selfAddresses)?.status !== 'no';
}

const PREPARE_CUE =
  /\b(read|review|prepare|bring|fill in|look (?:at|over)|complete|send|have .{2,40} ready)\b/i;

/**
 * The `prepare` item of one event after Jev's answer, or null below
 * OPEN_PROBABILITY. Other people attend, so it pushes at the push bar.
 */
export function prepareObligation(
  event: CalendarEventFacts,
  probability: number,
  selfAddresses: readonly string[],
  settings: Pick<MailObligationSettings, 'pushProbability' | 'fill'>,
  now: number,
): WantedObligation | null {
  if (probability < OPEN_PROBABILITY || !prepareCandidate(event, selfAddresses, now)) return null;
  const self = new Set(selfAddresses.map((address) => address.toLowerCase()));
  const organizer =
    personEmail(event.organizer) && !self.has(personEmail(event.organizer))
      ? event.organizer
      : otherPeople(event, selfAddresses)[0];
  const asker = clip(personName(organizer), 80);
  const title = clip(event.title || '(no title)', 120);
  const url = httpsUrl(event.htmlLink);
  const bar = settings.pushProbability ?? PUSH_PROBABILITY;
  // The sentence of the description that says what must be ready.
  const lines = sentences(event.description ?? '');
  const prepareWords = lines.find((line) => PREPARE_CUE.test(line)) ?? askOf(lines, 'action')?.sentence;
  return {
    kind: 'prepare',
    title: `Prepare for ${title}`,
    asker,
    ...(personEmail(organizer) ? { askerAddress: personEmail(organizer) } : {}),
    why: 'Something must be ready before this event starts.',
    ...(event.description ? { excerpt: clip(event.description, EXCERPT_CHARS) } : {}),
    ...(prepareWords ? { evidence: { reason: prepareWords, reasonAt: event.startAt } } : {}),
    due: 'today',
    dueAt: event.startAt,
    probability,
    pushLevel: !settings.fill && probability >= bar ? 'normal' : 'none',
    sourceAt: event.startAt,
    sourceLabel: title,
    ...(url ? { url } : {}),
    eventId: event.providerEventId,
    calendarId: event.providerCalendarId,
    eventStart: event.startAt,
  };
}

/** A stable revision of the parts of an event that the `prepare` question reads. */
export function prepareRevision(event: CalendarEventFacts): string {
  const source = JSON.stringify([
    event.title,
    event.description || '',
    event.location || '',
    event.startAt,
    (event.participants || []).map(personEmail).sort(),
  ]);
  let hash = 2166136261;
  for (let i = 0; i < source.length; i++) hash = Math.imul(hash ^ source.charCodeAt(i), 16777619);
  return `prepare-1:${(hash >>> 0).toString(16)}:${source.length}`;
}

// ---------------------------------------------------------------------------
// The sweep (phase 1.1 and 4): times when a row changes by itself.
// ---------------------------------------------------------------------------

/** The fields of a row that the sweep reads. */
export interface SweepRow {
  kind: ObligationKind;
  state: string;
  pushLevel: PushLevel;
  sourceAt?: number;
  openedAt: number;
  eventStart?: number;
  snoozedUntil?: number;
}

/**
 * The next time the sweep must look at an open row, or undefined:
 * - a time-sensitive change leaves Now after CHANGE_NOW_WINDOW_MS;
 * - a change closes as `aged_out` after CHANGE_AUTO_CLOSE_MS;
 * - a calendar item closes as `event_passed` when its event starts.
 */
export function sweepAtFor(row: SweepRow): number | undefined {
  if (row.state !== 'open' && row.state !== 'snoozed') return undefined;
  if (row.kind === 'change') {
    const start = row.sourceAt ?? row.openedAt;
    return start + (row.pushLevel === 'time_sensitive' ? CHANGE_NOW_WINDOW_MS : CHANGE_AUTO_CLOSE_MS);
  }
  if ((row.kind === 'rsvp' || row.kind === 'prepare') && row.eventStart !== undefined) return row.eventStart;
  return undefined;
}

export type SweepStep =
  | { action: 'none' }
  | { action: 'defer'; sweepAt: number }
  | { action: 'demote'; sweepAt: number }
  | { action: 'close'; state: 'resolved' | 'expired'; closeReason: 'aged_out' | 'event_passed' };

/**
 * What the sweep does with one due row. A calendar item closes when its
 * event starts, also when it is snoozed. A change that the user put off to a
 * later time waits for that time.
 */
export function sweepStep(row: SweepRow, at: number): SweepStep {
  if (row.state !== 'open' && row.state !== 'snoozed') return { action: 'none' };
  if (row.kind === 'rsvp' || row.kind === 'prepare')
    return row.eventStart !== undefined && at >= row.eventStart
      ? { action: 'close', state: 'expired', closeReason: 'event_passed' }
      : row.eventStart !== undefined
        ? { action: 'defer', sweepAt: row.eventStart }
        : { action: 'none' };
  if (row.kind !== 'change') return { action: 'none' };
  if (row.state === 'snoozed' && (row.snoozedUntil ?? 0) > at)
    return { action: 'defer', sweepAt: row.snoozedUntil! };
  const start = row.sourceAt ?? row.openedAt;
  if (at >= start + CHANGE_AUTO_CLOSE_MS)
    return { action: 'close', state: 'resolved', closeReason: 'aged_out' };
  if (row.pushLevel === 'time_sensitive' && at >= start + CHANGE_NOW_WINDOW_MS)
    return { action: 'demote', sweepAt: start + CHANGE_AUTO_CLOSE_MS };
  return { action: 'defer', sweepAt: sweepAtFor(row)! };
}
