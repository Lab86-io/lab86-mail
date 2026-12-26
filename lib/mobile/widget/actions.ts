import { z } from 'zod';
import { api, convexQuery } from '@/lib/hosted/convex';
import { MobileConflictError, MobileNotFoundError } from '@/lib/mobile/v1/http';
import { obligationActionDefaults } from '@/lib/obligations/action-deps';
import { NEWER_MAIL_TO_CLOSE, UNDO_WINDOW_MS } from '@/lib/obligations/contract';
import {
  type ObligationActionDependencies,
  ObligationApiError,
  runObligationAction,
} from '@/lib/obligations/service';
import { getTool } from '@/lib/tools';
import { invokeTool } from '@/lib/tools/registry';
import type { WidgetContext } from './session';

// The buttons of the Inbox widget. The widget token can do these three things
// and no others: close one reply item, archive one conversation, and undo one
// of the two. It cannot send, delete, or undo a different kind of change.

const id = z.string().trim().min(1).max(500);
/**
 * The widget names each archive before it sends it. When the answer does not
 * arrive, Undo can still find the change.
 */
const pressId = z.uuid();
export const widgetActionSchema = z.union([
  // `messageId` is the mail of the row. A widget of an older app does not send it.
  z.object({ action: z.literal('done'), obligationId: id, messageId: id.optional() }),
  z.object({ action: z.literal('archive'), accountId: id, threadId: id, pressId }),
  // `until` comes from the answer of Done, so Undo names that Done. A widget of an
  // older app does not send it. The widget sends each value as text.
  z.object({
    action: z.literal('undo'),
    obligationId: id,
    until: z.coerce.number().int().positive().optional(),
  }),
  z.object({ action: z.literal('undo'), pressId }),
]);

export interface WidgetActionResult {
  ok: true;
  /** What to send with `undo`, while there is something to undo. */
  undo?: { obligationId: string; until: number } | { pressId: string };
  /** How long Undo works, from now. */
  undoForMs?: number;
}

export interface WidgetActionDependencies {
  obligations: ObligationActionDependencies;
  invoke(
    name: 'archive_thread' | 'undo_operation',
    args: Record<string, unknown>,
    userId: string,
    batchId?: string,
  ): Promise<any>;
  /** The changes of one press, by its batch id. */
  operations(userId: string, batchId: string): Promise<Array<{ _id: string; tool?: string }>>;
}

/** Only the widget uses this batch id, so Undo cannot reach a change of the app. */
const batchOf = (press: string) => `inbox-widget:${press.toLowerCase()}`;

export const widgetActionDefaults: WidgetActionDependencies = {
  obligations: obligationActionDefaults,
  async invoke(name, args, userId, batchId) {
    const tool = getTool(name);
    if (!tool) throw new Error(`The widget needs the ${name} tool.`);
    return invokeTool(tool, args, {
      agent: 'user',
      account: typeof args.account === 'string' ? args.account : undefined,
      userId,
      ...(batchId ? { operationBatchId: batchId } : {}),
    });
  },
  operations: (userId, batchId) => convexQuery(api.operations.listRecent, { userId, batchId, limit: 5 }),
};

/** The widget cannot touch a reply that waits in the outbox, also when it was sent a moment ago. */
async function keepTheReply(): Promise<never> {
  throw new ObligationApiError('Open Albatross to undo the reply.', 409);
}

async function closeItem(
  context: WidgetContext,
  obligationId: string,
  action: 'done' | 'undo',
  deps: WidgetActionDependencies,
  /** What the row showed: the mail for Done, the end of the Undo window for Undo. */
  shown: { messageId?: string; until?: number } = {},
): Promise<WidgetActionResult> {
  const { userId } = context;
  const record = await deps.obligations.get(userId, obligationId);
  if (!record || record.obligation.source !== 'mail' || record.obligation.kind !== 'reply')
    throw new MobileNotFoundError('This item is not in the Inbox widget.');
  // Undo here reverses a Done and nothing else. Later and Not mine come from
  // the app, and an item that closed with a sent reply has an Undo that recalls
  // the reply. Those decisions belong in the app.
  const { undo } = record;
  if (
    action === 'undo' &&
    (record.obligation.state !== 'done' ||
      !undo ||
      undo.pendingId ||
      (shown.until !== undefined && shown.until !== undo.until))
  )
    throw new MobileConflictError('Open Albatross to undo this.');
  try {
    const result = await runObligationAction(
      { userId },
      obligationId,
      // The Undo names the Done that was checked here. A Later that comes in between stays.
      action === 'undo'
        ? { action, until: undo?.until }
        : { action, ...(shown.messageId ? { messageId: shown.messageId } : {}) },
      { ...deps.obligations, cancelSend: keepTheReply },
    );
    return action === 'done' && result.undoUntil
      ? { ok: true, undo: { obligationId, until: result.undoUntil }, undoForMs: UNDO_WINDOW_MS }
      : { ok: true };
  } catch (error) {
    if (!(error instanceof ObligationApiError)) throw error;
    if (error.status === 404) throw new MobileNotFoundError(error.message);
    if (error.status !== 409) throw error;
    // A second Done on a closed item changes nothing, so it is not a failure.
    // A newer mail is one: the row must come back with the new question.
    if (action === 'done' && error.message !== NEWER_MAIL_TO_CLOSE) return { ok: true };
    throw new MobileConflictError(error.message);
  }
}

export async function runWidgetAction(
  context: WidgetContext,
  body: unknown,
  deps: WidgetActionDependencies = widgetActionDefaults,
): Promise<WidgetActionResult> {
  const input = widgetActionSchema.parse(body);
  if (input.action === 'done') return closeItem(context, input.obligationId, 'done', deps, input);
  if (input.action === 'archive') {
    if (!context.accounts.some((account) => account.id === input.accountId))
      throw new MobileNotFoundError('This account is not connected.');
    const result = await deps.invoke(
      'archive_thread',
      { account: input.accountId, threadId: input.threadId },
      context.userId,
      batchOf(input.pressId),
    );
    // Mail that was archived before gives no operation, so there is nothing to undo.
    return result?.operationId
      ? { ok: true, undo: { pressId: input.pressId }, undoForMs: UNDO_WINDOW_MS }
      : { ok: true };
  }
  if ('obligationId' in input) return closeItem(context, input.obligationId, 'undo', deps, input);
  const made = (await deps.operations(context.userId, batchOf(input.pressId))).filter(
    (operation) => operation.tool === 'archive_thread',
  );
  if (!made.length) throw new MobileNotFoundError('The widget did not make this change.');
  for (const operation of made)
    await deps.invoke('undo_operation', { operationId: operation._id }, context.userId);
  return { ok: true };
}
