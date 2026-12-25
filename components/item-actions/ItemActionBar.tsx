'use client';

// The one control for "what can I do with this?": the best action as a button,
// and the rest in a menu, in the order that lib/item-actions/rules.ts gives. It
// draws and reports. It runs nothing, so a list with its own Undo row and a
// reader with its own keys use the same control.

import { Ellipsis } from 'lucide-react';
import { Fragment, useState } from 'react';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import type { ItemAction, RemindOption } from '@/lib/item-actions/contract';
import { cn } from '@/lib/utils';

/**
 * How loud the best action is. `solid` is for the first row of a page, `soft`
 * for a row that is due, `quiet` for the rest.
 */
export type ItemActionTone = 'solid' | 'soft' | 'quiet';

export type RunItemAction = (action: ItemAction, option?: RemindOption) => void;

const FOCUS =
  'focus-visible:outline-2 focus-visible:outline-offset-1 focus-visible:outline-[var(--color-ring)]';

const TONES: Record<ItemActionTone, string> = {
  solid:
    'border-transparent bg-[var(--color-accent)] font-medium text-[var(--color-accent-foreground)] hover:opacity-90',
  soft: 'border-transparent bg-[color-mix(in_oklab,var(--color-accent)_11%,var(--color-content))] font-semibold text-[var(--color-accent)] hover:bg-[var(--color-accent)] hover:text-[var(--color-accent-foreground)] dark:bg-[color-mix(in_oklab,var(--color-accent)_28%,var(--color-content))]',
  quiet:
    'border-[color-mix(in_oklab,var(--color-text)_22%,var(--color-content))] bg-transparent font-medium text-[var(--color-text)] hover:bg-[var(--color-control-hover)]',
};

const SIZES = {
  // 44 px on a narrow row, for a thumb. 32 px beside a wide row, for a pointer.
  row: {
    best: 'h-11 w-full px-2 text-[13.5px] @[560px]:h-8 @[560px]:text-[13px]',
    more: 'h-11 w-full @[560px]:h-8',
    wrap: 'grid grid-cols-[minmax(0,132px)_44px] gap-1',
  },
  // A small control inside a line of text, or beside one. A touch screen keeps the 44 px target.
  compact: {
    best: 'h-7 px-2.5 text-[12.5px] pointer-coarse:h-11 pointer-coarse:px-3.5',
    more: 'h-7 w-7 pointer-coarse:h-11 pointer-coarse:w-11',
    wrap: 'flex items-center gap-0.5',
  },
  dialog: {
    best: 'h-9 px-4 text-[13px] pointer-coarse:h-11',
    more: 'h-9 w-9 pointer-coarse:h-11 pointer-coarse:w-11',
    wrap: 'flex items-center gap-1',
  },
} as const;

export type ItemActionSize = keyof typeof SIZES;

export function itemActionClass(size: ItemActionSize, tone: ItemActionTone) {
  return cn(
    'whitespace-nowrap rounded-[var(--radius-control)] border transition-colors duration-[var(--duration-fast)] disabled:opacity-60',
    FOCUS,
    SIZES[size].best,
    TONES[tone],
  );
}

type MenuEntry = { key: string; label: string; action: ItemAction; option?: RemindOption };

/** The menu in three parts: the next actions, Albatross, and what puts the item away. */
export function menuGroups(actions: readonly ItemAction[]): MenuEntry[][] {
  const entry = (action: ItemAction): MenuEntry[] =>
    action.options?.length
      ? action.options.map((option) => ({
          key: `${action.id}:${option.id}`,
          label: option.label,
          action,
          option,
        }))
      : [{ key: action.id, label: action.label, action }];
  const away = new Set(['not_mine', 'dismiss', 'trash', 'discard']);
  return [
    actions.filter((action) => action.id !== 'ask' && !away.has(action.id)),
    actions.filter((action) => action.id === 'ask'),
    actions.filter((action) => away.has(action.id)),
  ]
    .map((group) => group.flatMap(entry))
    .filter((group) => group.length > 0);
}

/** The choices of a menu, with a line between the parts. */
export function ItemMenuEntries({ groups, onRun }: { groups: MenuEntry[][]; onRun: RunItemAction }) {
  return groups.map((group, index) => (
    <Fragment key={group[0].key}>
      {index > 0 ? <DropdownMenuSeparator /> : null}
      {group.map((item) => (
        <DropdownMenuItem
          key={item.key}
          data-item-action={item.key}
          variant={item.action.danger ? 'destructive' : 'default'}
          className="pointer-coarse:min-h-11"
          // An action can open a dialog, so it runs after the menu gave the focus back.
          onSelectAfterClose={() => onRun(item.action, item.option)}
        >
          {item.label}
        </DropdownMenuItem>
      ))}
    </Fragment>
  ));
}

export interface ItemActionBarProps {
  actions: readonly ItemAction[];
  /** The words of the item, for "More actions for …". */
  name: string;
  onRun: RunItemAction;
  tone?: ItemActionTone;
  size?: ItemActionSize;
  busy?: boolean;
  /** Only the menu: the row already shows its best action another way. */
  menuOnly?: boolean;
  /** Other words on the best action: "Copied". */
  bestLabel?: string;
  /** Out of the tab order while the row itself has the focus stop. */
  tabIndex?: number;
  onMenuOpenChange?: (open: boolean) => void;
  className?: string;
}

export function ItemActionBar({
  actions,
  name,
  onRun,
  tone = 'quiet',
  size = 'compact',
  busy = false,
  menuOnly = false,
  bestLabel,
  tabIndex,
  onMenuOpenChange,
  className,
}: ItemActionBarProps) {
  const [open, setOpen] = useState(false);
  if (!actions.length) return null;
  const [best, ...rest] = actions;
  const groups = menuGroups(menuOnly ? actions : rest);
  const change = (value: boolean) => {
    setOpen(value);
    onMenuOpenChange?.(value);
  };
  return (
    <span data-item-actions className={cn(SIZES[size].wrap, className)}>
      {menuOnly ? null : (
        <button
          type="button"
          data-item-action={best.id}
          disabled={busy}
          tabIndex={tabIndex}
          // The verb alone says too little to a screen reader in a list of rows.
          aria-label={`${bestLabel ?? best.label}: ${name}`}
          onClick={(event) => {
            event.stopPropagation();
            onRun(best, best.options?.[0]);
          }}
          className={itemActionClass(size, tone)}
        >
          <span className="block truncate">{bestLabel ?? best.label}</span>
        </button>
      )}
      {groups.length ? (
        <DropdownMenu open={open} onOpenChange={change}>
          <DropdownMenuTrigger asChild>
            <button
              type="button"
              data-item-more
              disabled={busy}
              tabIndex={tabIndex}
              aria-label={`More actions for ${name}`}
              onClick={(event) => event.stopPropagation()}
              className={cn(
                'grid shrink-0 place-items-center rounded-[var(--radius-control)] text-[color-mix(in_oklab,var(--color-text)_78%,var(--color-content))] transition-colors hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)] disabled:opacity-60 data-[state=open]:bg-[var(--color-control-hover)]',
                // Inside the button: it can stand at the clipped edge of a list.
                'focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-ring)]',
                SIZES[size].more,
              )}
            >
              <Ellipsis aria-hidden className="size-4" />
            </button>
          </DropdownMenuTrigger>
          <DropdownMenuContent
            align="end"
            className="min-w-[13rem] max-w-[min(20rem,calc(100vw-2rem))]"
            onClick={(event) => event.stopPropagation()}
          >
            <ItemMenuEntries groups={groups} onRun={onRun} />
          </DropdownMenuContent>
        </DropdownMenu>
      ) : null}
    </span>
  );
}
