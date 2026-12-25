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

type Ledger = Pick<ReturnType<typeof useObligationActions>, 'act' | 'reason'>;

/** The private changes go through the ledger of the surface: it moves the item and shows the Undo toast. */
export function ledgerHandlers(
  obligation: ObligationView,
  ledger: Ledger,
  onReply?: (obligation: ObligationView) => void,
): ItemActionHandlers {
  const act = async (action: ObligationAction): Promise<undefined> => {
    if (!(await ledger.act(obligation, action))) throw new Error(ledger.reason.current);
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
  return <ItemActions key={obligation.id} item={item} handlers={handlers} exclude={exclude} {...rest} />;
}
