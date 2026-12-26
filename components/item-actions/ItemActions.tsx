'use client';

// The control with its own state, for a place that has no list logic: a line of
// the schedule, a fact, a person, a file, a task. A list with its own Undo row
// uses ItemActionBar and ItemActionDialogs.

import type { ReactNode } from 'react';
import { useMemo } from 'react';
import { useClientStore } from '@/lib/client-state';
import type { ItemAction, ItemActionId, ItemSubject } from '@/lib/item-actions/contract';
import type { ItemActionDeps, ItemOutcome } from '@/lib/item-actions/run';
import { cn } from '@/lib/utils';
import { ItemActionBar, type ItemActionSize, type ItemActionTone, itemActionClass } from './ItemActionBar';
import { ItemDialogHost } from './ItemDialogs';
import { type ItemActionHandlers, useItemActions } from './useItemActions';

export interface ItemActionsProps {
  item: ItemSubject;
  now: number;
  timezone?: string;
  tone?: ItemActionTone;
  size?: ItemActionSize;
  menuOnly?: boolean;
  exclude?: readonly ItemActionId[];
  handlers?: ItemActionHandlers;
  deps?: ItemActionDeps;
  /** The surface has its own words for the best action: "Open comparison". */
  bestLabel?: string;
  /** The surface already works on this item. */
  busy?: boolean;
  onDone?: (action: ItemAction, outcome: ItemOutcome) => void;
  className?: string;
  /** Classes of the button and menu only. The result and the error always show. */
  barClassName?: string;
}

function openWork(workId: string) {
  const store = useClientStore.getState();
  store.setPrimaryView('albatrosses');
  store.setSelectedWorkId(workId);
}

/** The result in place of the buttons: the word, then Undo or the way to the work. */
export function ItemResult({
  word,
  onUndo,
  onOpenWork,
  size = 'compact',
}: {
  word: string;
  onUndo?: () => void;
  onOpenWork?: () => void;
  size?: ItemActionSize;
}) {
  const link = (label: string, act: () => void): ReactNode => (
    <button
      type="button"
      data-item-result-action
      onClick={(event) => {
        event.stopPropagation();
        act();
      }}
      className={cn(itemActionClass(size, 'quiet'), 'w-auto')}
    >
      {label}
    </button>
  );
  return (
    <span data-item-result className="inline-flex items-center gap-2">
      <span role="status" className="text-[13px] font-medium text-[var(--color-success)]">
        {word}
      </span>
      {onUndo ? link('Undo', onUndo) : onOpenWork ? link('Open work', onOpenWork) : null}
    </span>
  );
}

export function ItemActions({
  item,
  now,
  timezone,
  tone,
  size = 'compact',
  menuOnly,
  exclude,
  handlers,
  deps,
  bestLabel,
  busy = false,
  onDone,
  className,
  barClassName,
}: ItemActionsProps) {
  // The rules read the time to the minute: a new value each second would draw the menu again.
  const minute = Math.floor(now / 60_000) * 60_000;
  const clock = useMemo(() => ({ now: minute, timezone }), [minute, timezone]);
  const state = useItemActions({ item, clock, handlers, deps, exclude, onDone });
  const { status } = state;
  return (
    <span className={cn('inline-flex flex-col items-start gap-1', className)}>
      {status.type === 'done' ? (
        <ItemResult
          word={status.word}
          size={size}
          onUndo={status.undoable ? () => void state.undo() : undefined}
          onOpenWork={status.workId ? () => openWork(status.workId as string) : undefined}
        />
      ) : (
        <ItemActionBar
          actions={state.actions}
          name={item.title}
          tone={tone}
          size={size}
          menuOnly={menuOnly}
          busy={busy || status.type === 'working'}
          bestLabel={
            status.type === 'working' && status.action.id === state.actions[0]?.id ? 'Starting…' : bestLabel
          }
          onRun={state.run}
          className={barClassName}
        />
      )}
      {status.type === 'failed' ? (
        <span role="alert" className="text-[13px] leading-[18px] text-[var(--color-danger)]">
          {status.text}
        </span>
      ) : null}
      <ItemDialogHost
        request={state.asking ? { item, action: state.asking } : null}
        timezone={timezone}
        onConfirm={(request, instruction) => state.confirm(request.action, instruction)}
        onClose={state.closeDialog}
      />
    </span>
  );
}
