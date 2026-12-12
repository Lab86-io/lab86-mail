import { v } from 'convex/values';
import {
  bodyHashHasBody,
  buildSmallSearchText,
  CORPUS_SNIPPET_MAX_CHARS,
  isLegacyCorpusMessage,
  storedBodyExcerpt,
  storedBodyText,
} from '../lib/mail/corpus-body';
import { pageEndsInTie, pageThroughTies } from '../lib/mail/search/page-ties';
import { matchingMailExcerpt } from '../lib/mail/search/ranking';
import { keptMessageHeaders, rankSendersForCleanup } from '../lib/mail/sender-cleanup';
import { emailFromHeader } from '../lib/shared/format';
import { truncateText } from '../lib/shared/text';
import { internal } from './_generated/api';
import { internalAction, internalQuery, mutation, query } from './_generated/server';
import { queueIncomingReplies } from './albatrossReplies';
import { recordInsertedMessages } from './correspondents';
import { fanOutInternalPost, now, requireInternalSecret } from './lib';
import { queueAgentMail } from './mailAgents';
import { deleteMessageAttachmentData, enqueueMessageAttachments } from './mailAttachments';
import {
  deleteMessageBody,
  deleteThreadBodies,
  moveMessageBody,
  planBodyWrite,
  readMessageBody,
  readThreadBodies,
  resolvedBody,
  writeMessageBody,
} from './mailBodies';
import {
  classificationFreshnessPatch,
  classifierContent,
  classifyCorpusThread,
  deleteLabelMembership,
  loadSmartContext,
  normalizeCorpusThread,
  noteSavedContactSender,
  queryCategoryThreads,
  syncLabelMembership,
} from './smart';

const providerValidator = v.union(
  v.literal('google'),
  v.literal('microsoft'),
  v.literal('icloud'),
  v.literal('imap'),
);

function latestCorpusMessage(a: any, b: any) {
  if (a.receivedAt !== b.receivedAt) return a.receivedAt > b.receivedAt ? a : b;
  if (a._creationTime !== b._creationTime) return a._creationTime > b._creationTime ? a : b;
  return String(a.providerMessageId).localeCompare(String(b.providerMessageId)) >= 0 ? a : b;
}
function orderedContent(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(orderedContent);
  if (value && typeof value === 'object')
    return Object.fromEntries(
      Object.entries(value)
        .sort(([a], [b]) => a.localeCompare(b))
        .map(([key, entry]) => [key, orderedContent(entry)]),
    );
  return value;
}
function stableContent(value: unknown) {
  return JSON.stringify(orderedContent(value));
}

const syncStatusValidator = v.union(
  v.literal('idle'),
  v.literal('backfilling'),
  v.literal('syncing'),
  v.literal('ready'),
  v.literal('error'),
);

const corpusThreadValidator = v.object({
  providerThreadId: v.string(),
  subject: v.string(),
  fromAddress: v.string(),
  lastDate: v.number(),
  snippet: v.string(),
  labels: v.array(v.string()),
  unread: v.boolean(),
  starred: v.optional(v.boolean()),
  messageCount: v.optional(v.number()),
});

const corpusMessageValidator = v.object({
  providerMessageId: v.string(),
  providerThreadId: v.string(),
  subject: v.string(),
  from: v.string(),
  to: v.string(),
  cc: v.optional(v.string()),
  bcc: v.optional(v.string()),
  receivedAt: v.number(),
  snippet: v.string(),
  textBody: v.optional(v.string()),
  htmlBody: v.optional(v.string()),
  searchText: v.string(),
  labels: v.array(v.string()),
  unread: v.optional(v.boolean()),
  starred: v.optional(v.boolean()),
  attachments: v.optional(v.array(v.any())),
  headers: v.optional(v.any()),
});

export const getSyncState = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    return await ctx.db
      .query('mailSyncStates')
      .withIndex('by_user_account', (q) => q.eq('userId', args.userId).eq('accountId', args.accountId))
      .unique();
  },
});

export const listSyncTargets = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.optional(v.string()),
    status: v.optional(syncStatusValidator),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const limit = clampLimit(args.limit, 50, 500);
    // Hoisted so TypeScript keeps the narrowing inside the index callbacks.
    const { userId, status } = args;
    if (status) {
      // For user-scoped sweeps, walk the user's own (small) state set so the
      // status filter is never starved by other users' rows.
      if (userId) {
        const rows = await ctx.db
          .query('mailSyncStates')
          .withIndex('by_user', (q) => q.eq('userId', userId))
          .collect();
        return rows.filter((row) => row.status === status).slice(0, limit);
      }
      return await ctx.db
        .query('mailSyncStates')
        .withIndex('by_status', (q) => q.eq('status', status))
        .take(limit);
    }
    if (userId) {
      return await ctx.db
        .query('mailSyncStates')
        .withIndex('by_user', (q) => q.eq('userId', userId))
        .take(limit);
    }
    return await ctx.db.query('mailSyncStates').take(limit);
  },
});

export const markSyncState = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: providerValidator,
    status: v.optional(syncStatusValidator),
    cursor: v.optional(v.string()),
    historyId: v.optional(v.string()),
    deltaLink: v.optional(v.string()),
    corpusReady: v.optional(v.boolean()),
    progress: v.optional(v.any()),
    error: v.optional(v.string()),
    clearCursor: v.optional(v.boolean()),
    lastBackfillAt: v.optional(v.number()),
    lastIncrementalSyncAt: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    return await upsertSyncState(ctx, args);
  },
});

// Atomic cross-instance claim for a backfill run. Convex mutations are
// serializable transactions, so two app instances racing here cannot both
// win: the second sees the first's fresh 'backfilling' stamp and backs off.
export const claimCorpusBackfill = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: providerValidator,
    activeWindowMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const ts = now();
    const activeWindowMs = Math.max(60_000, Number(args.activeWindowMs) || 5 * 60_000);
    const existing = await ctx.db
      .query('mailSyncStates')
      .withIndex('by_user_account', (q) => q.eq('userId', args.userId).eq('accountId', args.accountId))
      .unique();
    if (existing?.corpusReady) return { claimed: false, reason: 'ready' };
    if (existing && existing.status === 'backfilling' && ts - existing.updatedAt < activeWindowMs) {
      return { claimed: false, reason: 'active' };
    }
    if (existing) {
      await ctx.db.patch(existing._id, {
        grantId: args.grantId,
        provider: args.provider,
        status: 'backfilling',
        progress: { stage: 'claimed' },
        updatedAt: ts,
      });
    } else {
      await ctx.db.insert('mailSyncStates', {
        userId: args.userId,
        accountId: args.accountId,
        grantId: args.grantId,
        provider: args.provider,
        status: 'backfilling',
        corpusReady: false,
        progress: { stage: 'claimed' },
        createdAt: ts,
        updatedAt: ts,
      });
    }
    return { claimed: true };
  },
});

export const upsertCorpusBatch = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    grantId: v.string(),
    provider: providerValidator,
    threads: v.array(corpusThreadValidator),
    messages: v.array(corpusMessageValidator),
    cursor: v.optional(v.string()),
    corpusReady: v.optional(v.boolean()),
    progress: v.optional(v.any()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const ts = now();
    let insertedMessages = 0;
    const newMessages: Array<(typeof args.messages)[number]> = [];
    const replyCandidates: CorpusMessageArg[] = [];
    const changedContentThreads = new Set<string>();
    // Threads with an inserted or changed message. The others keep their row.
    const touchedThreads = new Set<string>();
    for (const message of args.messages) {
      const result = await upsertCorpusMessage(ctx, args, message, ts);
      if (result.inserted) {
        insertedMessages += 1;
        newMessages.push(message);
      }
      if (args.corpusReady === undefined && (result.inserted || result.contentChanged))
        replyCandidates.push(message);
      if (result.wrote) touchedThreads.add(message.providerThreadId);
      if (result.contentChanged) changedContentThreads.add(message.providerThreadId);
    }
    if (replyCandidates.length)
      await queueIncomingReplies(ctx, args.userId, args.accountId, replyCandidates, ts);
    if (args.corpusReady === undefined && newMessages.length)
      await queueAgentMail(ctx, args.userId, args.accountId, newMessages);
    // Recipient search: each message counts once, when it is first stored.
    await recordInsertedMessages(ctx, args.userId, args.accountId, newMessages);

    // Thread aggregates are recomputed from STORED messages, not the batch:
    // an out-of-order backfill page or a single-message webhook must never
    // move lastDate backwards, shrink messageCount, or clear unread/starred.
    const threadIds = new Set<string>([
      ...args.threads.map((thread) => thread.providerThreadId),
      ...args.messages.map((message) => message.providerThreadId),
    ]);
    // Classify at write time so category listing is an indexed read. One
    // context load serves the whole batch.
    const batchThreads = new Set(args.messages.map((message) => message.providerThreadId));
    const smartContext = threadIds.size ? await loadSmartContext(ctx, args.userId) : null;
    for (const providerThreadId of threadIds) {
      // IO-1 hash skip: a batch that changed no message of this thread (a
      // repair pass over unchanged mail) leaves the thread row as it is. A
      // thread with no row, or a thread named with no message, is computed.
      if (batchThreads.has(providerThreadId) && !touchedThreads.has(providerThreadId)) {
        const current = await ctx.db
          .query('mailCorpusThreads')
          .withIndex('by_account_thread', (q) =>
            q.eq('accountId', args.accountId).eq('providerThreadId', providerThreadId),
          )
          .unique();
        if (current) continue;
      }
      const AGGREGATE_WINDOW = 500;
      const stored = await ctx.db
        .query('mailCorpusMessages')
        .withIndex('by_account_thread', (q) =>
          q.eq('accountId', args.accountId).eq('providerThreadId', providerThreadId),
        )
        .take(AGGREGATE_WINDOW);
      if (!stored.length) continue;
      const windowCapped = stored.length >= AGGREGATE_WINDOW;
      const latest = stored.reduce(latestCorpusMessage);
      let classifyBody = classifierContent(latest);
      const labels = [...new Set(stored.flatMap((message) => message.labels || []))];
      const patch = {
        userId: args.userId,
        accountId: args.accountId,
        grantId: args.grantId,
        provider: args.provider,
        providerThreadId,
        latestMessageId: latest.providerMessageId,
        subject: latest.subject || '(no subject)',
        fromAddress: latest.from || '',
        lastDate: latest.receivedAt,
        snippet: latest.snippet || '',
        labels,
        unread: stored.some((message) => Boolean(message.unread)),
        starred: stored.some((message) => Boolean(message.starred)) || undefined,
        messageCount: stored.length,
        yearMonth: yearMonth(latest.receivedAt),
        updatedAt: ts,
      };
      if (windowCapped) {
        const fullThread = await ctx.db
          .query('mailCorpusMessages')
          .withIndex('by_account_thread', (q) =>
            q.eq('accountId', args.accountId).eq('providerThreadId', providerThreadId),
          )
          .collect();
        const fullLatest = fullThread.reduce(latestCorpusMessage, latest);
        patch.lastDate = fullLatest.receivedAt;
        patch.messageCount = fullThread.length;
        patch.labels = [...new Set(fullThread.flatMap((message) => message.labels || []))];
        patch.unread = fullThread.some((message) => Boolean(message.unread));
        patch.starred = fullThread.some((message) => Boolean(message.starred)) || undefined;
        patch.subject = fullLatest.subject || patch.subject;
        patch.latestMessageId = fullLatest.providerMessageId;
        patch.fromAddress = fullLatest.from || patch.fromAddress;
        patch.snippet = fullLatest.snippet || patch.snippet;
        patch.yearMonth = yearMonth(fullLatest.receivedAt);
        const fullContent = classifierContent(fullLatest);
        classifyBody = fullContent.bodyText ? fullContent : classifyBody;
      }
      const existing = await ctx.db
        .query('mailCorpusThreads')
        .withIndex('by_account_thread', (q) =>
          q.eq('accountId', args.accountId).eq('providerThreadId', providerThreadId),
        )
        .unique();
      // For threads larger than the aggregate window, merge monotonically with
      // the existing row instead of trusting a truncated recompute.
      if (existing && windowCapped) {
        patch.lastDate = Math.max(existing.lastDate || 0, patch.lastDate);
        patch.messageCount = Math.max(existing.messageCount || 0, patch.messageCount);
        patch.unread = Boolean(existing.unread) || patch.unread;
        patch.starred = Boolean(existing.starred) || patch.starred || undefined;
        patch.labels = [...new Set([...(existing.labels || []), ...patch.labels])];
      }
      // A verdict belongs to one concrete latest message. Preserve it for
      // idempotent re-syncs, but clear it when a new message becomes latest so
      // both Smart Categories and sparse Area routing reconsider the thread.
      const freshnessPatch = classificationFreshnessPatch(
        changedContentThreads.has(providerThreadId) ? undefined : existing?.latestMessageId,
        patch.latestMessageId,
      );
      const classifyRow = existing
        ? { ...existing, ...patch, ...freshnessPatch }
        : { ...patch, ...freshnessPatch };
      if (smartContext) await noteSavedContactSender(ctx, args.userId, smartContext, classifyRow.fromAddress);
      const classified = smartContext ? classifyCorpusThread(classifyRow, smartContext, classifyBody) : {};
      if (existing) await ctx.db.patch(existing._id, { ...patch, ...freshnessPatch, ...classified });
      else
        await ctx.db.insert('mailCorpusThreads', {
          ...patch,
          ...freshnessPatch,
          ...classified,
          createdAt: ts,
        });
      await syncLabelMembership(ctx, existing, { ...classifyRow, ...classified });
      if (existing?.latestMessageId !== patch.latestMessageId || patch.lastDate > existing.lastDate) {
        const areaLinks = await ctx.db
          .query('areaArtifactLinks')
          .withIndex('by_user_account_artifact', (query) =>
            query
              .eq('userId', args.userId)
              .eq('accountId', args.accountId)
              .eq('artifactKind', 'mailThread')
              .eq('artifactId', providerThreadId),
          )
          .collect();
        for (const link of areaLinks) {
          if (link.status === 'verified' || link.status === 'candidate') {
            await ctx.db.patch(link._id, { updatedAt: ts });
          }
        }
      }
    }

    // Backfill batches pass an explicit corpusReady boolean and own the
    // status/cursor/readiness fields. Incremental batches (webhooks,
    // reconcile) leave corpusReady undefined and must not disturb them.
    if (args.corpusReady === undefined) {
      await upsertSyncState(ctx, {
        userId: args.userId,
        accountId: args.accountId,
        grantId: args.grantId,
        provider: args.provider,
        progress: args.progress,
        messagesSyncedDelta: insertedMessages,
      });
    } else {
      // The horizon only moves on backfill batches: backfill pages walk the
      // mailbox newest -> oldest contiguously, so min(receivedAt) is a valid
      // "everything newer than this is indexed" bound. Webhook re-fetches of
      // old messages must NOT extend it — one old message is not coverage.
      const batchOldest = args.messages.length
        ? Math.min(...args.messages.map((message) => message.receivedAt))
        : undefined;
      await upsertSyncState(ctx, {
        userId: args.userId,
        accountId: args.accountId,
        grantId: args.grantId,
        provider: args.provider,
        status: args.corpusReady ? 'ready' : 'backfilling',
        cursor: args.cursor,
        clearCursor: Boolean(args.corpusReady) && args.cursor === undefined,
        corpusReady: Boolean(args.corpusReady),
        progress: args.progress,
        lastBackfillAt: ts,
        messagesSyncedDelta: insertedMessages,
        oldestIndexedCandidate: batchOldest,
      });
    }

    // Every imported or changed thread is classified through its own freshness
    // flags above and drained by the ingest kick. Never turn a backfill batch
    // into a full-mailbox Area reindex: for a large corpus that changes O(batch)
    // work into O(mailbox), while producing the same routing result. Full
    // reindexes remain reserved for Area topology/identity changes and explicit
    // repair operations, where untouched historical threads really can change.

    return { ok: true, threads: args.threads.length, messages: args.messages.length };
  },
});

type CorpusMessageArg = typeof corpusMessageValidator.type;
const PARTIAL_KEYS = ['headers', 'attachments', 'cc', 'bcc'] as const;
const CONTENT_KEYS = ['subject', 'from', 'to', 'cc', 'headers', 'attachments'] as const;

/**
 * Writes one message of a batch (IO-1). The small document is written only
 * when a small field changes. The body document is written only when the
 * body hash changes, and it is not read otherwise. A document from before the
 * body split moves its inline body out on its first write.
 */
async function upsertCorpusMessage(
  ctx: any,
  scope: { userId: string; accountId: string; grantId: string; provider: string },
  message: CorpusMessageArg,
  ts: number,
): Promise<{ inserted: boolean; wrote: boolean; contentChanged: boolean }> {
  const existing = await ctx.db
    .query('mailCorpusMessages')
    .withIndex('by_account_message', (q: any) =>
      q.eq('accountId', scope.accountId).eq('providerMessageId', message.providerMessageId),
    )
    .unique();
  const plan = planBodyWrite(existing, { textBody: message.textBody, htmlBody: message.htmlBody });
  const next: Record<string, unknown> = {
    userId: scope.userId,
    accountId: scope.accountId,
    grantId: scope.grantId,
    provider: scope.provider,
    providerMessageId: message.providerMessageId,
    providerThreadId: message.providerThreadId,
    subject: message.subject,
    from: message.from,
    to: message.to,
    cc: message.cc,
    bcc: message.bcc,
    receivedAt: message.receivedAt,
    snippet: truncateText(String(message.snippet ?? ''), CORPUS_SNIPPET_MAX_CHARS),
    labels: message.labels,
    unread: message.unread,
    starred: message.starred,
    attachments: message.attachments,
    headers: message.headers,
    yearMonth: yearMonth(message.receivedAt),
    bodyHash: plan.bodyHash,
  };
  // Partial metadata sync must not erase stored headers or recipients.
  for (const key of PARTIAL_KEYS) if (message[key] === undefined && existing) next[key] = existing[key];
  // The search text is built here from the final fields, so it always holds
  // the provider-neutral role labels. The batch search text is not used.
  Object.assign(next, buildSmallSearchText(next as any, plan.excerpt ?? ''));
  if (existing && isLegacyCorpusMessage(existing)) {
    next.textBody = undefined;
    next.htmlBody = undefined;
  }
  const contentChanged =
    Boolean(existing) &&
    (plan.textChanged ||
      CONTENT_KEYS.some((key) => stableContent(existing[key]) !== stableContent(next[key])));
  const smallChanged =
    !existing || Object.keys(next).some((key) => stableContent(existing[key]) !== stableContent(next[key]));
  const bodyInput = {
    userId: scope.userId,
    accountId: scope.accountId,
    providerMessageId: message.providerMessageId,
    providerThreadId: message.providerThreadId,
  };
  if (plan.write) await writeMessageBody(ctx, bodyInput, plan, ts);
  else if (
    existing &&
    existing.providerThreadId !== message.providerThreadId &&
    bodyHashHasBody(plan.bodyHash)
  )
    await moveMessageBody(ctx, bodyInput, ts);
  // New mail, and mail whose attachment list changed, enters the attachment
  // file queue. A message with no attachments costs no read.
  const attachmentsChanged =
    !existing || stableContent(existing.attachments) !== stableContent(next.attachments);
  if (attachmentsChanged)
    await enqueueMessageAttachments(ctx, scope, next as Parameters<typeof enqueueMessageAttachments>[2], ts);
  if (!existing) {
    await ctx.db.insert('mailCorpusMessages', { ...next, createdAt: ts, updatedAt: ts });
    return { inserted: true, wrote: true, contentChanged: false };
  }
  if (smallChanged) await ctx.db.patch(existing._id, { ...next, updatedAt: ts });
  return { inserted: false, wrote: smallChanged || plan.write, contentChanged };
}

export const recordWebhookEvent = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    eventId: v.string(),
    type: v.string(),
    userId: v.optional(v.string()),
    accountId: v.optional(v.string()),
    grantId: v.optional(v.string()),
    provider: v.optional(providerValidator),
    payload: v.any(),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const existing = await ctx.db
      .query('mailWebhookEvents')
      .withIndex('by_event', (q) => q.eq('eventId', args.eventId))
      .unique();
    if (existing) return { ok: true, duplicate: true, id: existing._id };
    const id = await ctx.db.insert('mailWebhookEvents', {
      eventId: args.eventId,
      type: args.type,
      userId: args.userId,
      accountId: args.accountId,
      grantId: args.grantId,
      provider: args.provider,
      payload: args.payload,
      status: 'received',
      receivedAt: now(),
    });
    return { ok: true, duplicate: false, id };
  },
});

/** A failed webhook event is retried this many times, then abandoned. */
export const WEBHOOK_MAX_ATTEMPTS = 6;
const WEBHOOK_RETRY_BASE_MS = 2 * 60_000;
const WEBHOOK_RETRY_MAX_MS = 6 * 60 * 60_000;

export function nextWebhookAttemptAt(attempts: number, at: number) {
  return at + Math.min(WEBHOOK_RETRY_MAX_MS, WEBHOOK_RETRY_BASE_MS * 2 ** Math.max(0, attempts - 1));
}

export const markWebhookEventProcessed = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    eventId: v.string(),
    status: v.union(v.literal('processed'), v.literal('error')),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const row = await ctx.db
      .query('mailWebhookEvents')
      .withIndex('by_event', (q) => q.eq('eventId', args.eventId))
      .unique();
    if (!row) return { ok: false, missing: true };
    const ts = now();
    if (args.status === 'processed') {
      await ctx.db.patch(row._id, {
        status: 'processed',
        error: undefined,
        processedAt: ts,
        nextAttemptAt: undefined,
      });
      return { ok: true };
    }
    const attempts = (row.attempts ?? 0) + 1;
    const abandoned = attempts >= WEBHOOK_MAX_ATTEMPTS;
    await ctx.db.patch(row._id, {
      status: 'error',
      error: args.error,
      processedAt: ts,
      attempts,
      // Abandoned rows sort past every retry window, out of the index range.
      nextAttemptAt: abandoned ? Number.MAX_SAFE_INTEGER : nextWebhookAttemptAt(attempts, ts),
      retryAbandoned: abandoned || undefined,
    });
    return { ok: true, attempts, abandoned };
  },
});

// Failed events whose backoff has passed, plus events stuck in `received`
// (the process that took them restarted before it finished). Oldest first.
export const listRetryableWebhookEvents = query({
  args: {
    internalSecret: v.optional(v.string()),
    limit: v.optional(v.number()),
    stuckAfterMs: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const limit = clampLimit(args.limit, 25, 100);
    const ts = now();
    const failed = await ctx.db
      .query('mailWebhookEvents')
      .withIndex('by_status_next_attempt', (q) => q.eq('status', 'error').lte('nextAttemptAt', ts))
      .take(limit * 3);
    const stuckBefore = ts - Math.max(60_000, args.stuckAfterMs ?? 15 * 60_000);
    const stuck = await ctx.db
      .query('mailWebhookEvents')
      .withIndex('by_status_next_attempt', (q) => q.eq('status', 'received'))
      .take(limit * 3);
    return [
      ...failed.filter((row) => !row.retryAbandoned),
      ...stuck.filter((row) => row.receivedAt < stuckBefore),
    ]
      .slice(0, limit)
      .map((row) => ({
        eventId: row.eventId,
        type: row.type,
        grantId: row.grantId,
        attempts: row.attempts ?? 0,
        payload: row.payload,
      }));
  },
});

// Convex half of the repair cron (SYNC-3). The app owns Nylas, so this only
// asks it to (1) retry failed webhook events and (2) run the bounded per-user
// repair sweep. The app route ACKs at once and works in the background.
export const repairTick = internalAction({
  args: {},
  handler: async (ctx) => {
    const appUrl = (process.env.LAB86_MAIL_PUBLIC_URL || '').replace(/\/$/, '');
    const secret = process.env.LAB86_CONVEX_INTERNAL_SECRET || '';
    if (!appUrl || !secret) {
      console.error('[mail-repair cron] missing LAB86_MAIL_PUBLIC_URL or LAB86_CONVEX_INTERNAL_SECRET');
      return;
    }
    const targets = await ctx.runQuery(internal.dailyReports.reportTargets, {});
    const bodies = [
      { kind: 'webhooks' },
      ...targets.map((target: { userId: string }) => ({ kind: 'sweep', userId: target.userId })),
    ];
    const ok = await fanOutInternalPost(`${appUrl}/api/cron/mail-repair`, secret, bodies, {
      label: 'mail-repair cron',
    });
    console.log(`[mail-repair cron] requested ${ok}/${bodies.length} repair runs`);
  },
});

export const deleteCorpusMessage = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    providerMessageId: v.string(),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const row = await ctx.db
      .query('mailCorpusMessages')
      .withIndex('by_account_message', (q) =>
        q.eq('accountId', args.accountId).eq('providerMessageId', args.providerMessageId),
      )
      .unique();
    if (row && row.userId === args.userId) {
      await ctx.db.delete(row._id);
      await deleteMessageBody(ctx, args.userId, args.accountId, args.providerMessageId);
      await upsertSyncState(ctx, {
        userId: args.userId,
        accountId: args.accountId,
        grantId: row.grantId,
        provider: row.provider,
        messagesSyncedDelta: -1,
      });
    }
    // The stored attachment files of the message go also when the corpus has
    // no row for it: the attachment route stores the files that a person
    // opens, and such a message can be outside the corpus. The cleanup reads
    // only the rows of this user.
    await deleteMessageAttachmentData(ctx, args.userId, args.accountId, args.providerMessageId);
    return { ok: true };
  },
});

export const deleteCorpusThread = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    providerThreadId: v.string(),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const thread = await ctx.db
      .query('mailCorpusThreads')
      .withIndex('by_account_thread', (q) =>
        q.eq('accountId', args.accountId).eq('providerThreadId', args.providerThreadId),
      )
      .unique();
    if (thread && thread.userId === args.userId) await ctx.db.delete(thread._id);
    await deleteLabelMembership(ctx, args.userId, args.accountId, args.providerThreadId);
    const messages = await ctx.db
      .query('mailCorpusMessages')
      .withIndex('by_account_thread', (q) =>
        q.eq('accountId', args.accountId).eq('providerThreadId', args.providerThreadId),
      )
      .collect();
    let deleted = 0;
    for (const message of messages) {
      if (message.userId === args.userId) {
        await ctx.db.delete(message._id);
        await deleteMessageAttachmentData(ctx, args.userId, args.accountId, message.providerMessageId);
        deleted += 1;
      }
    }
    await deleteThreadBodies(ctx, args.userId, args.accountId, args.providerThreadId);
    if (deleted && (thread || messages.length)) {
      const source = thread || messages[0];
      await upsertSyncState(ctx, {
        userId: args.userId,
        accountId: args.accountId,
        grantId: source.grantId,
        provider: source.provider,
        messagesSyncedDelta: -deleted,
      });
    }
    return { ok: true, messages: messages.length };
  },
});

export const searchCorpusMessages = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    query: v.optional(v.string()),
    provider: v.optional(providerValidator),
    yearMonth: v.optional(v.string()),
    after: v.optional(v.number()),
    before: v.optional(v.number()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const limit = clampLimit(args.limit, 25, 100);
    const text = (args.query || '').trim();
    if (!text) {
      // provider/yearMonth are applied in memory, so a single window can be
      // starved by non-matching rows; advance the receivedAt cursor until the
      // limit fills or the account is exhausted (bounded passes).
      const matched: any[] = [];
      let before = args.before;
      for (let pass = 0; pass < 6 && matched.length < limit; pass += 1) {
        const window = { ...args, before };
        const rows = await ctx.db
          .query('mailCorpusMessages')
          .withIndex('by_user_account_received', (q) =>
            applyReceivedAtBounds(q.eq('userId', args.userId).eq('accountId', args.accountId), window),
          )
          .order('desc')
          .take(limit * 2);
        matched.push(
          ...rows.filter(
            (row) =>
              (!args.provider || row.provider === args.provider) &&
              (!args.yearMonth || row.yearMonth === args.yearMonth),
          ),
        );
        if (rows.length < limit * 2) break;
        before = rows[rows.length - 1].receivedAt - 1;
      }
      return matched.slice(0, limit).map(searchResultMessage);
    }
    const search = ctx.db.query('mailCorpusMessages').withSearchIndex('by_search_text', (q) => {
      let builder = q.search('searchText', text).eq('userId', args.userId).eq('accountId', args.accountId);
      if (args.provider) builder = builder.eq('provider', args.provider);
      if (args.yearMonth) builder = builder.eq('yearMonth', args.yearMonth);
      return builder;
    });
    const rows = await search.take(limit * 3);
    return rows
      .filter((row) => withinReceivedAtBounds(row, args))
      .slice(0, limit)
      .map(searchResultMessage);
  },
});

// Opaque relevance cursor: selective local filters can advance through the
// search index without replacing relevance with a received-at window.
export const searchCorpusMessagesPage = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    query: v.string(),
    after: v.optional(v.number()),
    before: v.optional(v.number()),
    cursor: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    let source = ctx.db
      .query('mailCorpusMessages')
      .withSearchIndex('by_search_text', (q) =>
        q.search('searchText', args.query).eq('userId', args.userId).eq('accountId', args.accountId),
      );
    if (args.after !== undefined) source = source.filter((q) => q.gte(q.field('receivedAt'), args.after!));
    if (args.before !== undefined) source = source.filter((q) => q.lte(q.field('receivedAt'), args.before!));
    const page = await source.paginate({
      cursor: args.cursor ?? null,
      numItems: clampLimit(args.limit, 50, 50),
    });
    return {
      items: page.page.map((row) => {
        // The excerpt starts near the first match, anywhere in the stored text.
        const text = storedBodyText(row);
        return {
          ...searchResultMessage(row),
          textBody: text ? matchingMailExcerpt(text, args.query) : undefined,
        };
      }),
      nextCursor: page.isDone ? undefined : page.continueCursor,
    };
  },
});

async function upsertSyncState(ctx: any, args: any) {
  const ts = now();
  const existing = await ctx.db
    .query('mailSyncStates')
    .withIndex('by_user_account', (q: any) => q.eq('userId', args.userId).eq('accountId', args.accountId))
    .unique();
  // Patch semantics: only fields the caller provided are overwritten, so a
  // status-only update can't silently clear cursors or revoke corpusReady.
  const patch: Record<string, unknown> = {
    userId: args.userId,
    accountId: args.accountId,
    grantId: args.grantId,
    provider: args.provider,
    error: args.error,
    updatedAt: ts,
  };
  if (args.status !== undefined) patch.status = args.status;
  if (args.cursor !== undefined) patch.cursor = args.cursor;
  // Provider page cursors expire; completed or restarted backfills must drop
  // them so a later resume can never replay a dead token.
  if (args.clearCursor) patch.cursor = undefined;
  if (args.historyId !== undefined) patch.historyId = args.historyId;
  if (args.deltaLink !== undefined) patch.deltaLink = args.deltaLink;
  if (args.corpusReady !== undefined) patch.corpusReady = Boolean(args.corpusReady);
  if (args.progress !== undefined) patch.progress = args.progress;
  if (args.lastBackfillAt !== undefined) patch.lastBackfillAt = args.lastBackfillAt;
  if (args.lastIncrementalSyncAt !== undefined) patch.lastIncrementalSyncAt = args.lastIncrementalSyncAt;
  if (typeof args.messagesSyncedDelta === 'number' && args.messagesSyncedDelta !== 0) {
    patch.messagesSynced = Math.max(0, (existing?.messagesSynced ?? 0) + args.messagesSyncedDelta);
  }
  if (typeof args.oldestIndexedCandidate === 'number') {
    patch.oldestIndexedAt =
      typeof existing?.oldestIndexedAt === 'number'
        ? Math.min(existing.oldestIndexedAt, args.oldestIndexedCandidate)
        : args.oldestIndexedCandidate;
  }
  if (existing) {
    await ctx.db.patch(existing._id, patch);
    return { ok: true, id: existing._id };
  }
  const id = await ctx.db.insert('mailSyncStates', {
    ...patch,
    status: args.status ?? 'idle',
    corpusReady: Boolean(args.corpusReady),
    createdAt: ts,
  });
  return { ok: true, id };
}

export const countCorpusMessages = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    query: v.optional(v.string()),
    after: v.optional(v.number()),
    before: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const CAP = 1000;
    const MAX_READ_BYTES = 4_000_000;
    const text = (args.query || '').trim();
    const rows = text
      ? ctx.db
          .query('mailCorpusMessages')
          .withSearchIndex('by_search_text', (q) =>
            q.search('searchText', text).eq('userId', args.userId).eq('accountId', args.accountId),
          )
      : ctx.db
          .query('mailCorpusMessages')
          .withIndex('by_user_account_received', (q) =>
            applyReceivedAtBounds(q.eq('userId', args.userId).eq('accountId', args.accountId), args),
          );
    let count = 0;
    let scanned = 0;
    let readBytes = 0;
    const encoder = new TextEncoder();
    for await (const row of rows) {
      scanned += 1;
      readBytes += encoder.encode(JSON.stringify(row)).byteLength;
      if (withinReceivedAtBounds(row, args)) count += 1;
      if (scanned >= CAP || readBytes >= MAX_READ_BYTES) return { count, approximate: true };
    }
    return { count, approximate: false };
  },
});

export const listCorpusThreadMessages = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    providerThreadId: v.string(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const limit = clampLimit(args.limit, 100, 500);
    const rows = await ctx.db
      .query('mailCorpusMessages')
      .withIndex('by_account_thread', (q) =>
        q.eq('accountId', args.accountId).eq('providerThreadId', args.providerThreadId),
      )
      .take(limit);
    // The index has no userId column; enforce tenancy in the filter. The
    // timeline shows no body, so the result carries none.
    return rows
      .filter((row) => row.userId === args.userId)
      .sort((a, b) => a.receivedAt - b.receivedAt)
      .map(searchResultMessage);
  },
});

// Server-side (internal-secret) category listing for the HTTP tool layer:
// same indexed plan as the browser's live query, plus a lastDate cursor for
// pagination. Replaces the old provider-search-per-category path entirely.
export const listSmartCategoryThreads = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.optional(v.string()),
    category: v.string(),
    limit: v.optional(v.number()),
    before: v.optional(v.number()),
    cursor: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const { items, nextBefore, nextCursor } = await queryCategoryThreads(ctx, {
      userId: args.userId,
      accountIds: args.accountId ? [args.accountId] : null,
      category: args.category,
      limit: clampLimit(args.limit, 50, 200),
      before: args.before,
      cursor: args.cursor,
    });
    return { items, nextBefore, nextCursor };
  },
});

// Full thread read for the tool layer: row + ordered messages with bodies.
// bodiesComplete tells the caller whether a provider hydration pass is still
// needed (rows synced before htmlBody existed).
export const getCorpusThreadBundle = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    providerThreadId: v.string(),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const thread = await ctx.db
      .query('mailCorpusThreads')
      .withIndex('by_user_account_thread', (q) =>
        q
          .eq('userId', args.userId)
          .eq('accountId', args.accountId)
          .eq('providerThreadId', args.providerThreadId),
      )
      .unique();
    if (!thread) return null;
    const rows = await ctx.db
      .query('mailCorpusMessages')
      .withIndex('by_user_account_thread_received', (q) =>
        q
          .eq('userId', args.userId)
          .eq('accountId', args.accountId)
          .eq('providerThreadId', args.providerThreadId),
      )
      .order('asc')
      .collect();
    const bodies = await readThreadBodies(ctx, args.userId, args.accountId, args.providerThreadId, rows);
    const messages = rows.map((row) => projectCorpusMessage(row, bodies.get(row.providerMessageId)));
    return {
      threadId: args.providerThreadId,
      subject: thread.subject || messages[0]?.subject || '(no subject)',
      messages,
      bodiesComplete: messages.length > 0 && messages.every((message) => message.htmlBody !== null),
    };
  },
});

// One message by provider id, for reply and forward anchors when the caller
// has no thread id. The index has no userId column; tenancy is a filter.
export const getCorpusMessage = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    providerMessageId: v.string(),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const rows = await ctx.db
      .query('mailCorpusMessages')
      .withIndex('by_account_message', (q) =>
        q.eq('accountId', args.accountId).eq('providerMessageId', args.providerMessageId),
      )
      .take(5);
    const row = rows.find((candidate) => candidate.userId === args.userId);
    if (!row) return null;
    const body = isLegacyCorpusMessage(row)
      ? null
      : await readMessageBody(ctx, args.userId, args.accountId, args.providerMessageId);
    return projectCorpusMessage(row, body);
  },
});

function projectCorpusMessage(row: any, body?: { textBody?: string; htmlBody?: string } | null) {
  const resolved = resolvedBody(row, body);
  return {
    _id: row.providerMessageId,
    threadId: row.providerThreadId,
    account: row.accountId,
    subject: row.subject || '(no subject)',
    from: row.from || '',
    to: row.to || '',
    cc: row.cc || '',
    bcc: row.bcc || '',
    date: row.receivedAt || 0,
    snippet: row.snippet || '',
    textBody: resolved.textBody,
    htmlBody: resolved.htmlBody,
    labels: row.labels || [],
    unread: Boolean(row.unread),
    starred: Boolean(row.starred),
    attachments: row.attachments || [],
    headers: row.headers || {},
    cachedAt: row.updatedAt || row.receivedAt || 0,
  };
}

// The characters of body text that search results and previews carry.
const SEARCH_BODY_CHARS = 1_600;

// A message for search results and timelines: the small fields only. A
// document from before the body split drops its inline body here, so a
// result is small even before the migration ends; `textBody` is a short
// excerpt for the preview fallback.
function searchResultMessage(row: any) {
  const { htmlBody: _html, textBody: _text, ...small } = row;
  const excerpt = storedBodyExcerpt(row, SEARCH_BODY_CHARS);
  return { ...small, textBody: excerpt || undefined };
}

// One thread row in client shape. Light corpus-first identity lookup for
// tools that act on a thread the UI is showing (quick-fix corrections etc.);
// the KV thread cache only ever held provider-transport reads, so corpus rows
// were invisible to it.
export const getCorpusThread = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    providerThreadId: v.string(),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const row = await ctx.db
      .query('mailCorpusThreads')
      .withIndex('by_user_account_thread', (q) =>
        q
          .eq('userId', args.userId)
          .eq('accountId', args.accountId)
          .eq('providerThreadId', args.providerThreadId),
      )
      .unique();
    return row ? normalizeCorpusThread(row) : null;
  },
});

// Recent threads with stored verdicts, projected small, read without
// scanning message rows.
export const listRecentCorpusThreads = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.optional(v.string()),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const limit = clampLimit(args.limit, 200, 1000);
    const rows = args.accountId
      ? await ctx.db
          .query('mailCorpusThreads')
          .withIndex('by_user_account_updated', (q) =>
            q.eq('userId', args.userId).eq('accountId', args.accountId as string),
          )
          .order('desc')
          .take(limit)
      : await ctx.db
          .query('mailCorpusThreads')
          .withIndex('by_user_lastDate', (q) => q.eq('userId', args.userId))
          .order('desc')
          .take(limit);
    return rows.map((row) => ({
      _id: row.providerThreadId,
      account: row.accountId,
      subject: row.subject || '(no subject)',
      fromAddress: row.fromAddress || '',
      lastDate: row.lastDate || 0,
      snippet: truncateText(row.snippet || '', 200),
      labels: row.labels || [],
      unread: Boolean(row.unread),
      starred: Boolean(row.starred),
      smartCategory: row.smartCategory || undefined,
      cachedAt: row.updatedAt || row.lastDate || 0,
    }));
  },
});

// Cursor-paged variant of listRecentCorpusThreads for the mobile v1 typed
// read path. Both branches cursor on lastDate (by_user_account_updated's
// third index column is lastDate despite the name), so one opaque numeric
// cursor works for account-scoped and unified listings alike.
export const pageRecentCorpusThreads = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.optional(v.string()),
    limit: v.optional(v.number()),
    before: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const limit = clampLimit(args.limit, 50, 100);
    const before = Number.isFinite(args.before) ? Number(args.before) : undefined;
    const rows = args.accountId
      ? await ctx.db
          .query('mailCorpusThreads')
          .withIndex('by_user_account_updated', (q) => {
            const eq = q.eq('userId', args.userId).eq('accountId', args.accountId as string);
            return before === undefined ? eq : eq.lt('lastDate', before);
          })
          .order('desc')
          .take(limit + 1)
      : await ctx.db
          .query('mailCorpusThreads')
          .withIndex('by_user_lastDate', (q) => {
            const eq = q.eq('userId', args.userId);
            return before === undefined ? eq : eq.lt('lastDate', before);
          })
          .order('desc')
          .take(limit + 1);
    const dateOf = (row: any) => Number(row.lastDate ?? 0);
    // PAGE-1: a page that ends inside a group of same-second threads takes
    // the whole group, so the `lt` watermark on the next page skips nothing.
    let candidates = rows;
    if (pageEndsInTie(rows, limit, dateOf)) {
      const boundary = dateOf(rows[limit - 1]);
      const byTime = (range: (q: any) => any, take?: number) => {
        const ordered = (
          args.accountId
            ? ctx.db
                .query('mailCorpusThreads')
                .withIndex('by_user_account_updated', (q) =>
                  range(q.eq('userId', args.userId).eq('accountId', args.accountId as string)),
                )
            : ctx.db
                .query('mailCorpusThreads')
                .withIndex('by_user_lastDate', (q) => range(q.eq('userId', args.userId)))
        ).order('desc');
        return take === undefined ? ordered.collect() : ordered.take(take);
      };
      // The WHOLE group: a capped group with `lt` on the next page would skip
      // the rest. A group past the Convex read limit fails the query instead.
      const group = await byTime((q) => q.eq('lastDate', boundary));
      // One older row tells the helper whether another page exists.
      const older = await byTime((q) => q.lt('lastDate', boundary), 1);
      candidates = [...rows.filter((row) => dateOf(row) > boundary), ...group, ...older];
    }
    // A row without a usable lastDate cannot anchor a `lt` watermark; the
    // helper reports that page as the last one.
    const { page, nextBefore } = pageThroughTies(candidates, limit, dateOf);
    return { items: page.map(normalizeCorpusThread), nextBefore };
  },
});

// The goal mail watch (app/api/cron/step-watch) reads the threads newer than
// its mark, oldest first, so each pass moves the mark forward even after a
// burst of mail. A page never ends inside a group of threads with the same
// time: it grows to hold the WHOLE group, so `after` on the next page skips
// nothing. The group read has no count cap on purpose: a group past the
// Convex read limit fails the query, and the watch tries again, instead of a
// silent skip.
export const pageCorpusThreadsAfter = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    after: v.number(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const limit = clampLimit(args.limit, 50, 100);
    const dateOf = (row: any) => Number(row.lastDate ?? 0);
    const rows = await ctx.db
      .query('mailCorpusThreads')
      .withIndex('by_user_lastDate', (q) => q.eq('userId', args.userId).gt('lastDate', args.after))
      .order('asc')
      .take(limit + 1);
    if (rows.length <= limit) {
      const last = rows.at(-1);
      return {
        items: rows.map(normalizeCorpusThread),
        lastDate: last ? dateOf(last) : args.after,
        more: false,
      };
    }
    const boundary = dateOf(rows[limit - 1]);
    let page = rows.slice(0, limit);
    if (dateOf(rows[limit]) === boundary) {
      const group = await ctx.db
        .query('mailCorpusThreads')
        .withIndex('by_user_lastDate', (q) => q.eq('userId', args.userId).eq('lastDate', boundary))
        .collect();
      page = [...rows.filter((row) => dateOf(row) < boundary), ...group];
    }
    return { items: page.map(normalizeCorpusThread), lastDate: boundary, more: true };
  },
});

function yearMonth(ts: unknown) {
  const value = Number(ts);
  const date = new Date(Number.isFinite(value) && value > 0 ? value : now());
  return `${date.getUTCFullYear()}-${String(date.getUTCMonth() + 1).padStart(2, '0')}`;
}

function clampLimit(value: unknown, fallback: number, max: number) {
  const parsed = Math.floor(Number(value));
  if (!Number.isFinite(parsed) || parsed <= 0) return fallback;
  return Math.min(parsed, max);
}

function applyReceivedAtBounds(builder: any, args: any) {
  let next = builder;
  if (Number.isFinite(args.after)) next = next.gte('receivedAt', args.after);
  if (Number.isFinite(args.before)) next = next.lte('receivedAt', args.before);
  return next;
}

function withinReceivedAtBounds(row: any, args: any) {
  if (Number.isFinite(args.after) && row.receivedAt < args.after) return false;
  if (Number.isFinite(args.before) && row.receivedAt > args.before) return false;
  return true;
}

// ---- Snooze (MUT-1) -------------------------------------------------------
// The app moves the thread at the provider; these rows only remember when to
// move it back. One active row per thread: a new snooze replaces the old.

const SNOOZE_MAX_ATTEMPTS = 5;

async function activeSnoozes(ctx: any, userId: string, accountId: string, threadId: string) {
  const rows = await ctx.db
    .query('mailSnoozes')
    .withIndex('by_user_account_thread', (q: any) =>
      q.eq('userId', userId).eq('accountId', accountId).eq('threadId', threadId),
    )
    .collect();
  return rows.filter((row: any) => row.status === 'active');
}

export const createSnooze = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    threadId: v.string(),
    messageId: v.optional(v.string()),
    untilTs: v.number(),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const ts = now();
    for (const row of await activeSnoozes(ctx, args.userId, args.accountId, args.threadId)) {
      await ctx.db.patch(row._id, { status: 'cancelled', updatedAt: ts });
    }
    const id = await ctx.db.insert('mailSnoozes', {
      userId: args.userId,
      accountId: args.accountId,
      threadId: args.threadId,
      messageId: args.messageId,
      untilTs: args.untilTs,
      status: 'active',
      createdAt: ts,
      updatedAt: ts,
    });
    return { id };
  },
});

// Cancels the active snooze for a thread, or for the thread that holds the
// given message. Returns the thread ids it cancelled.
export const cancelSnooze = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    threadId: v.optional(v.string()),
    messageId: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    let rows: any[] = [];
    if (args.threadId) {
      rows = await activeSnoozes(ctx, args.userId, args.accountId, args.threadId);
    } else if (args.messageId) {
      const active = await ctx.db
        .query('mailSnoozes')
        .withIndex('by_status_until', (q) => q.eq('status', 'active'))
        .take(1000);
      rows = active.filter(
        (row) =>
          row.userId === args.userId && row.accountId === args.accountId && row.messageId === args.messageId,
      );
    }
    const ts = now();
    for (const row of rows) await ctx.db.patch(row._id, { status: 'cancelled', updatedAt: ts });
    return { threadIds: rows.map((row) => row.threadId) };
  },
});

// One user's active snoozes, newest first, each with its thread summary and
// mailbox address. A thread that is not in the corpus yet still shows, so the
// user can always see and cancel a snooze.
async function snoozedThreads(ctx: any, userId: string, limit: number) {
  const rows = await ctx.db
    .query('mailSnoozes')
    .withIndex('by_user_status_created', (q: any) => q.eq('userId', userId).eq('status', 'active'))
    .order('desc')
    .take(limit);
  const accounts = await ctx.db
    .query('connectedAccounts')
    .withIndex('by_user', (q: any) => q.eq('userId', userId))
    .collect();
  const emails = new Map(accounts.map((account: any) => [account.accountId, account.email]));
  return await Promise.all(
    rows.map(async (row: any) => {
      const thread = await ctx.db
        .query('mailCorpusThreads')
        .withIndex('by_user_account_thread', (q: any) =>
          q.eq('userId', userId).eq('accountId', row.accountId).eq('providerThreadId', row.threadId),
        )
        .first();
      return {
        id: String(row._id),
        account: row.accountId,
        accountEmail: emails.get(row.accountId) || null,
        threadId: row.threadId,
        messageId: row.messageId || null,
        untilTs: row.untilTs,
        snoozedAt: row.createdAt,
        subject: thread?.subject || '(no subject)',
        fromAddress: thread?.fromAddress || '',
        snippet: truncateText(String(thread?.snippet || ''), 200),
        lastDate: thread?.lastDate ?? null,
      };
    }),
  );
}

/** The web Snoozed list: a live query for the signed-in user. */
export const listSnoozedThreads = query({
  args: { limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    const identity = await ctx.auth.getUserIdentity();
    if (!identity?.subject) throw new Error('Not authenticated');
    return { items: await snoozedThreads(ctx, identity.subject, clampLimit(args.limit, 100, 200)) };
  },
});

/** The same list for the server tool layer (list_snoozed). */
export const listSnoozedThreadsInternal = query({
  args: { internalSecret: v.optional(v.string()), userId: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    return { items: await snoozedThreads(ctx, args.userId, clampLimit(args.limit, 100, 200)) };
  },
});

export const listDueSnoozes = query({
  args: { internalSecret: v.optional(v.string()), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const rows = await ctx.db
      .query('mailSnoozes')
      .withIndex('by_status_until', (q) => q.eq('status', 'active').lte('untilTs', now()))
      .take(clampLimit(args.limit, 50, 200));
    return rows.map((row) => ({
      id: row._id,
      userId: row.userId,
      accountId: row.accountId,
      threadId: row.threadId,
      untilTs: row.untilTs,
      attempts: row.attempts ?? 0,
    }));
  },
});

export const settleSnooze = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    id: v.id('mailSnoozes'),
    ok: v.boolean(),
    error: v.optional(v.string()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const row = await ctx.db.get(args.id);
    if (!row || row.status !== 'active') return { ok: false };
    const ts = now();
    if (args.ok) {
      await ctx.db.patch(row._id, { status: 'restored', error: undefined, updatedAt: ts });
      return { ok: true, status: 'restored' };
    }
    const attempts = (row.attempts ?? 0) + 1;
    const status = attempts >= SNOOZE_MAX_ATTEMPTS ? 'failed' : 'active';
    await ctx.db.patch(row._id, { status, attempts, error: truncateText(args.error, 300), updatedAt: ts });
    return { ok: true, status };
  },
});

export const hasDueSnoozes = internalQuery({
  args: {},
  handler: async (ctx) => {
    const row = await ctx.db
      .query('mailSnoozes')
      .withIndex('by_status_until', (q) => q.eq('status', 'active').lte('untilTs', now()))
      .first();
    return Boolean(row);
  },
});

// Wakes due snoozes. The app owns Nylas, so this asks it to move the threads
// back; it posts only when a snooze is due.
export const snoozeTick = internalAction({
  args: {},
  handler: async (ctx) => {
    const due = await ctx.runQuery(internal.mailCorpus.hasDueSnoozes, {});
    if (!due) return;
    const appUrl = (process.env.LAB86_MAIL_PUBLIC_URL || '').replace(/\/$/, '');
    const secret = process.env.LAB86_CONVEX_INTERNAL_SECRET || '';
    if (!appUrl || !secret) {
      console.error('[mail-snooze cron] missing LAB86_MAIL_PUBLIC_URL or LAB86_CONVEX_INTERNAL_SECRET');
      return;
    }
    await fanOutInternalPost(`${appUrl}/api/cron/mail-snooze`, secret, [{}], { label: 'mail-snooze cron' });
  },
});

// ---------------------------------------------------------------------------
// Unsubscribe and sender cleanup (FEATURES item 13), voice profile (item 16).
// ---------------------------------------------------------------------------

/**
 * Stores the list headers of one message after the app fetched them from the
 * provider for an unsubscribe. Webhook payloads carry no headers, so the
 * first unsubscribe for a sender reads them once and keeps them.
 */
export const setMessageListHeaders = mutation({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    accountId: v.string(),
    providerMessageId: v.string(),
    headers: v.record(v.string(), v.string()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const rows = await ctx.db
      .query('mailCorpusMessages')
      .withIndex('by_account_message', (q) =>
        q.eq('accountId', args.accountId).eq('providerMessageId', args.providerMessageId),
      )
      .take(5);
    const row = rows.find((candidate) => candidate.userId === args.userId);
    if (!row) return { stored: false };
    const headers = keptMessageHeaders({ ...(row.headers || {}), ...args.headers }) || {};
    await ctx.db.patch(row._id, { headers, updatedAt: now() });
    return { stored: true };
  },
});

// Recency window for sender cleanup and block. Matches the reclassify window
// in convex/smart.ts: it covers everything a paged inbox shows.
const SENDER_SCAN_LIMIT = 1500;

async function selfEmails(ctx: any, userId: string) {
  const accounts = await ctx.db
    .query('connectedAccounts')
    .withIndex('by_user', (q: any) => q.eq('userId', userId))
    .collect();
  return accounts.map((account: any) => String(account.email || '').toLowerCase()).filter(Boolean);
}

/** The low-value senders of the recent mailbox, ranked (see lib/mail/sender-cleanup). */
export const senderCleanupCandidates = query({
  args: { internalSecret: v.optional(v.string()), userId: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const rows = await ctx.db
      .query('mailCorpusThreads')
      .withIndex('by_user_lastDate', (q) => q.eq('userId', args.userId))
      .order('desc')
      .take(SENDER_SCAN_LIMIT);
    const senders = rankSendersForCleanup(
      rows.map((row) => ({
        accountId: row.accountId,
        providerThreadId: row.providerThreadId,
        fromAddress: row.fromAddress,
        subject: row.subject,
        lastDate: row.lastDate,
        unread: row.unread,
        labels: row.labels,
        smartPrimary: row.smartPrimary,
        jev: row.jev ? { purpose: row.jev.purpose } : null,
      })),
      { selfEmails: await selfEmails(ctx, args.userId), limit: clampLimit(args.limit, 40, 100) },
    );
    return { senders, scanned: rows.length };
  },
});

/** Recent inbox threads from one sender address, for block sender. */
export const inboxThreadsFromSender = query({
  args: {
    internalSecret: v.optional(v.string()),
    userId: v.string(),
    sender: v.string(),
    limit: v.optional(v.number()),
  },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const sender = args.sender.trim().toLowerCase();
    const limit = clampLimit(args.limit, 100, 200);
    const rows = await ctx.db
      .query('mailCorpusThreads')
      .withIndex('by_user_lastDate', (q) => q.eq('userId', args.userId))
      .order('desc')
      .take(SENDER_SCAN_LIMIT);
    const out: Array<{ accountId: string; threadId: string; subject: string }> = [];
    for (const row of rows) {
      if (out.length >= limit) break;
      if (!(row.labels || []).includes('INBOX')) continue;
      if (emailFromHeader(row.fromAddress) !== sender) continue;
      out.push({ accountId: row.accountId, threadId: row.providerThreadId, subject: row.subject });
    }
    return { threads: out };
  },
});

/**
 * The user's recent sent messages, newest first, for the voice profile. A
 * sent message is one from a connected mailbox address, which works for every
 * provider (Gmail SENT labels and Outlook folder ids differ).
 */
export const recentSentMessages = query({
  args: { internalSecret: v.optional(v.string()), userId: v.string(), limit: v.optional(v.number()) },
  handler: async (ctx, args) => {
    requireInternalSecret(args.internalSecret);
    const own = new Set(await selfEmails(ctx, args.userId));
    const limit = clampLimit(args.limit, 50, 50);
    if (!own.size) return { messages: [] };
    const rows = await ctx.db
      .query('mailCorpusMessages')
      .withIndex('by_user_received', (q) => q.eq('userId', args.userId))
      .order('desc')
      .take(800);
    const messages = [];
    for (const row of rows) {
      if (messages.length >= limit) break;
      if (!own.has(emailFromHeader(row.from) || '')) continue;
      messages.push({
        subject: row.subject,
        to: row.to,
        receivedAt: row.receivedAt,
        textBody: truncateText(storedBodyText(row) || row.snippet || '', 4000),
      });
    }
    return { messages };
  },
});
