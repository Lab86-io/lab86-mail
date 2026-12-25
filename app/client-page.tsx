'use client';

import { useQueryClient } from '@tanstack/react-query';
import dynamic from 'next/dynamic';
import { useState } from 'react';
import { startFirstSurface } from '@/components/shell/surface-loaders';
import { restoreLastVisit } from '@/lib/shell/last-visit';

const loadShell = () => import('@/components/shell/AppShell');

// The shell and the first surface load side by side. One after the other, the
// surface waits for the shell to arrive, to run, and to paint.
if (typeof window !== 'undefined') {
  void loadShell().catch(() => undefined);
  startFirstSurface();
}

const AppShell = dynamic(() => loadShell().then((mod) => mod.AppShell), {
  ssr: false,
  loading: () => <main className="app-paper h-dvh bg-[var(--color-bg)]" />,
});

/** `userId` is the user that the server verified for this page load. */
export function ClientPage({ clerkEnabled, userId }: { clerkEnabled: boolean; userId?: string | null }) {
  const client = useQueryClient();
  // Before the first render of the shell, so its first paint has content.
  useState(() => restoreLastVisit(client, userId));
  // Today is where a new session lands. A saved view still wins over it.
  return <AppShell clerkEnabled={clerkEnabled} initialView="today" />;
}
