'use client';

// The actions of one obligation outside the lists: the strip of the reader and
// the card in the event dialog. Done, Remind me, and Not mine close the item
// there, so their Undo is a toast. The rest runs as on any other item.

import { useMemo } from 'react';
import { ItemActions, type ItemActionsProps } from '@/components/item-actions/ItemActions';
import type { ItemActionHandlers } from '@/components/item-actions/useItemActions';
import type { ItemActionId } from '@/lib/item-actions/contract';
import { obligationSubject } from '@/lib/item-actions/rules';
import type { ObligationAction, ObligationView } from '@/lib/obligations/contract';
import type { useObligationActions } from './useObligationActions';

type Ledger = Pick<ReturnType<typeof useObligationActions>, 'act'>;

/**
 * Why the last change of an item failed. The surface shows it beside the item:
 * a predicted close takes the buttons away, and the item comes back with new ones.
 */
export function ObligationError({
  ledger,
  id,
}: {
  ledger: Pick<ReturnType<typeof useObligationActions>, 'error'>;
  id: string;
}) {
  if (ledger.error?.id !== id) return null;
  return (
    <p role="alert" className="mt-2 text-[12px] text-[var(--color-danger)]">
      {ledger.error.text}
    </p>
  );
}

/**
 * The private changes go through the ledger of the surface: it moves the item,
 * shows the Undo toast, and holds the reason of a failure (ObligationError).
 */
export function ledgerHandlers(
  obligation: ObligationView,
  ledger: Ledger,
  onReply?: (obligation: ObligationView) => void,
): ItemActionHandlers {
  const act = async (action: ObligationAction): Promise<undefined> => {
    await ledger.act(obligation, action);
    return undefined;
  };
  return {
    done: () => act({ action: 'done' }),
    not_mine: () => act({ action: 'not_mine' }),
    remind: ({ option }) => {
      if (!option) throw new Error('Choose a time first.');
      return act({ action: 'later', until: option.until });
    },
    ...(onReply
      ? {
          reply: () => {
            onReply(obligation);
            return undefined;
          },
          open_draft: () => {
            onReply(obligation);
            return undefined;
          },
        }
      : {}),
  };
}

export function ObligationActions({
  obligation,
  ledger,
  onReply,
  exclude,
  ...rest
}: {
  obligation: ObligationView;
  ledger: Ledger;
  /** The prepared draft has its own place. Without this, Reply opens the mail composer. */
  onReply?: (obligation: ObligationView) => void;
  exclude?: readonly ItemActionId[];
} & Pick<ItemActionsProps, 'now' | 'timezone' | 'tone' | 'size' | 'menuOnly' | 'deps' | 'className'>) {
  const item = useMemo(() => obligationSubject(obligation), [obligation]);
  const handlers = useMemo(() => ledgerHandlers(obligation, ledger, onReply), [obligation, ledger, onReply]);
  // The key: another item in the same place starts without the result of this one.
  // So does a newer mail of the same item: it asks a new question.
  const key = `${obligation.id}:${obligation.messageId ?? ''}`;
  return <ItemActions key={key} item={item} handlers={handlers} exclude={exclude} {...rest} />;
}
