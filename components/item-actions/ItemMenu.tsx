'use client';

// The actions inside a menu or a card that a surface already has: a mail row,
// the open mail, a person, a file. The menu closes on a choice, so the result
// shows as a toast with its Undo.

import {
  type ReactElement,
  type ReactNode,
  type SyntheticEvent,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { useClientStore } from '@/lib/client-state';
import type { ItemAction, ItemActionId, ItemSubject } from '@/lib/item-actions/contract';
import type { ItemActionDeps, ItemOutcome } from '@/lib/item-actions/run';
import { UNDO_WINDOW_MS } from '@/lib/obligations/contract';
import { ItemActionBar, ItemMenuEntries, menuGroups } from './ItemActionBar';
import { ItemDialogHost } from './ItemDialogs';
import { type ItemActionHandlers, useItemActions } from './useItemActions';

export type Notify = Pick<typeof toast, 'success' | 'error' | 'loading'>;

export interface ItemMenuOptions {
  item: ItemSubject;
  /** When the menu opened: "Remind me tomorrow" counts from here. */
  now?: number;
  timezone?: string;
  /** What the surface already shows another way. */
  exclude?: readonly ItemActionId[];
  handlers?: ItemActionHandlers;
  deps?: ItemActionDeps;
  /** The list reads its data again: after a change, a failure, and an Undo. */
  onChanged?: () => void;
  /**
   * After a change: the reader closes the mail that left the inbox. The answer
   * can come after this row is gone and another item is open, so the surface
   * acts on the item that it gave here, and never on "the open one".
   */
  onDone?: (action: ItemAction) => void;
  notify?: Notify;
}

const HOVER_BUTTONS: readonly ItemActionId[] = ['archive', 'trash'];
const NO_BUTTONS: readonly ItemActionId[] = [];

/** The buttons of a row show when a pointer is over the row. A finger has no such state. */
export function isTouchScreen(): boolean {
  return typeof window !== 'undefined' && Boolean(window.matchMedia?.('(pointer: coarse)').matches);
}

/** The actions that a mail row has as its own buttons. On a touch screen the menu has them too. */
export function mailRowButtons(): readonly ItemActionId[] {
  return isTouchScreen() ? NO_BUTTONS : HOVER_BUTTONS;
}

/** The word of a change in a toast, with its Undo or the work that it started. */
export function tellOutcome(notify: Notify, id: string, outcome: ItemOutcome, onChanged?: () => void) {
  const { undo, workId } = outcome;
  const takeBack = async () => {
    try {
      await undo?.();
      notify.success('Undone', { id: `${id}:undo` });
      onChanged?.();
    } catch (error) {
      notify.error(error instanceof Error ? error.message : 'Couldn’t undo it. Try again in Activity.');
    }
  };
  notify.success(outcome.word, {
    id,
    duration: UNDO_WINDOW_MS,
    action: undo
      ? { label: 'Undo', onClick: () => void takeBack() }
      : workId
        ? { label: 'Open work', onClick: () => openWork(workId) }
        : undefined,
  });
}

function openWork(workId: string) {
  const store = useClientStore.getState();
  store.setPrimaryView('albatrosses');
  store.setSelectedWorkId(workId);
}

/** The item actions, with each result told in a toast. */
export function useToldItemActions({
  item,
  now,
  timezone,
  exclude,
  handlers,
  deps,
  onChanged,
  onDone,
  notify = toast,
}: ItemMenuOptions) {
  const id = useId();
  const settled = useRef(false);
  const [mountedAt] = useState(() => Date.now());
  const at = now ?? mountedAt;
  const clock = useMemo(() => ({ now: at, timezone }), [at, timezone]);

  const tell = useCallback(
    (action: ItemAction, outcome: ItemOutcome) => {
      settled.current = true;
      tellOutcome(notify, id, outcome, onChanged);
      onChanged?.();
      onDone?.(action);
    },
    [id, notify, onChanged, onDone],
  );
  const fail = useCallback(
    (_action: ItemAction, text: string) => {
      settled.current = true;
      notify.error(text, { id });
      onChanged?.();
    },
    [id, notify, onChanged],
  );
  const state = useItemActions({ item, clock, handlers, deps, exclude, onDone: tell, onFailed: fail });
  const { status } = state;
  useEffect(() => {
    if (status.type === 'working') notify.loading('Starting…', { id });
    // The word shows at once. The answer of the server adds Undo, or says why not.
    else if (status.type === 'done' && !settled.current) notify.success(status.word, { id });
  }, [status, id, notify]);
  const { run: start } = state;
  const run = useCallback<typeof start>(
    (action, option) => {
      settled.current = false;
      start(action, option);
    },
    [start],
  );
  return { ...state, run };
}

function Host({
  state,
  options,
}: {
  state: ReturnType<typeof useToldItemActions>;
  options: ItemMenuOptions;
}) {
  if (!state.asking) return null;
  // The dialog is on top of the page, but in React it is a child of the row. A
  // click in the dialog must not open the row, and a key must not move the list.
  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: it only keeps the events of the dialog
    <div
      className="contents"
      onClick={keep}
      onDoubleClick={keep}
      onKeyDown={keep}
      onPointerDown={keep}
      onPointerUp={keep}
      onFocus={keep}
    >
      <ItemDialogHost
        request={{ item: options.item, action: state.asking }}
        timezone={options.timezone}
        onConfirm={(request, instruction) => state.confirm(request.action, instruction)}
        onClose={state.closeDialog}
      />
    </div>
  );
}

const keep = (event: SyntheticEvent) => event.stopPropagation();

function LoadedMenu({
  align,
  className,
  children,
  options,
}: {
  align: 'start' | 'end';
  className?: string;
  children?: ReactNode;
  options: ItemMenuOptions;
}) {
  const state = useToldItemActions(options);
  const groups = menuGroups(state.actions);
  return (
    <>
      <DropdownMenuContent align={align} className={className} onClick={(event) => event.stopPropagation()}>
        <ItemMenuEntries groups={groups} onRun={state.run} />
        {groups.length && children ? <DropdownMenuSeparator /> : null}
        {children}
      </DropdownMenuContent>
      <Host state={state} options={options} />
    </>
  );
}

/**
 * The menu of a row. A list can have hundreds of rows, so a row works out its
 * actions only after its menu opened for the first time.
 */
export function ItemMenu({
  trigger,
  align = 'end',
  className,
  children,
  defaultOpen = false,
  ...options
}: ItemMenuOptions & {
  trigger: ReactElement;
  align?: 'start' | 'end';
  className?: string;
  /** The other choices of this surface, below the item actions. */
  children?: ReactNode;
  defaultOpen?: boolean;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const [openedAt, setOpenedAt] = useState(() => (defaultOpen ? Date.now() : 0));
  return (
    <DropdownMenu
      open={open}
      onOpenChange={(value) => {
        if (value) setOpenedAt(Date.now());
        setOpen(value);
      }}
    >
      <DropdownMenuTrigger asChild>{trigger}</DropdownMenuTrigger>
      {openedAt ? (
        <LoadedMenu align={align} className={className} options={{ now: openedAt, ...options }}>
          {children}
        </LoadedMenu>
      ) : null}
    </DropdownMenu>
  );
}

/**
 * The button and the menu of a card that can move to another list. Its result
 * is a toast: a line in the card would go with the card, and Undo with it.
 */
export function MovingItemActions({
  menuOnly,
  className,
  ...options
}: ItemMenuOptions & { menuOnly?: boolean; className?: string }) {
  const state = useToldItemActions(options);
  return (
    <>
      <ItemActionBar
        actions={state.actions}
        name={options.item.title}
        size="compact"
        tone="quiet"
        menuOnly={menuOnly}
        busy={state.status.type === 'working'}
        onRun={state.run}
        className={className}
      />
      <Host state={state} options={options} />
    </>
  );
}

/** The actions as the lines of a card, such as the card of a person. */
export function ItemActionList({ itemClassName, ...options }: ItemMenuOptions & { itemClassName: string }) {
  const state = useToldItemActions(options);
  return (
    <>
      {menuGroups(state.actions)
        .flat()
        .map((entry) => (
          <button
            key={entry.key}
            type="button"
            data-item-action={entry.key}
            onClick={() => state.run(entry.action, entry.option)}
            className={itemClassName}
          >
            {entry.label}
          </button>
        ))}
      <Host state={state} options={options} />
    </>
  );
}
