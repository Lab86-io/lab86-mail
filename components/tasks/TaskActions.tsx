'use client';

// The actions of one task on the board, in the list, and on its open card.
// The board saves through its own mutation, so the change shows at once
// everywhere, and Undo puts the old value back through the same mutation. A
// finished card moves to another column, so its Undo is in a toast.

import { useMemo } from 'react';
import { toast } from 'sonner';
import {
  type ItemMenuOptions,
  MovingItemActions,
  type Notify,
  tellOutcome,
} from '@/components/item-actions/ItemMenu';
import type { ItemActionHandlers } from '@/components/item-actions/useItemActions';
import type { ItemActionId, ItemSubject } from '@/lib/item-actions/contract';
import { failureText } from '@/lib/item-actions/run';
import { UNDO_WINDOW_MS } from '@/lib/obligations/contract';
import { useNowMs } from '../needs-you/useNeedsYou';

export interface TaskCard {
  cardId: string;
  title: string;
  dueAt?: number;
  completedAt?: number;
  columnId?: string;
  order?: number;
}

/** Puts the card between these two places of a column. */
export type MoveTask = (to: {
  columnId: string;
  beforeOrder: number;
  afterOrder: number;
}) => Promise<unknown>;

/** A change of one card. Null clears the value. */
export type SaveTask = (patch: { completedAt?: number | null; dueAt?: number | null }) => Promise<unknown>;

export function taskSubject(card: TaskCard): ItemSubject {
  return {
    kind: 'task',
    id: card.cardId,
    cardId: card.cardId,
    title: card.title,
    place: 'Tasks',
    facts: { completed: Boolean(card.completedAt) },
  };
}

/** The column of the card after a save (cardStatePayload in convex/boards.ts). */
function columnAfter(result: unknown): string | undefined {
  return (result as { card?: { columnId?: string } } | null | undefined)?.card?.columnId;
}

/** Done, not done, and a new day, each with its Undo. */
export function taskHandlers(
  card: TaskCard,
  save: SaveTask,
  onOpen?: () => void,
  move?: MoveTask,
): ItemActionHandlers {
  const change = async (word: string, patch: Parameters<SaveTask>[0], back: Parameters<SaveTask>[0]) => {
    await save(patch);
    return {
      word,
      undoUntil: Date.now() + UNDO_WINDOW_MS,
      undo: async () => {
        await save(back);
      },
    };
  };
  const { columnId, order } = card;
  // The server moves a card into Done and out of it. Undo puts it back in its own place.
  const place = (after: string | undefined) =>
    move && columnId && order !== undefined && after && after !== columnId
      ? () => move({ columnId, beforeOrder: order - 0.5, afterOrder: order + 0.5 })
      : null;
  return {
    complete: async () => {
      const back = place(columnAfter(await save({ completedAt: Date.now() })));
      return {
        word: 'Done',
        undoUntil: Date.now() + UNDO_WINDOW_MS,
        undo: async () => {
          // A move out of Done also opens the card again.
          if (back) await back();
          else await save({ completedAt: card.completedAt ?? null });
        },
      };
    },
    reopen: async () => {
      const back = place(columnAfter(await save({ completedAt: null })));
      return {
        word: 'Open again',
        undoUntil: Date.now() + UNDO_WINDOW_MS,
        undo: async () => {
          // The old time first: a move into Done would write the time of now.
          await save({ completedAt: card.completedAt ?? null });
          await back?.();
        },
      };
    },
    remind: ({ option }) => {
      if (!option) throw new Error('Choose a day first.');
      return change('Moved', { dueAt: option.until }, { dueAt: card.dueAt ?? null });
    },
    ...(onOpen
      ? {
          open_task: () => {
            onOpen();
            return undefined;
          },
        }
      : {}),
  };
}

/** The checkbox of a row and the button of an open card: the same change as in the menu, with the same Undo. */
export async function toggleTask(
  card: TaskCard,
  save: SaveTask,
  move?: MoveTask,
  notify: Notify = toast,
): Promise<void> {
  const handlers = taskHandlers(card, save, undefined, move);
  const id = card.completedAt ? 'reopen' : 'complete';
  try {
    const outcome = await handlers[id]?.({});
    if (outcome) tellOutcome(notify, `task:${card.cardId}`, outcome);
  } catch (error) {
    notify.error(failureText({ id, label: '' }, error), { id: `task:${card.cardId}` });
  }
}

const CHANGES: readonly ItemActionId[] = ['complete', 'reopen', 'remind'];

export function TaskActions({
  card,
  canEdit,
  save,
  move,
  onOpen,
  exclude = [],
  menuOnly = true,
  deps,
  notify,
  className,
}: {
  card: TaskCard;
  /** A viewer can still ask about a task, and open it. */
  canEdit: boolean;
  save: SaveTask;
  move?: MoveTask;
  /** Without this the card is open already. */
  onOpen?: () => void;
  exclude?: readonly ItemActionId[];
  menuOnly?: boolean;
  className?: string;
} & Pick<ItemMenuOptions, 'deps' | 'notify'>) {
  const now = useNowMs(60_000);
  const { cardId, title, dueAt, completedAt, columnId, order } = card;
  const item = useMemo(() => taskSubject({ cardId, title, completedAt }), [cardId, title, completedAt]);
  const handlers = useMemo(
    () => taskHandlers({ cardId, title, dueAt, completedAt, columnId, order }, save, onOpen, move),
    [cardId, title, dueAt, completedAt, columnId, order, save, onOpen, move],
  );
  const left = [...exclude, ...(canEdit ? [] : CHANGES), ...(onOpen ? [] : (['open_task'] as const))];
  const key = left.join();
  // The list of ids, not the array of this render, decides if the menu is new.
  const without = useMemo(() => key.split(',') as ItemActionId[], [key]);
  return (
    <MovingItemActions
      item={item}
      now={now}
      menuOnly={menuOnly}
      exclude={without}
      handlers={handlers}
      deps={deps}
      notify={notify}
      className={className}
    />
  );
}
