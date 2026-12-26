/** A dialog, a menu, or a list that is open on top of the page. Radix marks each one this way. */
const OPEN_LAYER = ['dialog', 'alertdialog', 'menu', 'listbox']
  .map((role) => `[role="${role}"][data-state="open"]`)
  .join(',');

/**
 * True when this Escape belongs to something on top of the full-screen reader:
 * an open dialog or menu, or the open suggestions of the field that has the
 * focus. The reader hears each key first, so it must ask before it takes one.
 */
export function escapeHasAnotherOwner(event: Pick<KeyboardEvent, 'target'>, page: Document = document) {
  const field = event.target as Element | null;
  return Boolean(
    page.querySelector(OPEN_LAYER) || field?.closest?.('[role="combobox"][aria-expanded="true"]'),
  );
}
