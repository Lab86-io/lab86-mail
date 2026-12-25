'use client';

import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { ShellFrame } from '@/components/loading-ui/shell-frame';
import { codeOf, codeSurface } from '@/components/shell/code-surface';
import { SurfaceErrorBoundary } from '@/components/shell/SurfaceErrorBoundary';
import { startFirstSurface } from '@/components/shell/surface-loaders';
import { restoreLastVisit } from '@/lib/shell/last-visit';

const loadShell = codeOf(() => import('@/components/shell/AppShell'));

// The shell and the first surface load side by side. One after the other, the
// surface waits for the shell to arrive, to run, and to paint.
if (typeof window !== 'undefined') {
  void loadShell().catch(() => undefined);
  startFirstSurface();
}

const AppShell = codeSurface(
  loadShell,
  (mod) => mod.AppShell,
  () => <ShellFrame />,
  { hydrates: true },
);

/** `userId` is the user that the server verified for this page load. */
export function ClientPage({ clerkEnabled, userId }: { clerkEnabled: boolean; userId?: string | null }) {
  const client = useQueryClient();
  // Before the first render of the shell, so its first paint has content.
  useState(() => restoreLastVisit(client, userId));
  // Today is where a new session lands. A saved view still wins over it.
  // The code of the shell can fail to load, the same as the code of a surface.
  return (
    <SurfaceErrorBoundary surface="Albatross">
      <AppShell clerkEnabled={clerkEnabled} initialView="today" />
    </SurfaceErrorBoundary>
  );
}
