import { withContactNames } from '@/lib/contacts/names';
import { api, convexQuery } from '@/lib/hosted/convex';
import { extractOneTimeCode } from '@/lib/mail/otp-detect';
import { labelsHaveRole } from '@/lib/mail/search/folders';
import { MobileInputError } from '@/lib/mobile/v1/http';
import {
  mailSourceKey,
  type NeedsYouSnapshot,
  needsYouFlagFor,
  type ObligationView,
} from '@/lib/obligations/contract';
import { startOfLocalDay } from '@/lib/obligations/rules';
import { decodeMailText, dedupeSnippet, shortFrom } from '@/lib/shared/format';
import { stripLoneSurrogates, truncateText } from '@/lib/shared/text';
import type { WidgetContext } from './session';

// The rows of the Inbox widget (docs/inbox-widget.md). The question is "what
// in my inbox needs me?", so the rows come in two groups: the conversations
// that wait for the user's reply, due ones first, and then new unread mail.
// Read mail with nothing to do is left out, and so is each one-time code.

export type WidgetScope =
  | { kind: 'needs_reply' }
  | { kind: 'main' }
  | { kind: 'account'; id: string }
  | { kind: 'area'; id: string };

export interface WidgetInboxRow {
  id: string;
  accountId: string;
  threadId: string;
  messageId?: string;
  group: 'reply' | 'new';
  sender: string;
  /** What it is, in one line: what the person asked, or the subject. */
  title: string;
  /** Why it matters now: the evidence, or the start of the message. */
  detail?: string;
  date: number;
  unread: boolean;
  due?: 'today' | 'soon' | 'later';
  /** When `due` was decided. "Today" is the day of this time, in the time zone of the phone. */
  dueSetAt?: number;
  dueAt?: number;
  /** What the button does: close the open item, or archive the conversation. */
  action: 'done' | 'archive';
  obligationId?: string;
}

export interface WidgetInbox {
  version: 1;
  scope: string;
  /** False when the chosen account or Area is gone. */
  available: boolean;
  generatedAt: number;
  /** Conversations that wait for a reply. Main counts its unread mail. */
  count: number;
  /** True when there is more than `count` says. */
  more: boolean;
  rows: WidgetInboxRow[];
  accounts: Array<{ id: string; name: string }>;
  areas: Array<{ id: string; name: string }>;
}

const READ_LIMIT = 30;
const DEFAULT_ROWS = 8;
const MAX_ROWS = 12;
/** After the replies, "New in Main" shows only mail of the last two days. */
export const NEW_MAIL_MS = 48 * 60 * 60_000;
const HOUR = 60 * 60_000;

export function parseWidgetScope(raw: string | null): WidgetScope {
  const value = (raw || 'needs_reply').trim();
  if (value === 'needs_reply' || value === 'main') return { kind: value };
  const match = /^(account|area):(.{1,240})$/.exec(value);
  if (!match) throw new MobileInputError('scope must be needs_reply, main, account:<id>, or area:<id>.');
  return { kind: match[1] as 'account' | 'area', id: match[2] };
}

export function widgetScopeKey(scope: WidgetScope): string {
  return 'id' in scope ? `${scope.kind}:${scope.id}` : scope.kind;
}

export function widgetRowLimit(raw: string | null): number {
  const value = Math.floor(Number(raw || DEFAULT_ROWS));
  return Number.isFinite(value) ? Math.min(Math.max(value, 1), MAX_ROWS) : DEFAULT_ROWS;
}

/** One mail thread, as the category lists and the Area list both give it. */
interface ThreadRow {
  accountId: string;
  threadId: string;
  /** The newest mail, which the row shows. */
  messageId?: string;
  subject: string;
  fromAddress: string;
  senderName?: string;
  snippet: string;
  date: number;
  unread: boolean;
  labels: string[];
  needsReply: boolean;
  due?: 'today' | 'soon';
  dueSetAt?: number;
  categories: string[];
}

/**
 * The due answer of the mail reader, while it can still be true. "Today" is a
 * fact about the day of the answer, and "soon" is the three days after it. The
 * server does not know the time zone, so the phone checks the day (`dueSetAt`).
 */
function currentDue(jev: any, at: number): ThreadRow['due'] {
  const age = at - (Number(jev?.evaluatedAt) || 0);
  if (jev?.due === 'today' && age < 18 * HOUR) return 'today';
  if ((jev?.due === 'soon' || jev?.due === 'today') && age < 72 * HOUR) return 'soon';
  return undefined;
}

function threadRow(item: any, at: number): ThreadRow {
  const smart = item?.smartCategory;
  const due = currentDue(item?.jev, at);
  return {
    accountId: String(item?.account ?? item?.accountId ?? ''),
    threadId: String(item?._id ?? item?.providerThreadId ?? ''),
    ...(item?.latestMessageId ? { messageId: String(item.latestMessageId) } : {}),
    subject: String(item?.subject || ''),
    fromAddress: String(item?.fromAddress || ''),
    snippet: String(item?.snippet || ''),
    date: Number(item?.lastDate) || 0,
    unread: Boolean(item?.unread),
    labels: Array.isArray(item?.labels) ? item.labels.map(String) : [],
    needsReply:
      item?.needsReply === true ||
      (Array.isArray(item?.jev?.obligations) &&
        item.jev.obligations.some((entry: any) => entry?.kind === 'reply')),
    ...(due ? { due, dueSetAt: Number(item.jev.evaluatedAt) } : {}),
    categories: [smart?.primary, ...(Array.isArray(smart?.secondary) ? smart.secondary : [])].filter(
      (entry): entry is string => typeof entry === 'string',
    ),
  };
}

const CODE_WORDS =
  /\b(?:one[-\s]?time|verification|security|confirmation|authentication|access|log[-\s]?in|sign[-\s]?in|2fa|mfa|two[-\s]?factor|otp|pass\s?code|pin)\b/gi;
const CODE_NOUN = /\bcodes?\b/gi;
const DIGITS = /(?<![\d$€£#.,/-])(?:\d{4,8}|\d{3}[-\s]\d{3}|\d(?:[-\s]\d){3,7})(?![\d/]|[.,]\d)/;
// "#4821" is most times an order or a ticket, so it needs the words of a code:
// "verification code", "your code", or "code: #482913".
const HASH_DIGITS = /#\s?(?:\d{4,8}|\d{3}[-\s]\d{3})\b/;
const CODE_PHRASE =
  /\b(?:(?:one[-\s]?time|verification|security|confirmation|authentication|access|log[-\s]?in|sign[-\s]?in|2fa|mfa|two[-\s]?factor)\s+codes?|your\s+(?:\w+\s+)?codes?(?!\s+(?:review|change))|otp|pass\s?codes?|one[-\s]?time\s+(?:pin|password))\b/gi;
const CODE_IS_HASH = /\bcodes?\s*(?:is|are|:|-|–)?\s*#\s?\d{3,8}|#\s?\d{4,8}\s+is\s+your\b/i;
// "Enter 482910 to confirm your identity" has no word for a code.
const CODE_ASK =
  /\b(?:confirm|verify|validate)\s+(?:that\s+)?(?:your\s+(?:identity|account|e-?mail|address|device|phone|number)|you\b|it['’]?s\s+you|this\s+is\s+you)/gi;
const TYPED_CODE = /\b(?:enter|type|use)\s+(?:\d{4,8}|\d{3}[-\s]\d{3})\b/i;
const ONLY_DIGITS = /^\W*(?:\d{4,8}|\d{3}[-\s]\d{3})\W*$/m;
// "G7K2Q9", "KTX-RWM", or "G-482913". Capitals only, so ordinary words do not match.
const LETTER_CODE =
  /\b(?:[A-Z]{1,3}-\d{4,8}|(?=[A-Z]*\d)(?=\d*[A-Z])[A-Z0-9]{5,8}|(?=[A-Z0-9-]{7,9}\b)[A-Z0-9]{3,4}-[A-Z0-9]{3,4})\b/;

// "Your code is KXRTWM", "KXRTWM is your code", and "your code: a7k2q9". A word
// in capitals is a code only in these places, so "Dress code: FORMAL" also hides.
const CODE_IS_WORD =
  /\b(?:[Cc]odes?|CODES?|OTP|PIN|[Pp]ass\s?code)\s*(?:is|are|:|-|–)?\s*["“]?(?:[A-Z]{5,8}|(?=[A-Za-z]*\d)(?=\d*[A-Za-z])[A-Za-z0-9]{4,10})\b|\b[A-Z]{5,8}\s+is\s+your\b/;
const TYPED_WORD = /\b(?:[Ee]nter|[Tt]ype|[Uu]se)\s+["“]?[A-Z]{5,8}\b/;

// "Booking confirmation for 14 March 2026" has a year, and not a code.
const YEAR =
  /\b(?:(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?,?\s+(?:\d{1,2}(?:st|nd|rd|th)?,?\s+)?|(?:in|for|since|of|by|the)\s+)(?:19|20)\d{2}\b/gi;

/** True when `shape` is within some words of a match of `words`. */
function isNear(text: string, words: RegExp, shape: RegExp): boolean {
  return [...text.matchAll(words)].some((word) =>
    shape.test(text.slice(Math.max(0, word.index - 40), word.index + word[0].length + 40)),
  );
}

/**
 * True when the visible text of a mail can hold a one-time code. It is wider
 * than the AutoFill rule on purpose: a wrong yes hides one row, and a wrong no
 * puts a sign-in code on a Home Screen. The widget has the same rule for its
 * saved rows (OneTimeCodeText in WidgetInboxModel.swift).
 */
export function mayShowOneTimeCode(text: { title: string; detail?: string; from?: string }): boolean {
  const visible = `${text.from || ''}\n${text.title}\n${text.detail || ''}`.replace(YEAR, ' ');
  if (DIGITS.test(visible) && (visible.match(CODE_WORDS) || visible.match(CODE_PHRASE))) return true;
  if (TYPED_CODE.test(visible) || ONLY_DIGITS.test(visible)) return true;
  if (CODE_IS_HASH.test(visible) || CODE_IS_WORD.test(visible)) return true;
  if (isNear(visible, CODE_PHRASE, HASH_DIGITS)) return true;
  if (isNear(visible, CODE_WORDS, TYPED_WORD) || isNear(visible, CODE_ASK, TYPED_WORD)) return true;
  if (isNear(visible, CODE_NOUN, DIGITS) || isNear(visible, CODE_ASK, DIGITS)) return true;
  if (isNear(visible, CODE_NOUN, LETTER_CODE) || isNear(visible, CODE_WORDS, LETTER_CODE)) return true;
  return Boolean(
    extractOneTimeCode({
      subject: text.title,
      from: text.from || '',
      receivedAt: 0,
      snippet: text.detail || '',
    }),
  );
}

function line(value: string | undefined, max: number): string {
  return truncateText(
    stripLoneSurrogates(value || '')
      .replace(/\s+/g, ' ')
      .trim(),
    max,
  );
}

function inInbox(row: ThreadRow): boolean {
  if (labelsHaveRole(row.labels, 'SPAM') || labelsHaveRole(row.labels, 'TRASH')) return false;
  return row.labels.length === 0 || labelsHaveRole(row.labels, 'INBOX');
}

function rowFromThread(row: ThreadRow, group: 'reply' | 'new'): WidgetInboxRow {
  const title = line(decodeMailText(row.subject), 140) || 'No subject';
  const detail = line(dedupeSnippet(row.subject, row.snippet), 180);
  return {
    id: `${row.accountId}:${row.threadId}`,
    accountId: row.accountId,
    threadId: row.threadId,
    // Reply on the widget answers this mail, and not one that comes later.
    ...(row.messageId ? { messageId: row.messageId } : {}),
    group,
    sender: line(row.senderName || shortFrom(row.fromAddress), 80) || 'Unknown sender',
    title,
    ...(detail ? { detail } : {}),
    date: row.date,
    unread: row.unread,
    ...(group === 'reply' && row.due ? { due: row.due, dueSetAt: row.dueSetAt } : {}),
    action: 'archive',
  };
}

function rowFromObligation(item: ObligationView, thread?: ThreadRow): WidgetInboxRow {
  const detail = line(item.why || item.excerpt, 180);
  return {
    id: `${item.accountId}:${item.threadId}`,
    accountId: item.accountId as string,
    threadId: item.threadId as string,
    ...(item.messageId ? { messageId: item.messageId } : {}),
    group: 'reply',
    sender: line(item.asker, 80) || 'Unknown sender',
    title: line(item.title, 140) || 'No subject',
    ...(detail ? { detail } : {}),
    date: thread?.date || item.createdAt,
    unread: thread?.unread ?? false,
    // The item is read again when a new message comes, and not each day.
    ...(item.due !== 'none' ? { due: item.due, dueSetAt: Math.max(item.createdAt, thread?.date ?? 0) } : {}),
    ...(item.dueAt ? { dueAt: item.dueAt } : {}),
    action: 'done',
    obligationId: item.id,
  };
}

/** When a row is due, for the order. A day without a time counts as the end of it. */
function dueOrder(row: WidgetInboxRow, at: number, endOfToday: number): number {
  if (row.dueAt) return row.dueAt;
  if (row.due === 'today') return endOfToday;
  if (row.due === 'soon') return at + 96 * HOUR;
  return Number.POSITIVE_INFINITY;
}

/** Due rows first, the earliest due date at the top. Then the newest mail. Today ends in `timezone`. */
export function orderReplies(rows: WidgetInboxRow[], at: number, timezone: string): WidgetInboxRow[] {
  // 26 hours after a midnight is in the next day, also on a day of 25 hours.
  const endOfToday = startOfLocalDay(startOfLocalDay(at, timezone) + 26 * HOUR, timezone) - 1;
  return [...rows].sort((left, right) => {
    const leftDue = dueOrder(left, at, endOfToday);
    const rightDue = dueOrder(right, at, endOfToday);
    if (leftDue !== rightDue) return leftDue < rightDue ? -1 : 1;
    return right.date - left.date;
  });
}

interface CategoryPage {
  items: any[];
  nextBefore?: number | null;
  nextCursor?: string | null;
}

export interface WidgetInboxDependencies {
  flag(userId: string): boolean;
  needsYou(userId: string): Promise<NeedsYouSnapshot>;
  category(input: {
    userId: string;
    accountId?: string;
    category: string;
    limit: number;
  }): Promise<CategoryPage>;
  recent(input: { userId: string; accountId: string; limit: number }): Promise<CategoryPage>;
  /** The newest conversations of an Area. `isDone` is false when it has more of them. */
  area(input: { userId: string; areaId: string; limit: number }): Promise<{ page: any[]; isDone: boolean }>;
  /** One conversation, or null when the server has no copy of it. */
  thread(input: { userId: string; accountId: string; providerThreadId: string }): Promise<any>;
  senderNames(userId: string, rows: ThreadRow[]): Promise<ThreadRow[]>;
  now(): number;
}

export const widgetInboxDefaults: WidgetInboxDependencies = {
  flag: (userId) => needsYouFlagFor(userId),
  needsYou: (userId) => convexQuery<NeedsYouSnapshot>(api.obligationViews.snapshotFor, { userId }),
  category: (input) => convexQuery<CategoryPage>(api.mailCorpus.listSmartCategoryThreads, input),
  recent: (input) => convexQuery<CategoryPage>(api.mailCorpus.pageRecentCorpusThreads, input),
  area: ({ userId, areaId, limit }) =>
    convexQuery<{ page: any[]; isDone: boolean }>(api.albatross.areaInbox, {
      userId,
      areaId,
      paginationOpts: { numItems: limit, cursor: null },
    }),
  thread: (input) => convexQuery<any>(api.mailCorpus.getCorpusThread, input),
  senderNames: (userId, rows) => withContactNames(userId, rows, (row) => row.fromAddress, 'senderName'),
  now: () => Date.now(),
};

/** What a person calls the account: its name, or the part after the @. */
export function widgetAccountNames(accounts: WidgetContext['accounts']): Array<{ id: string; name: string }> {
  const short = accounts.map((account) => {
    const name = account.name?.trim();
    return name && !name.includes('@') ? name : account.email.split('@')[1] || account.email;
  });
  return accounts.map((account, index) => ({
    id: account.id,
    // Two accounts with one short name show the address, so they stay different.
    name: line(short.filter((name) => name === short[index]).length > 1 ? account.email : short[index], 80),
  }));
}

async function scopedThreads(
  scope: WidgetScope,
  userId: string,
  ledger: boolean,
  at: number,
  deps: WidgetInboxDependencies,
): Promise<{ replies: ThreadRow[]; mail: ThreadRow[]; more: boolean }> {
  const limit = READ_LIMIT;
  if (scope.kind === 'area') {
    const { page, isDone } = await deps.area({ userId, areaId: scope.id, limit });
    const rows = page.map((row) => threadRow(row, at));
    // A reply can also wait in the older conversations, which this read does not have.
    return { replies: rows.filter((row) => row.needsReply), mail: rows, more: !isDone };
  }
  const accountId = scope.kind === 'account' ? scope.id : undefined;
  const empty: CategoryPage = { items: [] };
  const [replies, mail] = await Promise.all([
    // The ledger already knows the replies. Main has one group only.
    ledger || scope.kind === 'main'
      ? empty
      : deps.category({ userId, accountId, category: 'needs_reply', limit }),
    accountId
      ? deps.recent({ userId, accountId, limit })
      : deps.category({ userId, category: 'main', limit }),
  ]);
  const page = scope.kind === 'main' ? mail : replies;
  return {
    replies: replies.items.map((row) => threadRow(row, at)),
    mail: mail.items.map((row) => threadRow(row, at)),
    more: Boolean(page.nextCursor || page.nextBefore),
  };
}

/**
 * The replies of one account whose conversation is in the Inbox. An archived
 * conversation keeps its open item in Needs you, and "Needs reply" shows each
 * open item. One account shows its Inbox, as one Area does. A conversation
 * that is not in the recent mail is read by itself, for the first rows only.
 */
async function repliesInInbox(
  rows: WidgetInboxRow[],
  recent: ThreadRow[],
  userId: string,
  at: number,
  deps: WidgetInboxDependencies,
): Promise<WidgetInboxRow[]> {
  const known = new Map(recent.map((row) => [mailSourceKey(row.accountId, row.threadId), row]));
  const kept = await Promise.all(
    rows.map(async ({ accountId, threadId }, index) => {
      const thread = known.get(mailSourceKey(accountId, threadId));
      if (thread) return inInbox(thread);
      if (index >= READ_LIMIT) return true;
      const found = await deps.thread({ userId, accountId, providerThreadId: threadId });
      return !found || inInbox(threadRow(found, at));
    }),
  );
  return rows.filter((_, index) => kept[index]);
}

export async function loadWidgetInbox(
  context: WidgetContext,
  scope: WidgetScope,
  limit: number,
  deps: WidgetInboxDependencies = widgetInboxDefaults,
): Promise<WidgetInbox> {
  const at = deps.now();
  const { userId } = context;
  const base = {
    version: 1 as const,
    scope: widgetScopeKey(scope),
    generatedAt: at,
    accounts: widgetAccountNames(context.accounts),
    areas: context.areas,
  };
  const known =
    scope.kind === 'account'
      ? context.accounts.some((account) => account.id === scope.id)
      : scope.kind === 'area'
        ? context.areas.some((area) => area.id === scope.id)
        : true;
  if (!known) return { ...base, available: false, count: 0, more: false, rows: [] };

  const snapshot = deps.flag(userId) ? await deps.needsYou(userId) : null;
  const ledger = snapshot?.enabled === true;
  const read = await scopedThreads(scope, userId, ledger, at, deps);
  // Mail and items can stay for a moment after their account was disconnected.
  const connected = new Set(context.accounts.map((account) => account.id));
  const visible = (row: ThreadRow) =>
    connected.has(row.accountId) &&
    Boolean(row.threadId) &&
    inInbox(row) &&
    !row.categories.includes('codes') &&
    !mayShowOneTimeCode({
      // The check reads the words that the widget shows: "482&nbsp;910" is a code too.
      title: decodeMailText(row.subject),
      detail: decodeMailText(row.snippet),
      from: row.fromAddress,
    });
  const mail = read.mail.filter(visible);
  const byKey = new Map(mail.map((row) => [mailSourceKey(row.accountId, row.threadId), row]));

  // A sign-in mail can also become an item in Needs you.
  const codes = new Set(
    read.mail
      .filter((row) => row.categories.includes('codes'))
      .map((row) => mailSourceKey(row.accountId, row.threadId)),
  );

  const ledgerItems = (snapshot?.items ?? []).filter(
    (item) =>
      item.source === 'mail' &&
      item.kind === 'reply' &&
      connected.has(item.accountId || '') &&
      Boolean(item.threadId) &&
      !codes.has(mailSourceKey(item.accountId as string, item.threadId as string)),
  );
  const inScope = (item: ObligationView) =>
    scope.kind === 'account'
      ? item.accountId === scope.id
      : scope.kind === 'area'
        ? byKey.has(mailSourceKey(item.accountId as string, item.threadId as string))
        : true;
  const replies =
    scope.kind === 'main'
      ? []
      : ledger
        ? ledgerItems
            .filter((item) => item.state === 'open' && inScope(item))
            .map((item) =>
              rowFromObligation(
                item,
                byKey.get(mailSourceKey(item.accountId as string, item.threadId as string)),
              ),
            )
            .filter((row) => !mayShowOneTimeCode({ ...row, from: row.sender }))
        : (await deps.senderNames(userId, read.replies.filter(visible))).map((row) =>
            rowFromThread(row, 'reply'),
          );
  // Without the ledger no reply has a due time, so the zone changes nothing.
  const sorted = dedupe(orderReplies(replies, at, snapshot?.timezone ?? 'UTC'));
  const ordered =
    ledger && scope.kind === 'account' ? await repliesInInbox(sorted, read.mail, userId, at, deps) : sorted;

  // A conversation that the user closed or put off today does not come back as new mail.
  const handled = new Set(
    ledgerItems.filter((item) => item.state !== 'open').map((item) => `${item.accountId}:${item.threadId}`),
  );
  const shown = new Set(ordered.map((row) => row.id));
  const unread = mail.filter((row) => {
    const id = `${row.accountId}:${row.threadId}`;
    if (!row.unread || shown.has(id)) return false;
    if (scope.kind === 'main') return true;
    return (
      !handled.has(id) &&
      !row.categories.includes('noise') &&
      (scope.kind === 'area' || row.date >= at - NEW_MAIL_MS)
    );
  });
  unread.sort((left, right) => right.date - left.date);
  const room = Math.max(0, limit - ordered.length);
  const fresh = room
    ? (await deps.senderNames(userId, unread.slice(0, room))).map((row) => rowFromThread(row, 'new'))
    : [];

  return {
    ...base,
    available: true,
    count: scope.kind === 'main' ? unread.length : ordered.length,
    more: read.more,
    rows: [...ordered.slice(0, limit), ...fresh],
  };
}

function dedupe(rows: WidgetInboxRow[]): WidgetInboxRow[] {
  const seen = new Set<string>();
  return rows.filter((row) => !seen.has(row.id) && seen.add(row.id));
}
