'use client';

import { useCallback, useMemo, useRef, useState } from 'react';
import type { ObligationAction, ObligationActionResponse, ObligationView } from '@/lib/obligations/contract';
import { withObligationOverrides } from '@/lib/obligations/groups';
import { actionToastTitle, canSendReply } from '@/lib/obligations/labels';
import { postSeenObligationAction } from './data';
import type { NeedsYouNotifier } from './NeedsYouView';
import { sonnerNeedsYouNotifier } from './NeedsYouView';

export type ObligationPost = (
  obligation: ObligationView,
  action: ObligationAction,
) => Promise<ObligationActionResponse>;

const defaultPost: ObligationPost = (obligation, action) => postSeenObligationAction(obligation, action);

/**
 * What a private change makes of the item, before the server answers. An
 * answer to an invitation reaches other people, so it shows only after the
 * server confirms it. Null for that, and for Undo.
 */
export function predictedObligation(
  obligation: ObligationView,
  action: ObligationAction,
  now: number,
): ObligationView | null {
  // Newer than the row by the smallest step: the row of the server always replaces it.
  const next = { ...obligation, updatedAt: obligation.updatedAt + 1 };
  switch (action.action) {
    case 'done':
      return { ...next, state: 'done', closedAt: now, closeReason: 'user_done' };
    case 'not_mine':
      return { ...next, state: 'dismissed', closedAt: now, closeReason: 'not_mine' };
    case 'later':
      return { ...next, state: 'snoozed', snoozedUntil: action.until };
    default:
      return null;
  }
}

/**
 * Done, Remind me, Not mine, the three answers, and Undo on one surface
 * outside the page: the reader strip, the Home list, the calendar dialog. A
 * private change shows at once through `overrides`, and a failure takes it
 * back with the reason. The live row replaces it when the server catches up.
 * The notifier shows the Undo toast; a surface that shows Undo in place passes
 * a silent one.
 */
export function useObligationActions(
  options: { post?: ObligationPost; notify?: NeedsYouNotifier | null } = {},
) {
  const post = options.post ?? defaultPost;
  const notify = options.notify === undefined ? sonnerNeedsYouNotifier : options.notify;
  const [overrides, setOverrides] = useState<ReadonlyMap<string, ObligationView>>(() => new Map());
  const [undoUntil, setUndoUntil] = useState<ReadonlyMap<string, number>>(() => new Map());
  const [busyId, setBusyId] = useState<string | null>(null);
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  // The reason of the last failure, for a dialog that waits for the answer of `act`.
  const reason = useRef('');

  const clearError = useCallback((id: string) => {
    setError((current) => (current?.id === id ? null : current));
  }, []);

  const override = useCallback((obligation: ObligationView) => {
    setOverrides((current) => new Map(current).set(obligation.id, obligation));
  }, []);

  // The last request of each item. Undo waits for it: the server cannot take back what did not land.
  const running = useRef(new Map<string, Promise<boolean>>());

  const send = useCallback(
    async (obligation: ObligationView, action: ObligationAction): Promise<boolean> => {
      setBusyId(obligation.id);
      setError(null);
      const predicted = predictedObligation(obligation, action, Date.now());
      if (predicted) override(predicted);
      try {
        const response = await post(obligation, action);
        override(response.obligation);
        const until = response.undoUntil;
        setUndoUntil((current) => {
          const next = new Map(current);
          if (until && until > Date.now()) next.set(obligation.id, until);
          else next.delete(obligation.id);
          return next;
        });
        if (notify && action.action !== 'undo') {
          const title = actionToastTitle(action);
          const description =
            action.action === 'done' && canSendReply(obligation) ? 'No reply sent.' : undefined;
          if (until && until > Date.now()) {
            notify.undo({
              title,
              description,
              until,
              onUndo: async () => {
                const undone = await post(obligation, { action: 'undo' });
                override(undone.obligation);
              },
            });
          } else notify.info(title, description);
        }
        return true;
      } catch (caught) {
        // The item comes back as it was.
        if (predicted) override(obligation);
        reason.current =
          caught instanceof Error && caught.message ? caught.message : 'Could not save this change.';
        setError({ id: obligation.id, text: reason.current });
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [post, override, notify],
  );

  const act = useCallback(
    (obligation: ObligationView, action: ObligationAction): Promise<boolean> => {
      const request = send(obligation, action);
      running.current.set(obligation.id, request);
      // An Undo that waits has its own hold on the request. A later one belongs
      // to a later change, for example a sent reply, and must reach the server.
      void request.then((landed) => {
        if (!landed && running.current.get(obligation.id) === request) running.current.delete(obligation.id);
      });
      return request;
    },
    [send],
  );
  const undo = useCallback(
    async (obligation: ObligationView): Promise<boolean> => {
      const last = running.current.get(obligation.id);
      // The change failed, so the item is back already.
      if (last && !(await last)) return true;
      return act(obligation, { action: 'undo' });
    },
    [act],
  );
  const merge = useCallback(
    (items: readonly ObligationView[]) => withObligationOverrides(items, overrides),
    [overrides],
  );
  return useMemo(
    () => ({ act, undo, merge, override, overrides, undoUntil, busyId, error, reason, clearError }),
    [act, undo, merge, override, overrides, undoUntil, busyId, error, clearError],
  );
}
