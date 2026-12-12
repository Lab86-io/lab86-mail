import { paginationOptsValidator } from 'convex/server';
import { ConvexError, v } from 'convex/values';
import {
  isReplyCandidate,
  mailAddresses,
  type ReplyMessage,
  type ReplyWatch,
} from '../lib/albatross/reply-watch';
import { isTerminalWork, workLifecycle } from '../lib/albatross/work-lifecycle';
import { storedBodyText } from '../lib/mail/corpus-body';
import { truncateText } from '../lib/shared/text';
import { internal } from './_generated/api';
import type { MutationCtx, QueryCtx } from './_generated/server';
import { mutation, query } from './_generated/server';
import { enqueueReplyNotice } from './albatrossNotifications';
import { now, requireInternalSecret } from './lib';
import { scheduleNarrativeSource } from './narrative';

const callerArgs = { internalSecret: v.optional(v.string()), userId: v.optional(v.string()) };
async function caller(ctx: QueryCtx | MutationCtx, args: { internalSecret?: string; userId?: string }) {
  if (args.internalSecret !== undefined) {
    requireInternalSecret(args.internalSecret);
    if (!args.userId) throw new ConvexError('Sign in to update this Albatross.');
    return args.userId;
  }
  const identity = await ctx.auth.getUserIdentity();
  if (!identity?.subject) throw new ConvexError('Sign in to update this Albatross.');
  return identity.subject;
}

async function ownedWork(ctx: QueryCtx | MutationCtx, userId: string, rawId: string) {
  const id = ctx.db.normalizeId('albatrossIntents', rawId);
  const work = id ? await ctx.db.get(id) : null;
  if (!work || work.userId !== userId)
    throw new ConvexError('Albatross not found. Refresh its context and try again.');
  return work;
}

async function resolveWatchSource(
  ctx: MutationCtx,
  userId: string,
  request: {
    accountId: string;
    threadId: string;
    requirement: string;
    senderEmail?: string;
  },
) {
  const accounts = await ctx.db
    .query('connectedAccounts')
    .withIndex('by_user', (q) => q.eq('userId', userId))
    .collect();
  const account = accounts.find((row) => row.accountId === request.accountId && row.status === 'connected');
  if (!account) throw new ConvexError('Choose a connected mail account for the reply watch.');
  const thread = await ctx.db
    .query('mailCorpusThreads')
    .withIndex('by_user_account_thread', (q) =>
      q.eq('userId', userId).eq('accountId', request.accountId).eq('providerThreadId', request.threadId),
    )
    .unique();
  if (!thread)
    throw new ConvexError('Find the sent email first, then use its account and thread for the reply watch.');
  const self = accounts.flatMap((row) => mailAddresses(row.email));
  const messages = await ctx.db
    .query('mailCorpusMessages')
    .withIndex('by_user_account_thread_received', (q) =>
      q.eq('userId', userId).eq('accountId', request.accountId).eq('providerThreadId', request.threadId),
    )
    .order('desc')
    .take(100);
  const sent = messages.find(
    (message) =>
      mailAddresses(message.from).some((email) => self.includes(email)) &&
      !message.labels.some((label) => /^drafts?$/i.test(label)),
  );
  const recipients = sent
    ? mailAddresses(`${sent.to},${sent.cc || ''}`).filter((email) => !self.includes(email))
    : [];
  const senderEmails = request.senderEmail
    ? mailAddresses(request.senderEmail).filter((email) => !self.includes(email))
    : recipients;
  if (!sent && !request.senderEmail) throw new ConvexError('Choose a conversation where you sent a message.');
  if (!senderEmails.length)
    throw new ConvexError('Specify the email address of the person whose reply you are waiting for.');
  const requirement = truncateText(request.requirement.trim(), 600);
  if (!requirement) throw new ConvexError('Describe which reply will let this Albatross move forward.');
  return { senderEmails, requirement, sent, thread };
}

const FOLLOW_UP_PREFIX = 'mail-follow-up:';

export async function watchesPaused(ctx: QueryCtx | MutationCtx, userId: string) {
  const settings = await ctx.db
    .query('userDocs')
    .withIndex('by_user_kind_key', (q) =>
      q.eq('userId', userId).eq('kind', 'standingOrders').eq('key', 'default'),
    )
    .unique();
  return settings?.doc?.paused?.watches === true;
}

// Incremental imports can contain multiple messages for a thread, or several
// deliveries of the same message. A single delayed wake reads committed mail.
// The regular conductor covers backfill, overflow and unsuccessful wakes.
export async function queueIncomingReplies(
  ctx: MutationCtx,
  userId: string,
  accountId: string,
  messages: Omit<ReplyMessage, 'accountId'>[],
  ts: number,
) {
  const threads = new Map<string, ReplyMessage[]>();
  for (const message of messages) {
    const rows = threads.get(message.providerThreadId) ?? [];
    rows.push({ ...message, accountId });
    threads.set(message.providerThreadId, rows);
  }
  let queued = 0;
  for (const [threadId, incoming] of threads) {
    const works = await ctx.db
      .query('albatrossIntents')
      .withIndex('by_user_reply_thread', (q) =>
        q.eq('userId', userId).eq('replyWatch.accountId', accountId).eq('replyWatch.threadId', threadId),
      )
      .order('desc')
      .take(8);
    for (const work of works) {
      const watch = work.replyWatch;
      if (
        !watch?.threadOnly ||
        !work.mailWatchAt ||
        work.workState !== 'waiting' ||
        (work.replyCheckQueuedAt !== undefined && ts - work.replyCheckQueuedAt < 120_000) ||
        !incoming.some((message) => isReplyCandidate(watch, message, []))
      )
        continue;
      if (!queued && (await watchesPaused(ctx, userId))) return;
      await ctx.db.patch(work._id, { replyCheckQueuedAt: ts });
      await ctx.scheduler.runAfter(4_000, internal.albatrossWorkV2.mailWatchTick, {
        reply: { workId: work._id, queuedAt: ts },
      });
      if (++queued >= 16) return;
    }
  }
}

// A follow-up is a Work in its own right. Its stable identity comes from the
// sent message, so retries and concurrent clients cannot arm duplicate watches.
export const followUp = mutation({
  args: {
    ...callerArgs,
    accountId: v.string(),
    threadId: v.string(),
    requirement: v.string(),
    areaId: v.optional(v.id('areas')),
  },
  handler: async (ctx, args) => {
    const userId = await caller(ctx, args);
    if (await watchesPaused(ctx, userId))
      throw new ConvexError('Mail watches are paused in Standing orders.');
    const { senderEmails, requirement, sent, thread } = await resolveWatchSource(ctx, userId, args);
    if (!sent || thread.labels.some((label) => /^(trash|spam|junk)$/i.test(label)))
      throw new ConvexError('Select a conversation with a sent message first.');
    if (args.areaId) {
      const area = await ctx.db.get(args.areaId);
      const links = await ctx.db
        .query('areaArtifactLinks')
        .withIndex('by_user_account_artifact', (q) =>
          q
            .eq('userId', userId)
            .eq('accountId', thread.accountId)
            .eq('artifactKind', 'mailThread')
            .eq('artifactId', thread.providerThreadId),
        )
        .collect();
      if (
        !area ||
        area.userId !== userId ||
        area.status !== 'active' ||
        !links.some((link) => link.areaId === area._id && link.status !== 'rejected')
      )
        throw new ConvexError('The conversation is no longer in this Area.');
    }
    const externalId = FOLLOW_UP_PREFIX + sent._id;
    const prior = await ctx.db
      .query('albatrossIntents')
      .withIndex('by_user_external', (q) => q.eq('userId', userId).eq('externalId', externalId))
      .unique();
    if (prior && !isTerminalWork(prior)) {
      if (prior.workState !== 'waiting' || !prior.replyWatch)
        throw new ConvexError(
          'A follow-up already exists. Check the existing Albatross before starting another.',
        );
      return {
        workId: String(prior._id),
        created: false,
        requirement: prior.replyWatch.requirement,
        ...(args.areaId && args.areaId !== prior.primaryAreaId ? { outsideArea: true } : {}),
      };
    }
    const ts = now();
    // A stopped follow-up stays in history. Release its identity on explicit restart.
    if (prior) await ctx.db.patch(prior._id, { externalId: undefined });
    const workId = await ctx.db.insert('albatrossIntents', {
      userId,
      externalId,
      title: truncateText(`Waiting for a reply · ${thread.subject || 'No subject'}`, 180),
      rawText: requirement,
      source: 'chat',
      status: 'ready',
      shape: 'monitor',
      areaId: args.areaId,
      primaryAreaId: args.areaId,
      workState: 'waiting',
      agentState: 'idle',
      lastUserTouchAt: ts,
      mailWatchAt: ts,
      replyWatch: {
        id: `${externalId}:${ts}`,
        accountId: thread.accountId,
        threadId: thread.providerThreadId,
        threadOnly: true,
        senderEmails,
        requirement,
        after: Math.max(ts, sent.receivedAt),
        startedAt: ts,
      },
      createdAt: ts,
      updatedAt: ts,
    });
    await ctx.db.patch(workId, { conversationId: `work_${workId}` });
    await ctx.db.insert('albatrossEvidence', {
      userId,
      targetKind: 'work',
      targetId: workId,
      sourceKind: 'mail_thread',
      sourceId: thread.providerThreadId,
      accountId: thread.accountId,
      title: thread.subject || 'Sent mail',
      claim: requirement,
      summary: truncateText(sent.snippet, 600),
      trust: 'observed',
      weight: 1,
      confidence: 1,
      occurredAt: sent.receivedAt,
      dedupeKey: `sent:${workId}`,
      searchText: requirement,
      createdAt: ts,
      updatedAt: ts,
    });
    return { workId: String(workId), created: true, requirement };
  },
});

export const stopFollowUp = mutation({
  args: { ...callerArgs, workId: v.string(), areaId: v.optional(v.id('areas')) },
  handler: async (ctx, args) => {
    const work = await ownedWork(ctx, await caller(ctx, args), args.workId);
    if (
      (args.areaId && args.areaId !== work.primaryAreaId) ||
      !work.externalId?.startsWith(FOLLOW_UP_PREFIX) ||
      work.workState !== 'waiting' ||
      !work.replyWatch
    )
      throw new ConvexError('This follow-up is no longer waiting.');
    await ctx.db.patch(work._id, {
      status: 'archived',
      workState: 'archived',
      replyWatch: undefined,
      replyCheckQueuedAt: undefined,
      mailWatchAt: undefined,
      mailWatchClaimedAt: undefined,
      updatedAt: now(),
    });
    return { stopped: true };
  },
});

export const followUps = query({
  args: { ...callerArgs, areaId: v.optional(v.id('areas')), includeReplies: v.optional(v.boolean()) },
  handler: async (ctx, args) => {
    const userId = await caller(ctx, args);
    const rows = await ctx.db
      .query('albatrossIntents')
      .withIndex('by_user_work_state', (q) => q.eq('userId', userId).eq('workState', 'waiting'))
      .order('desc')
      // Match standalone sent-message watches before applying the display cap.
      .filter((q) =>
        q.and(
          q.gte(q.field('externalId'), FOLLOW_UP_PREFIX),
          q.lt(q.field('externalId'), `${FOLLOW_UP_PREFIX}\uffff`),
          q.neq(q.field('replyWatch'), undefined),
          ...(args.areaId ? [q.eq(q.field('primaryAreaId'), args.areaId)] : []),
        ),
      )
      .take(200);
    const received = args.includeReplies
      ? await ctx.db
          .query('albatrossIntents')
          .withIndex('by_user_reply_received', (q) => q.eq('userId', userId).gt('replyReceivedAt', 0))
          .order('desc')
          .filter((q) =>
            q.and(
              q.gte(q.field('externalId'), FOLLOW_UP_PREFIX),
              q.lt(q.field('externalId'), `${FOLLOW_UP_PREFIX}\uffff`),
              q.neq(q.field('replyArrived'), undefined),
              q.eq(q.field('workState'), 'active'),
              ...(args.areaId ? [q.eq(q.field('primaryAreaId'), args.areaId)] : []),
            ),
          )
          .take(30)
      : [];
    return {
      ...(args.includeReplies
        ? {
            replies: received.flatMap((row) =>
              row.replyArrived
                ? [
                    {
                      workId: String(row._id),
                      ...row.replyArrived,
                      receivedAt: row.replyReceivedAt,
                    },
                  ]
                : [],
            ),
          }
        : {}),
      paused: await watchesPaused(ctx, userId),
      items: rows.flatMap((row) =>
        row.replyWatch
          ? [
              {
                workId: String(row._id),
                accountId: row.replyWatch.accountId,
                threadId: row.replyWatch.threadId,
                title: row.title,
                requirement: row.replyWatch.requirement,
                startedAt: row.replyWatch.startedAt,
              },
            ]
          : [],
      ),
    };
  },
});

/** A user report is progress, not outcome proof. Saving it never runs completion logic. */
export const recordProgress = mutation({
  args: {
    ...callerArgs,
    workId: v.string(),
    claim: v.string(),
    detail: v.optional(v.string()),
    limits: v.optional(v.string()),
    sourceId: v.string(),
    waitingForReply: v.optional(
      v.object({
        accountId: v.string(),
        threadId: v.string(),
        requirement: v.string(),
        senderEmail: v.optional(v.string()),
      }),
    ),
  },
  handler: async (ctx, args) => {
    const userId = await caller(ctx, args);
    const work = await ownedWork(ctx, userId, args.workId);
    if (isTerminalWork(work))
      throw new ConvexError('This Albatross is closed. Reopen it before recording progress.');
    const claim = truncateText(args.claim.trim(), 2_000);
    if (!claim) throw new ConvexError('Describe the progress to save.');
    const ts = now();
    let replyWatch: ReplyWatch | undefined;
    if (args.waitingForReply) {
      const request = args.waitingForReply;
      const { senderEmails, requirement, sent } = await resolveWatchSource(ctx, userId, request);
      const sameWatch =
        work.replyWatch &&
        work.workState === 'waiting' &&
        work.replyWatch.accountId === request.accountId &&
        work.replyWatch.threadId === request.threadId &&
        work.replyWatch.requirement === requirement &&
        work.replyWatch.senderEmails.join(',') === senderEmails.join(',');
      replyWatch = sameWatch
        ? work.replyWatch
        : {
            id: `${args.sourceId}:${ts}:${Math.random().toString(36).slice(2)}`,
            accountId: request.accountId,
            threadId: request.threadId,
            senderEmails,
            requirement,
            after: sent?.receivedAt ?? ts,
            startedAt: ts,
          };
    }
    const dedupeKey = `progress:${work._id}:${args.sourceId}`;
    const existing = await ctx.db
      .query('albatrossEvidence')
      .withIndex('by_user_dedupe', (q) => q.eq('userId', userId).eq('dedupeKey', dedupeKey))
      .first();
    if (!existing)
      await ctx.db.insert('albatrossEvidence', {
        userId,
        targetKind: 'work',
        targetId: String(work._id),
        sourceKind: 'chat',
        sourceId: args.sourceId,
        title: 'Progress reported in Albatross chat',
        claim,
        summary: truncateText(args.detail || claim, 2_000),
        limits: truncateText(
          args.limits || 'User-confirmed partial progress; not proof of the entire outcome.',
          600,
        ),
        trust: 'confirmed',
        weight: 1,
        confidence: 1,
        occurredAt: ts,
        dedupeKey,
        searchText: claim,
        createdAt: ts,
        updatedAt: ts,
      });
    await ctx.db.patch(work._id, {
      lastEvidenceAt: ts,
      lastUserTouchAt: ts,
      updatedAt: ts,
      ...(replyWatch
        ? {
            replyWatch,
            workState: 'waiting' as const,
            agentState: 'idle' as const,
            planError: undefined,
            mailWatchAt: ts,
            mailWatchClaimedAt: undefined,
            replyArrived: undefined,
            replyReceivedAt: undefined,
          }
        : {}),
    });
    await scheduleNarrativeSource(ctx, userId, 'albatrossIntents', String(work._id));
    return { state: replyWatch ? 'waiting' : workLifecycle(work), waitingForReply: replyWatch ?? null };
  },
});

async function waitingRows(ctx: QueryCtx | MutationCtx, userId: string, workId?: string) {
  const rows = workId
    ? [await ownedWork(ctx, userId, workId)]
    : await ctx.db
        .query('albatrossIntents')
        .withIndex('by_user_work_state', (q) => q.eq('userId', userId).eq('workState', 'waiting'))
        .collect();
  return rows.filter((row) => row.workState === 'waiting' && row.replyWatch);
}
function scanWatchKey(rows: Awaited<ReturnType<typeof waitingRows>>) {
  return JSON.stringify(
    rows.map((row) => [String(row._id), row.replyWatch!.id]).sort((a, b) => a[0].localeCompare(b[0])),
  );
}
async function scanRow(ctx: QueryCtx | MutationCtx, userId: string, workId?: string) {
  return ctx.db
    .query('userDocs')
    .withIndex('by_user_kind_key', (q) =>
      q
        .eq('userId', userId)
        .eq('kind', 'replyScan')
        .eq('key', workId || 'all'),
    )
    .unique();
}
export const waiting = query({
  args: { ...callerArgs, workId: v.optional(v.string()) },
  handler: async (ctx, args) => {
    const userId = await caller(ctx, args);
    if (await watchesPaused(ctx, userId))
      return { watches: [], selfEmails: [], scanCursor: null, watchKey: '' };
    const rows = await waitingRows(ctx, userId, args.workId);
    const watchKey = scanWatchKey(rows);
    const scan = await scanRow(ctx, userId, args.workId);
    const accounts = await ctx.db
      .query('connectedAccounts')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .collect();
    return {
      watchKey,
      scanCursor: scan?.doc?.watchKey === watchKey ? scan.doc.cursor : null,
      declined: scan?.doc?.watchKey === watchKey ? (scan.doc.declined ?? []) : [],
      selfEmails: accounts.flatMap((row) => mailAddresses(row.email)),
      watches: rows
        .filter(
          (row) =>
            row.workState === 'waiting' &&
            row.replyWatch &&
            accounts.some((a) => a.accountId === row.replyWatch?.accountId && a.status === 'connected'),
        )
        .map((row) => ({
          workId: String(row._id),
          title: row.title || row.rawText,
          watch: row.replyWatch!,
        })),
    };
  },
});

/** Keep bounded scans resumable; an older concurrent scan cannot rewind newer progress. */
export const checkpoint = mutation({
  args: {
    ...callerArgs,
    workId: v.optional(v.string()),
    watchKey: v.string(),
    declined: v.optional(v.array(v.string())),
    previousCursor: v.union(v.string(), v.null()),
    cursor: v.union(v.string(), v.null()),
  },
  handler: async (ctx, args) => {
    const userId = await caller(ctx, args);
    if (scanWatchKey(await waitingRows(ctx, userId, args.workId)) !== args.watchKey) return false;
    const row = await scanRow(ctx, userId, args.workId);
    const current = row?.doc?.watchKey === args.watchKey ? row.doc.cursor : null;
    if (current !== args.previousCursor) return false;
    const declined = args.declined?.slice(-64).filter((key) => key.length < 200);
    const doc = { watchKey: args.watchKey, cursor: args.cursor, ...(declined ? { declined } : {}) };
    if (row) await ctx.db.patch(row._id, { doc, updatedAt: now() });
    else
      await ctx.db.insert('userDocs', {
        userId,
        kind: 'replyScan',
        key: args.workId || 'all',
        doc,
        createdAt: now(),
        updatedAt: now(),
      });
    return true;
  },
});

/** Page the entire incoming interval, including read and archived mail; never just the top 40 threads. */
export const messages = query({
  args: {
    ...callerArgs,
    after: v.number(),
    thread: v.optional(v.object({ accountId: v.string(), threadId: v.string() })),
    paginationOpts: paginationOptsValidator,
  },
  handler: async (ctx, args) => {
    const userId = await caller(ctx, args);
    const thread = args.thread;
    const messages = ctx.db.query('mailCorpusMessages');
    const interval = thread
      ? messages.withIndex('by_user_account_thread_received', (q) =>
          q
            .eq('userId', userId)
            .eq('accountId', thread.accountId)
            .eq('providerThreadId', thread.threadId)
            .gt('receivedAt', args.after),
        )
      : messages.withIndex('by_user_received', (q) => q.eq('userId', userId).gt('receivedAt', args.after));
    const result = await interval.paginate({
      ...args.paginationOpts,
      numItems: Math.min(args.paginationOpts.numItems, 100),
      maximumBytesRead: 1_000_000,
    });
    return {
      ...result,
      page: result.page.map((row) => ({
        _id: row._id,
        updatedAt: row.updatedAt,
        accountId: row.accountId,
        providerThreadId: row.providerThreadId,
        from: row.from,
        receivedAt: row.receivedAt,
        subject: row.subject,
        snippet: row.snippet,
        labels: row.labels,
        headers: row.headers,
        // IO-1: the small document keeps the start of the body.
        textBody: truncateText(storedBodyText(row), 4_000),
      })),
    };
  },
});

/** Compare-and-set protects against a late scan overriding a pause, completion, or replacement watch. */
export const resume = mutation({
  args: {
    ...callerArgs,
    workId: v.string(),
    watchId: v.string(),
    messageId: v.id('mailCorpusMessages'),
    reason: v.string(),
  },
  handler: async (ctx, args) => {
    const userId = await caller(ctx, args);
    const work = await ownedWork(ctx, userId, args.workId);
    if (
      work.workState !== 'waiting' ||
      work.replyWatch?.id !== args.watchId ||
      (await watchesPaused(ctx, userId))
    )
      return { resumed: false };
    const message = await ctx.db.get(args.messageId);
    const accounts = await ctx.db
      .query('connectedAccounts')
      .withIndex('by_user', (q) => q.eq('userId', userId))
      .collect();
    if (!accounts.some((a) => a.accountId === work.replyWatch?.accountId && a.status === 'connected'))
      return { resumed: false };
    if (
      !message ||
      message.userId !== userId ||
      !isReplyCandidate(
        work.replyWatch,
        message,
        accounts.flatMap((row) => mailAddresses(row.email)),
      )
    ) {
      throw new ConvexError('The reply no longer matches this watch.');
    }
    const ts = now();
    const reason = truncateText(args.reason.trim(), 600) || 'The reply you were waiting for arrived.';
    await ctx.db.insert('albatrossEvidence', {
      userId,
      targetKind: 'work',
      targetId: String(work._id),
      sourceKind: 'mail_thread',
      sourceId: message.providerThreadId,
      accountId: message.accountId,
      title: message.subject || 'Reply received',
      claim: reason,
      summary: truncateText(message.snippet, 600),
      limits: 'This reply resumes the work; it does not complete the outcome.',
      trust: 'observed',
      weight: 1,
      confidence: 0.95,
      occurredAt: message.receivedAt,
      dedupeKey: `reply:${work._id}:${work.replyWatch.id}:${message._id}`,
      searchText: `${message.subject} ${reason}`,
      createdAt: ts,
      updatedAt: ts,
    });
    const standalone = work.externalId?.startsWith(FOLLOW_UP_PREFIX);
    await ctx.db.patch(work._id, {
      ...(standalone
        ? {
            title: truncateText(`Reply received · ${message.subject || message.from}`, 180),
            mailWatchAt: undefined,
          }
        : {}),
      replyWatch: undefined,
      replyCheckQueuedAt: undefined,
      workState: 'active',
      agentState: 'idle',
      planError: undefined,
      replyReceivedAt: ts,
      replyArrived: {
        accountId: message.accountId,
        threadId: message.providerThreadId,
        messageId: message.providerMessageId,
        from: message.from,
        subject: message.subject,
        reason,
      },
      horizon: { kind: 'now', by: work.horizon?.by, wokeAt: ts },
      lastEvidenceAt: ts,
      mailWatchClaimedAt: undefined,
      updatedAt: ts,
    });
    await scheduleNarrativeSource(ctx, userId, 'albatrossIntents', String(work._id));
    if (standalone) {
      const notificationId = await enqueueReplyNotice(ctx, {
        userId,
        workId: String(work._id),
        sender: message.from,
        body: reason,
        reply: {
          account: message.accountId,
          thread: message.providerThreadId,
          message: message.providerMessageId,
        },
        dedupeKey: `mail-follow-up:${work._id}:${message._id}`,
      });
      if (notificationId) return { resumed: true, notificationId };
    }
    return { resumed: true };
  },
});
