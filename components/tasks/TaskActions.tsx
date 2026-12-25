'use client';

// The actions of one task on the board, in the list, and on its open card.
// The board saves through its own mutation, so the change shows at once
// everywhere, and Undo puts the old value back through the same mutation.

import { useMemo } from 'react';
import { ItemActions } from '@/components/item-actions/ItemActions';
import type { ItemActionHandlers } from '@/components/item-actions/useItemActions';
import type { ItemActionId, ItemSubject } from '@/lib/item-actions/contract';
import type { ItemActionDeps } from '@/lib/item-actions/run';
import { UNDO_WINDOW_MS } from '@/lib/obligations/contract';
import { useNowMs } from '../needs-you/useNeedsYou';

export interface TaskCard {
  cardId: string;
  title: string;
  dueAt?: number;
  completedAt?: number;
}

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

/** Done, not done, and a new day, each with its Undo. */
export function taskHandlers(card: TaskCard, save: SaveTask, onOpen?: () => void): ItemActionHandlers {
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
    complete: () => change('Done', { completedAt: Date.now() }, { completedAt: card.completedAt ?? null }),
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
  onOpen,
  exclude = [],
  menuOnly = true,
  deps,
  className,
  barClassName,
}: {
  card: TaskCard;
  /** A viewer can still ask about a task, and open it. */
  canEdit: boolean;
  save: SaveTask;
  /** Without this the card is open already. */
  onOpen?: () => void;
  exclude?: readonly ItemActionId[];
  menuOnly?: boolean;
  deps?: ItemActionDeps;
  className?: string;
  barClassName?: string;
}) {
  const now = useNowMs(60_000);
  const { cardId, title, dueAt, completedAt } = card;
  const item = useMemo(() => taskSubject({ cardId, title, completedAt }), [cardId, title, completedAt]);
  const handlers = useMemo(
    () => taskHandlers({ cardId, title, dueAt, completedAt }, save, onOpen),
    [cardId, title, dueAt, completedAt, save, onOpen],
  );
  const left = [...exclude, ...(canEdit ? [] : CHANGES), ...(onOpen ? [] : (['open_task'] as const))];
  const key = left.join();
  // The list of ids, not the array of this render, decides if the menu is new.
  const without = useMemo(() => key.split(',') as ItemActionId[], [key]);
  return (
    <ItemActions
      item={item}
      now={now}
      menuOnly={menuOnly}
      exclude={without}
      handlers={handlers}
      deps={deps}
      className={className}
      barClassName={barClassName}
    />
  );
}
