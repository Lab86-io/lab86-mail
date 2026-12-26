'use client';

import { useEffect, useSyncExternalStore } from 'react';
import { lastSeenVersion, readLastSeen, rememberSeen, subscribeLastSeen } from '@/lib/shell/last-seen';

/**
 * The live value, or what the user saw last under `key` while the live value
 * loads. Undefined only when there is nothing to show. A null key keeps nothing.
 * Give `toDisk` (a stable function) to show the content after a reload too.
 */
export function useLastSeen<T>(key: string | null, live: T | undefined, toDisk?: (value: T) => T | null) {
  // Another user or a sign-out takes the old content off the screen at once.
  useSyncExternalStore(subscribeLastSeen, lastSeenVersion, lastSeenVersion);
  useEffect(() => {
    if (key && live !== undefined) rememberSeen(key, live, toDisk);
  }, [key, live, toDisk]);
  return live ?? (key ? readLastSeen<T>(key) : undefined);
}
