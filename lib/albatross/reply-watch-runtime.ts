import { api, convexMutation, convexQuery } from '../hosted/convex';
import { dispatchNativeNotification } from '../notifications/native-delivery';
import { evidenceSatisfies } from './evidence-gate';
import { isReplyCandidate, type ReplyMessage, type ReplyWatch } from './reply-watch';

interface Dependencies {
  convexQuery: typeof convexQuery;
  convexMutation: typeof convexMutation;
  evidenceSatisfies: typeof evidenceSatisfies;
  notify: (userId: string, notificationId: string) => Promise<unknown>;
}
const MAX_REPLY_SCAN_PAGES = 10;

/** Shared by scheduled watches and every brief, before the brief reads Work state. */
export async function checkWaitingReplies(
  input: { userId: string; workId?: string },
  deps: Dependencies = { convexQuery, convexMutation, evidenceSatisfies, notify: dispatchNativeNotification },
) {
  const state = await deps.convexQuery<{
    selfEmails: string[];
    watches: Array<{ workId: string; title: string; watch: ReplyWatch }>;
    watchKey?: string;
    scanCursor?: string | null;
    declined?: string[];
  }>(api.albatrossReplies.waiting, input);
  const pending = new Map(state.watches.map((row) => [row.workId, row]));
  const result = { watched: pending.size, resumed: 0, unavailable: false };
  if (!pending.size) return result;
  const after = Math.min(...state.watches.map((row) => row.watch.after));
  // Per-Work cron checks for a specific thread should never read the whole mailbox.
  const watch = input.workId && state.watches.length === 1 ? state.watches[0].watch : null;
  // A negative verdict is valid only for this watch and this version of
  // the message. A delayed body sync or an unavailable judge must be retried.
  const declined = new Set(state.declined);
  const startCursor = state.scanCursor || null;
  let cursor = startCursor;
  let pages = 0;
  do {
    const page: {
      page: Array<ReplyMessage & { _id: string; updatedAt?: number }>;
      isDone: boolean;
      continueCursor: string;
    } = await deps.convexQuery(api.albatrossReplies.messages, {
      userId: input.userId,
      after,
      ...(watch?.threadOnly ? { thread: { accountId: watch.accountId, threadId: watch.threadId } } : {}),
      paginationOpts: { cursor, numItems: 100 },
    });
    for (const message of page.page) {
      for (const row of pending.values()) {
        if (!isReplyCandidate(row.watch, message, state.selfEmails)) continue;
        const version = `${message._id}:${message.updatedAt}`;
        if (watch?.threadOnly && declined.has(version)) continue;
        const verdict = await deps.evidenceSatisfies({
          userId: input.userId,
          workTitle: row.title,
          requirement: `A substantive incoming reply from ${row.watch.senderEmails.join(', ')} that lets this work continue: ${row.watch.requirement}. Automatic acknowledgements, out-of-office messages, marketing, quoted old messages, and unrelated topics do not satisfy this.`,
          evidenceText: JSON.stringify({
            from: message.from,
            subject: message.subject,
            sameThread: message.providerThreadId === row.watch.threadId,
            body: message.textBody || message.snippet,
          }),
        });
        if (verdict.unavailable) {
          result.unavailable = true;
          continue;
        }
        if (!verdict.satisfies) {
          if (watch?.threadOnly) declined.add(version);
          continue;
        }
        const saved = await deps.convexMutation<{ resumed: boolean; notificationId?: string }>(
          api.albatrossReplies.resume,
          {
            userId: input.userId,
            workId: row.workId,
            watchId: row.watch.id,
            messageId: message._id,
            reason: verdict.reason,
          },
        );
        if (saved.resumed) {
          result.resumed += 1;
          // Delivery failure must not undo the committed reply or strand other watches.
          if (saved.notificationId) {
            try {
              await deps.notify(input.userId, saved.notificationId);
            } catch {
              console.warn('[mail follow-up] native delivery unavailable');
            }
          }
        }
        pending.delete(row.workId);
      }
    }
    // Retry this page if a model was unavailable, preserving unexamined obligations.
    if (result.unavailable) break;
    if (page.isDone || !pending.size) {
      cursor = null;
      break;
    }
    cursor = page.continueCursor;
    if (++pages >= MAX_REPLY_SCAN_PAGES) {
      result.unavailable = true;
      break;
    }
  } while (cursor);
  if (state.watchKey)
    await deps.convexMutation(api.albatrossReplies.checkpoint, {
      ...input,
      watchKey: state.watchKey,
      previousCursor: startCursor,
      ...(watch?.threadOnly ? { declined: [...declined].slice(-64) } : {}),
      cursor,
    });
  return result;
}
