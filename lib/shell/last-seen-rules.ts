// What a copy on the browser's disk may hold. Each function returns the copy
// that lib/shell/last-seen.ts saves. A one-time code, a password, and a meeting
// passcode never go to the disk; the live answer brings them back in a moment.

import type { NeedsYouSnapshot, ObligationView, Recommendation } from '../obligations/contract';
import { decodeMailText } from '../shared/format';

const SECRET_WORDS =
  /\b(codes?|otp|one[-\s]?time|passcodes?|passwords?|pass\s?phrase|pin|verif(?:y|ication)|2fa|mfa|two[-\s]?factor|magic link|sign[-\s]?in|log[-\s]?in|recovery|reset)\b/i;

// A code without a word that names it: "Enter 482910 to confirm". Four to eight
// digits, "482 910", or "G-482910", but no year, price, or issue number.
const CODE_DIGITS =
  /(?<![\w.,#$€£/-])(?!(?:19|20)\d\d(?!\d))(?:\d{4,8}|\d{3}[ -]\d{3})(?![\w/-]|[.,]\d)|\b[A-Z]{1,2}-\d{4,8}\b/;
// "X7K9QP" and "x7k9qp": letters and digits in one word. "10am" is too short for the second one.
const CODE_LETTERS =
  /\b(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z\d]{4,12}\b|\b(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z\d]{5,}\b/;
// "WDJB-MJHT" and "x7k9-qp3d": the groups of a device code.
const CODE_GROUPS = /\b[A-Z\d]{4}(?:-[A-Z\d]{4})+\b|\b(?=[a-z-]*\d)[a-z\d]{4}(?:-[a-z\d]{4})+\b/i;
// "Enter WXKQPL to confirm": the sentence names the code, not its form.
const CODE_SENTENCE =
  /\b(?:enter|type|use|paste)\b.{1,60}\bto\b.{0,24}\b(?:confirm|continue|finish|complete|activate|unlock|access|approve|link|prove)\b|\b(?:confirm|prove)\b.{0,24}\b(?:identity|it['’]?s you|email|account|device)\b/i;
// A link with a query or a fragment can carry a meeting password or a sign-in token.
const LINK_WITH_KEY = /\bhttps?:\/\/\S*[?#]\S|[?&](?:pwd|pass\w*|token|key|secret|sig\w*|auth\w*)=/i;
const SECRET_RULES = [SECRET_WORDS, CODE_DIGITS, CODE_LETTERS, CODE_GROUPS, CODE_SENTENCE, LINK_WITH_KEY];

/**
 * The words as the screen shows them: "482&nbsp;910" reads "482 910" there. Each
 * kind of space is one space, and a character that takes no room is left out.
 */
const shownText = (text: string) =>
  decodeMailText(text)
    .replace(/[\u00ad\u200b-\u200f\u2060\ufeff]/g, '')
    .replace(/\s+/g, ' ');

/** True when the text can carry a secret. It is wide on purpose: a false hit costs only one late row. */
export function mayHoldSecret(...texts: Array<string | null | undefined>) {
  return texts.some((text) => {
    if (!text) return false;
    const shown = shownText(text);
    return SECRET_RULES.some((rule) => rule.test(text) || rule.test(shown));
  });
}

/** Only the named fields. A field that the server adds later does not reach the disk by accident. */
function pick<T extends object>(row: T, fields: readonly string[]): T {
  return Object.fromEntries(Object.entries(row).filter(([name]) => fields.includes(name))) as T;
}

const NEEDS_YOU_LIMIT = 60;
const NEEDS_YOU_FIELDS = [
  'id',
  'kind',
  'state',
  'source',
  'sourceKey',
  'sourceLabel',
  'accountId',
  'threadId',
  'messageId',
  'title',
  'asker',
  'askerAddress',
  'why',
  'due',
  'dueAt',
  'workId',
  'workTitle',
  'eventId',
  'eventStart',
  'pushLevel',
  'probability',
  'snoozedUntil',
  'draftReady',
  'createdAt',
  'updatedAt',
  'closedAt',
  'closeReason',
] as const satisfies ReadonlyArray<keyof ObligationView>;

/** The facts of a recommendation stay out: they are the exact words of the source, the same as an excerpt. */
const RECOMMENDATION_FIELDS = [
  'what',
  'why',
  'confidence',
  'place',
  'rank',
  'step',
  'related',
] as const satisfies ReadonlyArray<keyof Recommendation>;

const recommendedWords = ({ recommendation }: ObligationView) => [
  recommendation?.what,
  recommendation?.why,
  recommendation?.fact?.text,
  recommendation?.due?.fact.text,
];

/**
 * The Needs you list without codes, without the excerpts of the source messages,
 * and without links: a link can hold a meeting password or a sign-in token.
 */
export function needsYouForDisk(snapshot: NeedsYouSnapshot): NeedsYouSnapshot | null {
  const items = snapshot.items
    .filter(
      (item) =>
        item.kind !== 'code' &&
        !item.code &&
        !mayHoldSecret(
          item.title,
          item.why,
          item.excerpt,
          item.asker,
          item.askerAddress,
          item.sourceLabel,
          item.workTitle,
          ...recommendedWords(item),
        ),
    )
    .slice(0, NEEDS_YOU_LIMIT)
    .map(({ recommendation, ...item }) => {
      const kept = pick(item, NEEDS_YOU_FIELDS);
      if (!recommendation) return kept;
      const { url: _url, ...step } = recommendation.step;
      return { ...kept, recommendation: { ...pick(recommendation, RECOMMENDATION_FIELDS), step } };
    });
  // An old empty list would say that nothing waits, which can be false now.
  return snapshot.enabled && !items.length ? null : { ...snapshot, items };
}

interface SeenAccounts {
  accounts: Array<{ sync?: unknown; authed: boolean }>;
}

/** The mailboxes without their sync state: a stored "syncing" is false after a day. */
export function accountsForDisk<T extends SeenAccounts>(result: T): T | null {
  // Zero mailboxes is not worth a copy, and it would hide a new connection.
  if (!result.accounts.some((account) => account.authed)) return null;
  return { ...result, accounts: result.accounts.map(({ sync: _sync, ...account }) => account) } as T;
}

interface SeenMailRow {
  subject?: string;
  snippet?: string;
  from?: string;
  fromAddress?: string;
  senderName?: string;
  smartCategory?: { reason?: string; signals?: string[] };
}

const MAIL_ROW_LIMIT = 40;
const MAIL_ROW_FIELDS = [
  '_id',
  'account',
  'accountAlias',
  'subject',
  'from',
  'fromAddress',
  'senderName',
  'date',
  'lastDate',
  'labels',
  'unread',
  'starred',
  'messageCount',
];

/**
 * The first screens of a mail list. A row whose subject can carry a code stays
 * out. A preview that can carry one stays out alone, so the rows keep their places.
 */
export function mailRowsForDisk<T extends SeenMailRow>(rows: T[]): T[] | null {
  const kept = rows
    .slice(0, MAIL_ROW_LIMIT)
    .filter((row) => !mayHoldSecret(row.subject, row.from, row.fromAddress, row.senderName))
    .map((row) => ({
      ...pick(row, MAIL_ROW_FIELDS),
      snippet: mayHoldSecret(row.snippet) ? '' : row.snippet,
      // The label stays. The reason for it can repeat words of the message.
      ...(row.smartCategory && { smartCategory: { ...row.smartCategory, reason: '', signals: [] } }),
    }));
  return kept.length ? kept : null;
}

interface SeenEvent {
  startAt: number;
  endAt: number;
  title?: string;
}

const DAY_MS = 86_400_000;
const EVENT_LIMIT = 300;
const EVENT_FIELDS = [
  'id',
  'accountId',
  'providerCalendarId',
  'providerEventId',
  'masterEventId',
  'title',
  'startAt',
  'endAt',
  'allDay',
  'status',
  'busy',
];

/**
 * The events near today: two weeks back and six weeks ahead. Notes, call links,
 * and guests stay out, because they hold meeting passcodes. The copy is read
 * only: an edit that starts from it would send a guest list without the guests.
 */
export function eventsForDisk<T extends SeenEvent>(rows: T[], now = Date.now()): T[] | null {
  const kept = rows
    .filter((row) => row.endAt >= now - 14 * DAY_MS && row.startAt <= now + 42 * DAY_MS)
    .filter((row) => !mayHoldSecret(row.title))
    .slice(0, EVENT_LIMIT)
    .map((row) => ({ ...pick(row, EVENT_FIELDS), readOnly: true }));
  return kept.length ? kept : null;
}

/** A list of names, as it is. An empty list stays out: it would read as "you have none". */
export const someForDisk = <T extends readonly unknown[]>(rows: T): T | null => (rows.length ? rows : null);
