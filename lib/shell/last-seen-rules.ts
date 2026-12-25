// What a copy on the browser's disk may hold. Each function returns the copy
// that lib/shell/last-seen.ts saves. A one-time code, a password, and a meeting
// passcode never go to the disk; the live answer brings them back in a moment.

import type { NeedsYouSnapshot, ObligationView } from '../obligations/contract';

const SECRET_WORDS =
  /\b(codes?|otp|one[-\s]?time|passcodes?|passwords?|pass\s?phrase|pin|verif(?:y|ication)|2fa|mfa|two[-\s]?factor|magic link|sign[-\s]?in|log[-\s]?in|recovery|reset)\b/i;

/** True when the text can carry a secret. It is wide on purpose: a false hit costs only one late row. */
export function mayHoldSecret(...texts: Array<string | null | undefined>) {
  return texts.some((text) => Boolean(text) && SECRET_WORDS.test(text as string));
}

const NEEDS_YOU_LIMIT = 60;

const recommendedWords = ({ recommendation }: ObligationView) => [
  recommendation?.what,
  recommendation?.why,
  recommendation?.fact?.text,
  recommendation?.due?.fact.text,
];

/** The Needs you list without codes and without the excerpts of the source messages. */
export function needsYouForDisk(snapshot: NeedsYouSnapshot): NeedsYouSnapshot | null {
  const items = snapshot.items
    .filter(
      (item) =>
        item.kind !== 'code' &&
        !item.code &&
        !mayHoldSecret(item.title, item.why, item.excerpt, item.asker, ...recommendedWords(item)),
    )
    .slice(0, NEEDS_YOU_LIMIT)
    .map(({ excerpt: _excerpt, recommendation, ...item }): ObligationView => {
      if (!recommendation) return item;
      // The facts are the exact words of the source, the same as an excerpt.
      const { fact: _fact, due: _due, ...kept } = recommendation;
      return { ...item, recommendation: kept };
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
}

const MAIL_ROW_LIMIT = 40;

/** The first screens of a mail list. A row that can carry a code stays out. */
export function mailRowsForDisk<T extends SeenMailRow>(rows: T[]): T[] | null {
  const kept = rows
    .slice(0, MAIL_ROW_LIMIT)
    .filter((row) => !mayHoldSecret(row.subject, row.snippet, row.from));
  return kept.length ? kept : null;
}

interface SeenEvent {
  startAt: number;
  endAt: number;
  title?: string;
}

const DAY_MS = 86_400_000;
const EVENT_LIMIT = 300;

/**
 * The events near today: two weeks back and six weeks ahead. Descriptions, call
 * links, and guests stay out, because they hold meeting passcodes.
 */
export function eventsForDisk<T extends SeenEvent>(rows: T[], now = Date.now()): T[] | null {
  const kept = rows
    .filter((row) => row.endAt >= now - 14 * DAY_MS && row.startAt <= now + 42 * DAY_MS)
    .filter((row) => !mayHoldSecret(row.title))
    .slice(0, EVENT_LIMIT)
    .map((row) => {
      const copy = { ...row } as Record<string, unknown>;
      for (const field of [
        'description',
        'conferencing',
        'joinUrl',
        'location',
        'participants',
        'organizer',
        'htmlLink',
      ])
        delete copy[field];
      return copy as T;
    });
  return kept.length ? kept : null;
}

/** A list of names, as it is. An empty list stays out: it would read as "you have none". */
export const someForDisk = <T extends readonly unknown[]>(rows: T): T | null => (rows.length ? rows : null);
