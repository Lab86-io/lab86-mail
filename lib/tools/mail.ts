import { z } from 'zod';
import { withContactNames } from '../contacts/names';
import { api, convexQuery } from '../hosted/convex';
import { isConvexConfigured } from '../hosted/env';
import { ATTENTION_VIEWS, isAttentionView } from '../jev/contract';
import { ingestThreadIntoCorpus, maybeKickCorpusBackfill } from '../mail/corpus-sync';
import { DEFAULT_MAIL_QUERY, SMART_CATEGORY_CANDIDATE_QUERIES } from '../mail/search/constants';
import {
  classifyThreadWithContext,
  includeInSmartCategory,
  SMART_CATEGORY_IDS,
} from '../mail/smart-categories';
import { normalizeNylasAccount } from '../nylas/normalize';
import {
  getNylasAccount,
  getNylasMessage,
  getNylasThread,
  listNylasLabels,
  type NylasAccountRow,
  searchNylasThreads,
} from '../nylas/provider';
import { emailFromHeader } from '../shared/format';
import { truncateText } from '../shared/text';
import type { Thread } from '../shared/types';
import { upsertMessage as upsertMessageRecord } from '../store/messages';
import { getSmartLabel, listSmartLabels } from '../store/smart-labels';
import { listSmartRules } from '../store/smart-rules';
import { getThread as getThreadRecord, listThreadsForAccount, upsertThread } from '../store/threads';
import { defineTool } from './registry';

const LOCAL_CURSOR_PREFIX = 'local:';

// Both fields are additive/non-destructive: derived at read time from the
// existing header string, never persisted, and null-safe when the header is
// missing or unparseable. Native clients use them to look up cached provider
// photos without re-parsing the "Name <a@b.com>" header themselves.
function withThreadSenderEmail<T extends { fromAddress?: string | null; from?: string | null }>(
  thread: T,
): T & { senderEmail: string | null } {
  // `||`, not `??`: some writers persist `fromAddress: ''`, which must still
  // fall back to the `from` header.
  return { ...thread, senderEmail: emailFromHeader(thread.fromAddress || thread.from || null) };
}

// `senderName`: the saved contact name for a sender whose header gives none.
function withSenderNames<T extends { fromAddress?: string | null; from?: string | null }>(
  userId: string | null | undefined,
  items: T[],
) {
  return withContactNames(userId, items, (item) => item.fromAddress || item.from, 'senderName');
}

// `fromName`: the same for each message of an open thread.
function withFromNames<T extends { from?: string | null }>(userId: string | null | undefined, messages: T[]) {
  return withContactNames(userId, messages, (message) => message.from, 'fromName');
}

function withMessageFromEmail<T extends { from?: string | null }>(
  message: T,
): T & { fromEmail: string | null } {
  return { ...message, fromEmail: emailFromHeader(message.from || null) };
}

export const listAccounts = defineTool({
  name: 'list_accounts',
  description: 'List connected hosted mail accounts.',
  category: 'mail',
  mutating: false,
  input: z.object({}).optional(),
  output: z.object({
    accounts: z.array(
      z.object({
        email: z.string(),
        provider: z.enum(['google', 'microsoft', 'icloud', 'imap']),
        authed: z.boolean(),
        accountId: z.string(),
        primary: z.boolean().optional(),
        displayName: z.string().optional(),
        services: z.array(z.string()).optional(),
        // Set when the grant is gone and the user must sign in again.
        reconnectReason: z.string().optional(),
        sync: z
          .object({
            status: z.string(),
            corpusReady: z.boolean(),
            messagesSynced: z.number().optional(),
            error: z.string().optional(),
            lastSyncAt: z.number().optional(),
          })
          .optional(),
      }),
    ),
  }),
  async handler(_args, ctx) {
    // Connected mailboxes, plus mailboxes whose grant died (status `error`):
    // those come back with authed:false so the Rail can show Reconnect.
    const rows = ctx.userId
      ? await convexQuery<NylasAccountRow[]>(api.accounts.listConnectedAccounts, { userId: ctx.userId })
      : [];
    const accounts = (rows || [])
      .filter((row) => row.status === 'connected' || row.status === 'error')
      .map((row) => ({
        ...normalizeNylasAccount(row),
        ...(row.status === 'error' ? { reconnectReason: row.error || 'Reconnect needed' } : {}),
      }));
    const syncStates = ctx.userId
      ? await convexQuery<any[]>(api.mailCorpus.listSyncTargets, {
          userId: ctx.userId,
          limit: 500,
        }).catch(() => [])
      : [];
    const syncByAccount = new Map(syncStates.map((state) => [state.accountId, state]));
    // Self-healing backfill: the Rail polls this tool, so any authed account
    // that isn't corpus-ready gets re-kicked here (errored runs included —
    // the atomic Convex claim dedupes across instances, and the local
    // debounce keeps this from spamming). Without this, an account whose
    // backfill died only resumed on a fresh search or reconnect.
    if (ctx.userId) {
      for (const account of accounts) {
        if (!account.authed) continue;
        const state = syncByAccount.get(account.accountId);
        if (state?.corpusReady) continue;
        maybeKickCorpusBackfill({ userId: ctx.userId, accountId: account.accountId });
      }
    }
    return {
      accounts: accounts.map((account) => {
        const state = syncByAccount.get(account.accountId);
        return {
          ...account,
          sync: state
            ? {
                status: String(state.status || 'idle'),
                corpusReady: Boolean(state.corpusReady),
                messagesSynced: typeof state.messagesSynced === 'number' ? state.messagesSynced : undefined,
                error: state.error || undefined,
                lastSyncAt: state.lastIncrementalSyncAt || state.lastBackfillAt || undefined,
              }
            : undefined,
        };
      }),
    };
  },
});

export const searchThreads = defineTool({
  name: 'search_threads',
  description:
    'Search hosted mail threads using the provider transport and cache the returned thread summaries.',
  category: 'mail',
  mutating: false,
  input: z.object({
    account: z.string().describe('Connected hosted account identifier'),
    query: z.string().default(DEFAULT_MAIL_QUERY).describe('Mail search query'),
    max: z.number().int().min(1).max(80).default(30),
    pageToken: z.string().optional(),
  }),
  output: z.object({
    account: z.string(),
    query: z.string(),
    items: z.array(z.any()),
    nextPageToken: z.string().optional(),
  }),
  async handler({ account, query, max, pageToken }, ctx) {
    const nylas = await requireNylasResult(
      searchNylasThreads({
        userId: ctx.userId,
        account,
        query,
        max,
        pageToken,
      }),
      'Connected Nylas account not found.',
    );
    // Local-tier results already came out of the corpus; only provider-tier
    // results are worth caching, and those writes run in parallel, never as a
    // serial per-row chain on the response path.
    if (nylas.searchTier !== 'local') {
      await Promise.allSettled(
        nylas.items.filter((item) => item._id).map((item) => upsertThread(account, item)),
      );
    }
    return {
      ...nylas,
      items: await withSenderNames(ctx.userId, nylas.items.map(withThreadSenderEmail)),
    };
  },
});

const SmartCategorySchema = z.union([
  z.enum(SMART_CATEGORY_IDS),
  z.enum(ATTENTION_VIEWS),
  z.string().regex(/^custom:.+/),
]);

export const listSmartCategory = defineTool({
  name: 'list_smart_category',
  description:
    'List a smart MailOS category from the synced corpus (indexed, instant). Falls back to a provider search only while a brand-new account awaits its first sync batch.',
  category: 'mail',
  mutating: false,
  input: z.object({
    account: z.string(),
    category: SmartCategorySchema,
    query: z.string().optional(),
    max: z.number().int().min(1).max(80).default(50),
    pageToken: z.string().optional(),
  }),
  output: z.object({
    account: z.string(),
    category: SmartCategorySchema,
    query: z.string(),
    items: z.array(z.any()),
    nextPageToken: z.string().optional(),
  }),
  async handler({ account, category, query, max, pageToken }, ctx) {
    if (!ctx.userId) throw new Error('Sign in required for hosted mail access.');
    if (!isConvexConfigured()) throw new Error('Mail index is not available.');
    const localCursorPayload = pageToken?.startsWith(LOCAL_CURSOR_PREFIX)
      ? pageToken.slice(LOCAL_CURSOR_PREFIX.length)
      : undefined;
    const jevCursorPayload = pageToken?.startsWith('jev:') ? pageToken.slice(4) : undefined;
    if (
      (localCursorPayload !== undefined &&
        (!localCursorPayload.trim() || !Number.isFinite(Number(localCursorPayload)))) ||
      (jevCursorPayload !== undefined && !jevCursorPayload.trim())
    ) {
      throw new Error('Invalid corpus cursor. Refresh the Mail view.');
    }
    const corpusCursor = localCursorPayload !== undefined || jevCursorPayload !== undefined;
    if (isAttentionView(category) && pageToken && !corpusCursor) {
      throw new Error('Invalid attention-view cursor. Refresh the Mail view.');
    }
    // The user is looking at categories — opportunistically drain any threads
    // still waiting for their one LLM verdict (debounced, runs off-request).
    if (ctx.userId) {
      void import('../mail/llm-classify')
        .then(({ kickLlmClassification }) => kickLlmClassification(ctx.userId))
        .catch(() => undefined);
    }
    // Primary path: indexed corpus read over persisted write-time verdicts.
    // No provider calls and no writes — this is a pure local query.
    {
      const before = localCursorPayload !== undefined ? Number(localCursorPayload) : undefined;
      const result = await convexQuery<{ items: any[]; nextBefore?: number; nextCursor?: string }>(
        api.mailCorpus.listSmartCategoryThreads,
        {
          userId: ctx.userId,
          accountId: account,
          category,
          limit: max,
          before,
          cursor: jevCursorPayload,
        },
      );
      // A failed corpus read must remain retryable, not silently switch the
      // category to provider semantics. Provider cursors can continue only
      // while both this category and the account's corpus are still empty.
      if (
        isAttentionView(category) ||
        result.items.length > 0 ||
        corpusCursor ||
        result.nextCursor !== undefined ||
        result.nextBefore !== undefined ||
        (await accountHasCorpusRows(ctx.userId, account))
      ) {
        return {
          account,
          category,
          query: query || '',
          items: await withSenderNames(ctx.userId, result.items),
          nextPageToken: result.nextCursor
            ? `jev:${result.nextCursor}`
            : result.nextBefore !== undefined
              ? `${LOCAL_CURSOR_PREFIX}${result.nextBefore}`
              : undefined,
        };
      }
    }

    // Fallback: the corpus has no rows for this account yet (first sync batch
    // is still in flight). Serve a provider search so the view is never blank,
    // kick the backfill, and let the reactive corpus queries take over.
    const customLabelId = category.startsWith('custom:') ? category.slice('custom:'.length) : '';
    const customLabel = customLabelId ? await getSmartLabel(customLabelId) : null;
    const candidateQuery = query || customLabel?.candidateQuery || smartCandidateQuery(category);
    const [rules, customLabels] = await Promise.all([listSmartRules(), listSmartLabels()]);
    if (ctx.userId) {
      const row = await getNylasAccount(ctx.userId, account).catch(() => null);
      if (row) maybeKickCorpusBackfill(row);
    }
    const nylas = await requireNylasResult(
      searchNylasThreads({
        userId: ctx.userId,
        account,
        query: candidateQuery,
        max: Math.min(80, Math.max(max * 2, 60)),
        pageToken: corpusCursor ? undefined : pageToken,
      }),
      'Connected Nylas account not found.',
    );
    const matched = nylas.items
      .filter((item) => item._id)
      .map((item) => ({
        ...item,
        smartCategory: classifyThreadWithContext(item as Thread, { rules, customLabels }),
      }))
      .filter((item) => includeInSmartCategory(item, category));
    matched.sort((a, b) => Number(b.lastDate || 0) - Number(a.lastDate || 0));
    return {
      account,
      category,
      query: candidateQuery,
      items: await withSenderNames(ctx.userId, matched.slice(0, max)),
      nextPageToken: nylas.nextPageToken,
    };
  },
});

async function accountHasCorpusRows(userId: string, accountId: string) {
  const state = await convexQuery<any | null>(api.mailCorpus.getSyncState, {
    userId,
    accountId,
  });
  return Boolean(state && (state.messagesSynced || state.corpusReady));
}

// Plaintext reader the agent reaches for when it needs the actual CONTENT of
// an email (not just subjects/snippets). Returns each message's provider id,
// sender, date, a clean, capped plaintext body (HTML stripped), and its
// attachments with the ids that list_attachments and mail_attachment_save take.
const ReadThreadAttachment = z.object({
  attachmentId: z.string(),
  filename: z.string(),
  mimeType: z.string().optional(),
  size: z.number().optional(),
});

const ReadThreadMessage = z.object({
  messageId: z.string(),
  from: z.string(),
  to: z.string().optional(),
  date: z.number().optional(),
  body: z.string(),
  bodyTruncated: z.boolean().optional(),
  attachments: z.array(ReadThreadAttachment).optional(),
});

/** One attachment as read_thread gives it: the normalized fields (lib/nylas/normalize.ts), else the raw provider ones. */
function readThreadAttachment(raw: any): z.infer<typeof ReadThreadAttachment> {
  const mimeType = String(raw?.mimeType || raw?.contentType || raw?.content_type || '');
  const size = Number(raw?.size);
  return {
    attachmentId: String(raw?.attachmentId || raw?.id || raw?.attachment_id || ''),
    filename: String(raw?.filename || raw?.name || 'attachment'),
    ...(mimeType ? { mimeType } : {}),
    ...(Number.isFinite(size) && size > 0 ? { size } : {}),
  };
}

/** The read_thread result for a fetched thread: newest message first, at most `maxMessages`. */
export function readThreadOutput(
  thread: { subject?: string; messages?: any[] },
  options: { account: string; threadId: string; maxCharsPerMessage: number; maxMessages: number },
) {
  // Newest-first, capped: a 200-message thread otherwise dumps megabytes into
  // a single tool result and blows the downstream prompt/latency budget.
  const ordered = [...(thread.messages || [])].sort((a: any, b: any) => (b.date || 0) - (a.date || 0));
  const messages = ordered.slice(0, options.maxMessages).map((message: any) => {
    const text = bodyToPlainText(message);
    // An attachment with no id cannot be listed or saved, so the model does not get it.
    const attachments = (Array.isArray(message.attachments) ? message.attachments : [])
      .map(readThreadAttachment)
      .filter((attachment: z.infer<typeof ReadThreadAttachment>) => attachment.attachmentId);
    return {
      messageId: String(message._id || message.id || ''),
      from: message.from || '',
      to: message.to || undefined,
      date: message.date,
      ...(text.length > options.maxCharsPerMessage ? { bodyTruncated: true } : {}),
      body:
        text.length > options.maxCharsPerMessage
          ? `${truncateText(text, options.maxCharsPerMessage)}…`
          : text,
      ...(attachments.length ? { attachments } : {}),
    };
  });
  return {
    account: options.account,
    threadId: options.threadId,
    subject: thread.subject || '(no subject)',
    messageCount: ordered.length,
    truncated: ordered.length > messages.length,
    messages,
  };
}

export const readThread = defineTool({
  name: 'read_thread',
  description:
    'Read the full plaintext bodies of an email thread, newest message first. Each message has messageId, from, date, clean body text, and its attachments (attachmentId, filename, mimeType, size). Use it when you need the words of an email: to answer a question about it, to get details, or to write an informed reply. To save an attachment in Files, call mail_attachment_save with the messageId and attachmentId.',
  category: 'mail',
  mutating: false,
  input: z.object({
    account: z.string(),
    threadId: z.string(),
    maxCharsPerMessage: z.number().int().min(200).max(20000).default(6000),
    maxMessages: z
      .number()
      .int()
      .min(1)
      .max(30)
      .default(12)
      .describe('Cap on messages returned (newest first) so long threads stay bounded.'),
  }),
  output: z.object({
    account: z.string(),
    threadId: z.string(),
    subject: z.string(),
    messageCount: z.number().optional(),
    truncated: z.boolean().optional(),
    messages: z.array(ReadThreadMessage),
  }),
  async handler({ account, threadId, maxCharsPerMessage, maxMessages }, ctx) {
    const thread = await getThread.handler({ account, threadId }, ctx);
    return readThreadOutput(thread, { account, threadId, maxCharsPerMessage, maxMessages });
  },
});

// Prefer textBody; fall back to a tag-stripped htmlBody, then the snippet.
function bodyToPlainText(message: any): string {
  const raw = message.textBody?.trim()
    ? message.textBody
    : message.htmlBody
      ? message.htmlBody
          // Keep the link target — otherwise meeting/reset/shared-doc links
          // collapse to bare anchor text and the agent can't act on them.
          .replace(/<a\b[^>]*href=(['"])(.*?)\1[^>]*>([\s\S]*?)<\/a>/gi, '$3 ($2)')
          .replace(/<style[\s\S]*?<\/style>/gi, ' ')
          .replace(/<script[\s\S]*?<\/script>/gi, ' ')
          .replace(/<br\s*\/?>/gi, '\n')
          .replace(/<\/(p|div|li|tr|h[1-6])>/gi, '\n')
          .replace(/<[^>]+>/g, ' ')
          .replace(/&nbsp;/g, ' ')
          .replace(/&amp;/g, '&')
          .replace(/&lt;/g, '<')
          .replace(/&gt;/g, '>')
      : message.snippet || '';
  return raw
    .replace(/\r/g, '')
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

export const getThread = defineTool({
  name: 'get_thread',
  description:
    'Fetch a full hosted mail thread by thread id. Served from the synced corpus when bodies are present; otherwise fetched from the provider once and persisted so the next open is local.',
  category: 'mail',
  mutating: false,
  input: z.object({
    account: z.string(),
    threadId: z.string(),
    refresh: z.boolean().default(false).optional(),
  }),
  output: z.object({
    account: z.string(),
    threadId: z.string(),
    subject: z.string(),
    messages: z.array(z.any()),
    summary: z.string().nullable().optional(),
    summaryAt: z.number().nullable().optional(),
    summaryModel: z.string().nullable().optional(),
  }),
  async handler({ account, threadId, refresh }, ctx) {
    // Fast path: the corpus already holds every message body — pure local
    // read, no provider round-trip.
    if (!refresh && ctx.userId && isConvexConfigured()) {
      const bundle = await convexQuery<any | null>(api.mailCorpus.getCorpusThreadBundle, {
        userId: ctx.userId,
        accountId: account,
        providerThreadId: threadId,
      }).catch(() => null);
      if (bundle?.bodiesComplete) {
        const cachedThread = await getThreadRecord(account, threadId).catch(() => null);
        return {
          account,
          threadId,
          subject: bundle.subject,
          messages: await withFromNames(ctx.userId, (bundle.messages || []).map(withMessageFromEmail)),
          summary: cachedThread?.summary ?? null,
          summaryAt: cachedThread?.summaryAt ?? null,
          summaryModel: cachedThread?.summaryModel ?? null,
        };
      }
    }

    // Hydration path: fetch once from the provider, then persist into the
    // corpus in a single batched mutation (live queries update reactively) and
    // refresh the legacy caches in parallel — no serial per-row awaits.
    const nylas = await requireNylasResult(
      getNylasThread({ userId: ctx.userId, account, threadId }),
      'Connected Nylas account not found.',
    );
    const newest = nylas.messages[nylas.messages.length - 1];
    const row = ctx.userId ? await getNylasAccount(ctx.userId, account).catch(() => null) : null;
    await Promise.all([
      row && isConvexConfigured()
        ? ingestThreadIntoCorpus(row, nylas.messages).catch(() => undefined)
        : Promise.resolve(),
      Promise.all(nylas.messages.map((message) => upsertMessageRecord(message).catch(() => undefined))),
      newest
        ? upsertThread(account, {
            _id: threadId,
            subject: newest.subject || nylas.messages[0]?.subject || '(no subject)',
            fromAddress: newest.from,
            lastDate: newest.date,
            snippet: newest.snippet || truncateText(newest.textBody, 240) || '',
            labels: newest.labels || [],
            unread: nylas.messages.some(
              (message) => Boolean(message.unread) || message.labels?.includes('UNREAD'),
            ),
          }).catch(() => undefined)
        : Promise.resolve(),
    ]);
    const cachedThread = await getThreadRecord(account, threadId).catch(() => null);
    return {
      ...nylas,
      messages: await withFromNames(ctx.userId, nylas.messages.map(withMessageFromEmail)),
      summary: cachedThread?.summary ?? null,
      summaryAt: cachedThread?.summaryAt ?? null,
      summaryModel: cachedThread?.summaryModel ?? null,
    };
  },
});

export const getMessage = defineTool({
  name: 'get_message',
  description: 'Fetch a single hosted mail message by id.',
  category: 'mail',
  mutating: false,
  input: z.object({ account: z.string(), id: z.string() }),
  output: z.any(),
  async handler({ account, id }, ctx) {
    return await requireNylasResult(
      getNylasMessage({ userId: ctx.userId, account, id }),
      'Connected Nylas account not found.',
    );
  },
});

export const listLabels = defineTool({
  name: 'list_labels',
  description: 'List all provider folders/labels for an account.',
  category: 'mail',
  mutating: false,
  input: z.object({ account: z.string() }),
  output: z.object({ labels: z.array(z.any()) }),
  async handler({ account }, ctx) {
    return await requireNylasResult(
      listNylasLabels(ctx.userId, account),
      'Connected Nylas account not found.',
    );
  },
});

export const listAttachments = defineTool({
  name: 'list_attachments',
  description:
    'List the attachments of one message: attachmentId, filename, mimeType, and size. messageId comes from read_thread. To save an attachment in Files, call mail_attachment_save.',
  category: 'mail',
  mutating: false,
  input: z.object({ account: z.string(), messageId: z.string() }),
  output: z.object({ attachments: z.array(z.any()) }),
  async handler({ account, messageId }, ctx) {
    const msg = await requireNylasResult(
      getNylasMessage({ userId: ctx.userId, account, id: messageId }),
      'Connected Nylas account not found.',
    );
    return { attachments: msg.attachments || [] };
  },
});

export const listAccountThreads = defineTool({
  name: 'list_account_threads',
  description: 'List synced threads for a specific account.',
  category: 'mail',
  mutating: false,
  input: z.object({ account: z.string(), limit: z.number().int().min(1).max(200).default(80) }),
  output: z.object({ threads: z.array(z.any()) }),
  async handler({ account, limit }, ctx) {
    if (ctx.userId && isConvexConfigured()) {
      const rows = await convexQuery<any[]>(api.mailCorpus.listRecentCorpusThreads, {
        userId: ctx.userId,
        accountId: account,
        limit,
      }).catch(() => null);
      if (rows?.length) return { threads: rows.map(withThreadSenderEmail) };
    }
    return { threads: (await listThreadsForAccount(account, limit)).map(withThreadSenderEmail) };
  },
});

const SnoozedThread = z.object({
  id: z.string(),
  account: z.string(),
  accountEmail: z.string().nullable(),
  threadId: z.string(),
  messageId: z.string().nullable(),
  untilTs: z.number(),
  untilIso: z.string(),
  snoozedAt: z.number(),
  subject: z.string(),
  fromAddress: z.string(),
  snippet: z.string(),
  lastDate: z.number().nullable(),
});

/** Active snoozes for one user, newest first, with the return time as ISO. */
export async function listSnoozedForUser(
  userId: string,
  limit?: number,
  query: typeof convexQuery = convexQuery,
): Promise<Array<z.infer<typeof SnoozedThread>>> {
  const result = await query<{ items: Array<Omit<z.infer<typeof SnoozedThread>, 'untilIso'>> }>(
    api.mailCorpus.listSnoozedThreadsInternal,
    { userId, limit },
  );
  return (result?.items || []).map((item) => ({ ...item, untilIso: new Date(item.untilTs).toISOString() }));
}

// The snoozed threads of every connected mailbox, newest snooze first, with
// the time each one comes back. Native clients call this through
// POST /api/tools/list_snoozed and cancel with unsnooze_thread.
export const listSnoozed = defineTool({
  name: 'list_snoozed',
  description:
    'List snoozed mail threads, newest snooze first: subject, sender, snippet, mailbox, and the time each thread comes back to the inbox. Use unsnooze_thread to bring one back now.',
  category: 'mail',
  mutating: false,
  input: z.object({ limit: z.number().int().min(1).max(200).optional() }).optional(),
  output: z.object({ snoozed: z.array(SnoozedThread) }),
  async handler(args, ctx) {
    if (!ctx.userId || !isConvexConfigured()) return { snoozed: [] };
    return { snoozed: await listSnoozedForUser(ctx.userId, args?.limit) };
  },
});

async function requireNylasResult<T>(value: Promise<T | null>, message: string): Promise<T> {
  const result = await value;
  if (!result) throw new Error(message);
  return result;
}

function smartCandidateQuery(category: string) {
  return SMART_CATEGORY_CANDIDATE_QUERIES[category] || SMART_CATEGORY_CANDIDATE_QUERIES.default;
}
