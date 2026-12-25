'use client';

// The state of one item while an action runs: the result shows at once, Undo
// waits for the server before it takes the change back, and a failure puts the
// item back with the reason.

import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import type { ItemAction, ItemActionId, ItemSubject, RemindOption } from '@/lib/item-actions/contract';
import { type ItemClock, itemActions } from '@/lib/item-actions/rules';
import {
  canRunItemAction,
  failureText,
  type ItemActionDeps,
  type ItemOutcome,
  type ItemRunInput,
  LEAVES_LIST,
  runItemAction,
} from '@/lib/item-actions/run';
import { UNDO_WINDOW_MS } from '@/lib/obligations/contract';
import { appItemActionDeps } from './deps';

type Handled = ItemOutcome | undefined;

/** What the surface does itself: its own reply editor, its own list move. */
export type ItemActionHandlers = Partial<
  Record<ItemActionId, (input: ItemRunInput) => Promise<Handled> | Handled>
>;

export type ItemStatus =
  | { type: 'idle' }
  /** The request runs, and the result is not sure yet: an answer, or a start. */
  | { type: 'working'; action: ItemAction }
  | {
      type: 'done';
      action: ItemAction;
      word: string;
      undoable: boolean;
      workId?: string;
      /** The item left its list. */
      left: boolean;
    }
  | { type: 'failed'; action: ItemAction; text: string };

const IDLE: ItemStatus = { type: 'idle' };

export interface UseItemActionsInput {
  item: ItemSubject;
  clock: ItemClock;
  handlers?: ItemActionHandlers;
  deps?: ItemActionDeps;
  /** Actions that the surface already shows another way. */
  exclude?: readonly ItemActionId[];
  /** After the server confirmed a change. */
  onDone?: (action: ItemAction, outcome: ItemOutcome) => void;
  /** The line that says why it failed. */
  onFailed?: (action: ItemAction, text: string) => void;
}

export function useItemActions({
  item,
  clock,
  handlers,
  deps = appItemActionDeps,
  exclude,
  onDone,
  onFailed,
}: UseItemActionsInput) {
  const [status, setStatus] = useState<ItemStatus>(IDLE);
  // The action that waits for its dialog.
  const [asking, setAsking] = useState<ItemAction | null>(null);
  // The request of the last action. Undo reads it, so an Undo before the answer waits for the answer.
  const request = useRef<Promise<ItemOutcome | null> | null>(null);
  const busy = useRef(false);
  // The user pressed Undo before the answer: the change that lands is on its way back already.
  const takenBack = useRef(false);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const mounted = useRef(true);
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      if (timer.current) clearTimeout(timer.current);
    };
  }, []);

  const actions = useMemo(
    () =>
      itemActions(item, clock).filter(
        (action) =>
          !exclude?.includes(action.id) && (handlers?.[action.id] || canRunItemAction(item, action.id)),
      ),
    [item, clock, handlers, exclude],
  );

  /** One request at a time. The answer is the outcome, or the line that says why not. */
  const attempt = useCallback(
    async (action: ItemAction, input: ItemRunInput): Promise<ItemOutcome | string> => {
      const own = handlers?.[action.id];
      busy.current = true;
      takenBack.current = false;
      const running = (async () =>
        own
          ? ((await own(input)) ?? { word: action.done, opened: true })
          : runItemAction(item, action, deps, input))();
      request.current = running.catch(() => null);
      try {
        return await running;
      } catch (error) {
        return failureText(action, error);
      } finally {
        busy.current = false;
      }
    },
    [item, deps, handlers],
  );

  const show = useCallback(
    (action: ItemAction, result: ItemOutcome | string) => {
      // Undo follows this change, so the row does not say Done a second time.
      if (takenBack.current && typeof result !== 'string' && result.undo) return;
      // A surface that tells the result outside the row hears it even when the row is gone.
      if (typeof result === 'string') onFailed?.(action, result);
      else if (!result.opened) onDone?.(action, result);
      if (!mounted.current) return;
      if (typeof result === 'string') return setStatus({ type: 'failed', action, text: result });
      if (result.opened) return setStatus(IDLE);
      const left = LEAVES_LIST.has(action.id);
      const undoable = Boolean(result.undo);
      setStatus({ type: 'done', action, word: result.word, undoable, workId: result.workId, left });
      // Started work stays in view with its link. Everything else ends with the Undo window.
      if (result.workId) return;
      const wait = result.undoUntil ? result.undoUntil - deps.now() : UNDO_WINDOW_MS;
      if (timer.current) clearTimeout(timer.current);
      timer.current = setTimeout(
        () => {
          if (!mounted.current) return;
          setStatus((current) =>
            current.type !== 'done' ? current : left ? { ...current, undoable: false } : IDLE,
          );
        },
        Math.max(0, wait),
      );
    },
    [deps, onDone, onFailed],
  );

  /** The press on the button or on a menu item. */
  const run = useCallback(
    (action: ItemAction, option?: RemindOption) => {
      if (busy.current) return;
      if (timer.current) clearTimeout(timer.current);
      if (action.approval === 'confirm') return setAsking(action);
      // A private change is as good as done: the row says so before the answer.
      if (action.effect === 'private')
        setStatus({
          type: 'done',
          action,
          word: action.done,
          undoable: action.undo !== 'none',
          left: LEAVES_LIST.has(action.id),
        });
      else if (action.effect === 'delegates') setStatus({ type: 'working', action });
      else setStatus(IDLE);
      void attempt(action, option ? { option } : {}).then((result) => show(action, result));
    },
    [attempt, show],
  );

  /**
   * The press on the button of the dialog: the user saw the exact content. The
   * answer is the line that says why it failed, and then the dialog stays open.
   */
  const confirm = useCallback(
    async (action: ItemAction, instruction?: string): Promise<string | null> => {
      // Null would close the dialog as if the answer went out.
      if (busy.current) return 'The last change is not saved yet. Try again.';
      const result = await attempt(action, { confirmed: true, ...(instruction ? { instruction } : {}) });
      if (typeof result === 'string') return result;
      show(action, result);
      return null;
    },
    [attempt, show],
  );

  const undo = useCallback(async () => {
    if (status.type !== 'done') return;
    const { action } = status;
    if (timer.current) clearTimeout(timer.current);
    setStatus(IDLE);
    if (busy.current) takenBack.current = true;
    const outcome = await request.current;
    // Without an outcome the action itself failed, and `show` already said why.
    if (!outcome?.undo) return;
    // The next change waits: it must not reach the server before this Undo.
    busy.current = true;
    try {
      await outcome.undo();
      if (mounted.current) setStatus(IDLE);
    } catch (error) {
      const reason = error instanceof Error ? error.message.trim() : '';
      if (mounted.current)
        setStatus({
          type: 'failed',
          action,
          text: `Couldn’t undo it. ${reason || 'Try again in Activity.'}`,
        });
    } finally {
      busy.current = false;
    }
  }, [status]);

  return { actions, status, asking, closeDialog: useCallback(() => setAsking(null), []), run, confirm, undo };
}
