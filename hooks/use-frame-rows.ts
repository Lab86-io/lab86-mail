'use client';

import { useEffect } from 'react';
import { type FrameRow, type FrameView, frameRowsForDisk, frameRowsKey } from '@/lib/shell/frame-rows';
import { rememberSeen } from '@/lib/shell/last-seen';

/**
 * Keeps the first rows of a surface for the first paint of the next page load.
 * Give undefined while the live rows are not here. An empty list removes the copy.
 */
export function useFrameRows(view: FrameView, rows: readonly FrameRow[] | undefined) {
  // The words decide, so a new array with the same rows does not write again.
  const words = rows && JSON.stringify(rows);
  useEffect(() => {
    if (words) rememberSeen<FrameRow[]>(frameRowsKey(view), JSON.parse(words), frameRowsForDisk);
  }, [view, words]);
}
