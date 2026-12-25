// Opens the app with the content of the last visit (lib/shell/last-seen.ts and
// the edition of the brief), for one user, before Clerk's own script runs. The
// server verified the session for this page load, so the user is known.

import type { QueryClient } from '@tanstack/react-query';
import { bindBriefEditionCache } from '../brief/edition-cache';
import { forgetLastSeen, lastSeenOwner, openLastSeen } from './last-seen';

const EDITION_KEY = ['daily-report'];

/** Fills the page with what this user saw last. Safe to call again for the same user. */
export function restoreLastVisit(client: QueryClient, userId: string | null | undefined) {
  if (!userId || typeof window === 'undefined') return;
  const previous = lastSeenOwner();
  if (previous === userId) return;
  if (previous) client.removeQueries({ queryKey: EDITION_KEY });
  openLastSeen(userId);
  // The first call reads the edition from the disk. The provider binds the
  // writer later, when Clerk confirms the user.
  bindBriefEditionCache(client, userId)();
}

/**
 * Nobody is signed in. Nothing of the last visit may stay on the page or on the
 * disk, also when the session ended while the browser was closed.
 */
export function dropLastVisit(client: QueryClient) {
  const shown = lastSeenOwner();
  forgetLastSeen();
  if (shown) client.removeQueries({ queryKey: EDITION_KEY });
}
