// The surface that a page load opens, known before the shell runs, so its code
// and the shell's code load side by side.

import {
  areaIdFromSearch,
  normalizePrimaryView,
  type PrimaryView,
  primaryViewFromSearch,
  workIdFromSearch,
} from '../shared/types';

export interface SavedPlace {
  primaryView: PrimaryView;
  selectedWorkId?: string | null;
}

/** The link wins over the saved view. A wrong guess costs one early chunk and nothing else. */
export function firstSurface(search: string, saved: SavedPlace): { view: PrimaryView; workOpen: boolean } {
  if (workIdFromSearch(search)) return { view: 'albatrosses', workOpen: true };
  if (areaIdFromSearch(search)) return { view: 'areas', workOpen: false };
  if (new URLSearchParams(search).get('brief')) return { view: 'today', workOpen: false };
  const linked = primaryViewFromSearch(search);
  const view = normalizePrimaryView(linked ?? saved.primaryView);
  // Ask opens beside the page. The page under it is Home.
  if (view === 'chat') return { view: 'today', workOpen: false };
  const workOpen = Boolean(saved.selectedWorkId) && (view === 'albatrosses' || view === 'areas');
  return { view, workOpen };
}

const IDLE_LIMIT_MS = 1_200;

/** Resolves when the first surface has its code and the browser has a quiet moment, or when `wanted` says so. */
export function afterFirstSurface(
  code: Promise<unknown>,
  wanted: (now: () => void) => () => void,
  target: Pick<Window, 'setTimeout'> & { requestIdleCallback?: Window['requestIdleCallback'] } = window,
): Promise<void> {
  return new Promise<void>((resolve) => {
    let stop: () => void = () => undefined;
    const done = () => {
      stop();
      resolve();
    };
    stop = wanted(done);
    const idle = () => {
      if (target.requestIdleCallback) target.requestIdleCallback(done, { timeout: IDLE_LIMIT_MS });
      else target.setTimeout(done, 200);
    };
    code.then(idle, idle);
  });
}
