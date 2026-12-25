'use client';

import { useEffect } from 'react';
import { readLastSeen, rememberSeen } from '@/lib/shell/last-seen';

/**
 * The live value, or what the user saw last under `key` while the live value
 * loads. Undefined only when there is nothing to show. A null key keeps nothing.
 * Give `toDisk` (a stable function) to show the content after a reload too.
 */
export function useLastSeen<T>(key: string | null, live: T | undefined, toDisk?: (value: T) => T | null) {
  useEffect(() => {
    if (key && live !== undefined) rememberSeen(key, live, toDisk);
  }, [key, live, toDisk]);
  return live ?? (key ? readLastSeen<T>(key) : undefined);
}
