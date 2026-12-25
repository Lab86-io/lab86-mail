import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { api, convexQuery } from '@/lib/hosted/convex';
import { MobileConflictError, MobileNotFoundError } from '@/lib/mobile/v1/http';
import { obligationActionDefaults } from '@/lib/obligations/action-deps';
import { UNDO_WINDOW_MS } from '@/lib/obligations/contract';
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
export const widgetActionSchema = z.union([
  z.object({ action: z.literal('done'), obligationId: id }),
  z.object({ action: z.literal('archive'), accountId: id, threadId: id }),
  z.object({ action: z.literal('undo'), obligationId: id }),
  z.object({ action: z.literal('undo'), operationId: id }),
]);

export interface WidgetActionResult {
  ok: true;
  /** What to send with `undo`, while there is something to undo. */
  undo?: { obligationId: string } | { operationId: string };
  /** How long Undo works, from now. */
  undoForMs?: number;
}

export interface WidgetActionDependencies {
  obligations: ObligationActionDependencies;
  invoke(
    name: 'archive_thread' | 'undo_operation',
    args: Record<string, unknown>,
    userId: string,
  ): Promise<any>;
  /** True when this widget made the change. */
  isWidgetArchive(userId: string, operationId: string): Promise<boolean>;
}

const ORIGIN = 'inbox-widget:';

/** Each archive from the widget has its own batch id, so Undo can know it. */
export function madeByWidget(operation: { tool?: string; batchId?: string } | null): boolean {
  return operation?.tool === 'archive_thread' && operation.batchId?.startsWith(ORIGIN) === true;
}

export const widgetActionDefaults: WidgetActionDependencies = {
  obligations: obligationActionDefaults,
  async invoke(name, args, userId) {
    const tool = getTool(name);
    if (!tool) throw new Error(`The widget needs the ${name} tool.`);
    return invokeTool(tool, args, {
      agent: 'user',
      account: typeof args.account === 'string' ? args.account : undefined,
      userId,
      ...(name === 'archive_thread' ? { operationBatchId: `${ORIGIN}${randomUUID()}` } : {}),
    });
  },
  isWidgetArchive: async (userId, operationId) =>
    // Convex answers a text that is not an id with an error, and not with nothing.
    /^[a-z0-9]{16,64}$/.test(operationId) &&
    madeByWidget(await convexQuery(api.operations.get, { userId, operationId })),
};

async function closeItem(
  context: WidgetContext,
  obligationId: string,
  action: 'done' | 'undo',
  deps: WidgetActionDependencies,
): Promise<WidgetActionResult> {
  const { userId } = context;
  const record = await deps.obligations.get(userId, obligationId);
  if (!record || record.obligation.source !== 'mail' || record.obligation.kind !== 'reply')
    throw new MobileNotFoundError('This item is not in the Inbox widget.');
  // An item that closed with a sent reply has an Undo that recalls the reply.
  // That decision belongs in the app.
  if (action === 'undo' && record.undo?.pendingId)
    throw new MobileConflictError('Open Albatross to undo the reply.');
  try {
    const result = await runObligationAction({ userId }, obligationId, { action }, deps.obligations);
    return action === 'done' && result.undoUntil
      ? { ok: true, undo: { obligationId }, undoForMs: UNDO_WINDOW_MS }
      : { ok: true };
  } catch (error) {
    if (!(error instanceof ObligationApiError)) throw error;
    if (error.status === 404) throw new MobileNotFoundError(error.message);
    if (error.status !== 409) throw error;
    // A second Done on a closed item changes nothing, so it is not a failure.
    if (action === 'done') return { ok: true };
    throw new MobileConflictError(error.message);
  }
}

export async function runWidgetAction(
  context: WidgetContext,
  body: unknown,
  deps: WidgetActionDependencies = widgetActionDefaults,
): Promise<WidgetActionResult> {
  const input = widgetActionSchema.parse(body);
  if (input.action === 'done') return closeItem(context, input.obligationId, 'done', deps);
  if (input.action === 'archive') {
    if (!context.accounts.some((account) => account.id === input.accountId))
      throw new MobileNotFoundError('This account is not connected.');
    const result = await deps.invoke(
      'archive_thread',
      { account: input.accountId, threadId: input.threadId },
      context.userId,
    );
    const operationId = typeof result?.operationId === 'string' ? result.operationId : '';
    return operationId ? { ok: true, undo: { operationId }, undoForMs: UNDO_WINDOW_MS } : { ok: true };
  }
  if ('obligationId' in input) return closeItem(context, input.obligationId, 'undo', deps);
  if (!(await deps.isWidgetArchive(context.userId, input.operationId)))
    throw new MobileNotFoundError('The widget did not make this change.');
  await deps.invoke('undo_operation', { operationId: input.operationId }, context.userId);
  return { ok: true };
}
