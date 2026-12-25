// The actions of one Needs you row: an obligation, or a question, an approval,
// and a check-in from an Albatross. Home and the Needs you page use the same list.

import { ITEM_ACTIONS } from '@/lib/item-actions/catalog';
import type { ItemAction, ItemActionId, ItemSubject } from '@/lib/item-actions/contract';
import { type ItemClock, itemActions, obligationSubject, remindDeadline } from '@/lib/item-actions/rules';
import { canRunItemAction } from '@/lib/item-actions/run';
import type { ObligationView } from '@/lib/obligations/contract';
import { isClosedObligation, type LaterOption, laterOptions } from '@/lib/obligations/groups';
import { safeTimeZone } from '@/lib/obligations/labels';
import type { NeedsYouListEntry } from './NeedsYouRow';

/** The item behind a row, or null for the daily check-in: it is the user's own page, not an item. */
export function entrySubject(entry: NeedsYouListEntry): ItemSubject | null {
  if (entry.type === 'obligation') return obligationSubject(entry.obligation);
  const { item } = entry;
  if (item.kind !== 'question' && item.kind !== 'approval') return null;
  return {
    kind: item.kind,
    id: item.id,
    title: item.title,
    ...(item.action?.kind === 'work' ? { workId: item.action.workId } : {}),
  };
}

const CHECK_IN: ItemAction = {
  id: 'answer',
  ...ITEM_ACTIONS.answer,
  label: 'Check in',
  via: 'The daily check-in',
};

/** What the list itself does for a row, so the rules do not leave it out. */
const LIST_RUNS: ReadonlySet<ItemActionId> = new Set([
  'reply',
  'open_draft',
  'copy_code',
  'answer',
  // The two pills of the approval beside the menu do these.
  'approve',
  'refuse',
]);

export function entryActions(entry: NeedsYouListEntry, clock: ItemClock): ItemAction[] {
  if (entry.type === 'obligation' && isClosedObligation(entry.obligation)) return [];
  const item = entrySubject(entry);
  if (!item) return [CHECK_IN];
  const list = itemActions(item, clock).filter(
    (action) => LIST_RUNS.has(action.id) || canRunItemAction(item, action.id),
  );
  return entry.type === 'albatross' && entry.item.approval
    ? list.filter((action) => action.id !== 'approve' && action.id !== 'refuse')
    : list;
}

/** The times of "Remind me" in the detail, with the same limit as in the row. */
export function laterFor(
  obligation: Pick<ObligationView, 'kind' | 'eventStart'>,
  { now, timezone }: ItemClock,
): LaterOption[] {
  const deadline = remindDeadline(obligation.kind, obligation.eventStart, now);
  const options = laterOptions(now, safeTimeZone(timezone) ?? 'UTC');
  return deadline === undefined ? options : options.filter((option) => option.until < deadline);
}
