'use client';

// The actions of one task on the board, in the list, and on its open card.
// The board saves through its own mutation, so the change shows at once
// everywhere, and Undo puts the old value back through the same mutation. A
// finished card moves to another column, so its Undo is in a toast.

import { useMemo } from 'react';
import { type ItemMenuOptions, MovingItemActions } from '@/components/item-actions/ItemMenu';
import type { ItemActionHandlers } from '@/components/item-actions/useItemActions';
import type { ItemActionId, ItemSubject } from '@/lib/item-actions/contract';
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
  return {
    complete: async () => {
      const after = columnAfter(await save({ completedAt: Date.now() }));
      const { columnId, order } = card;
      return {
        word: 'Done',
        undoUntil: Date.now() + UNDO_WINDOW_MS,
        undo: async () => {
          // The server moved the card to Done. A move back also opens it again, in its own place.
          if (move && columnId && order !== undefined && after && after !== columnId)
            await move({ columnId, beforeOrder: order - 0.5, afterOrder: order + 0.5 });
          else await save({ completedAt: card.completedAt ?? null });
        },
      };
    },
    reopen: () => change('Open again', { completedAt: null }, { completedAt: card.completedAt ?? null }),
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
