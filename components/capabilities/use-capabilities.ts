'use client';

import { type QueryClient, useQuery, useQueryClient } from '@tanstack/react-query';
import { useRouter } from 'next/navigation';
import { useCallback, useEffect, useMemo } from 'react';
import { onObligationChange } from '@/components/needs-you/data';
import { showPageBesideChat } from '@/components/shell/page-beside';
import {
  type CapabilityStart,
  type RankedCapability,
  rankCapabilities,
  suggestCapabilities,
} from '@/lib/capabilities';
import { useClientStore } from '@/lib/client-state';

const CAPABILITIES_KEY = ['capabilities'] as const;

/** The general list: it is true for everyone, so it shows before the answer and after a failure. */
export function generalCapabilities(now = Date.now()): RankedCapability[] {
  return rankCapabilities({ now, timezone: 'UTC', connected: null, flags: [], items: [], events: [] });
}

export async function fetchCapabilities(fetcher: typeof fetch = fetch): Promise<RankedCapability[]> {
  const response = await fetcher('/api/capabilities', { cache: 'no-store' });
  const data = await response.json().catch(() => null);
  if (!response.ok || !Array.isArray(data?.capabilities)) throw new Error('Could not load this list.');
  return data.capabilities;
}

const capabilitiesQuery = {
  queryKey: CAPABILITIES_KEY,
  queryFn: () => fetchCapabilities(),
  staleTime: 60_000,
  retry: 1,
};

/** Starts the read before the view opens: on hover and on focus. */
export function prefetchCapabilities(client: QueryClient) {
  void client.prefetchQuery(capabilitiesQuery);
}

/**
 * What Albatross can do for this user. `suggestions` are the few rows of an
 * empty Ask screen. `loading` is true until the server answers once.
 */
export function useCapabilities({ enabled = true, suggest = 4 } = {}) {
  // An offer is about one open item. The user can finish that item on Home or
  // beside the conversation, so the list is read again on each open and after each change.
  const client = useQueryClient();
  useEffect(
    () => onObligationChange(() => void client.invalidateQueries({ queryKey: CAPABILITIES_KEY })),
    [client],
  );
  const { data, isPending } = useQuery({ ...capabilitiesQuery, refetchOnMount: 'always', enabled });
  const rows = useMemo(() => data ?? generalCapabilities(), [data]);
  const suggestions = useMemo(() => suggestCapabilities(rows, suggest), [rows, suggest]);
  return { rows, suggestions, loading: enabled && isPending };
}

export interface StartDependencies {
  /** The path of the page that shows now. */
  pathname: string;
  push: (href: string) => void;
  /** Opens a link inside the app shell without a page load. */
  openInShell: (href: string) => void;
}

/** Does what the button says: sends the request to Ask, or opens the place. */
export function startCapability(start: CapabilityStart, deps: StartDependencies) {
  const inShell = deps.pathname === '/';
  if (start.kind === 'open') {
    if (inShell && start.href.startsWith('/?')) deps.openInShell(start.href);
    else deps.push(start.href);
    return;
  }
  const store = useClientStore.getState();
  // The request is about the whole account, not about the Area or Work in view.
  if (store.chatScopeKind !== 'global') store.setChatScope({ kind: 'global' });
  store.askAssistant(start.prompt);
  if (!inShell) deps.push('/?view=chat');
}

function openInShell(href: string) {
  // Beside the conversation, or in place of it when the window has no room for two.
  showPageBesideChat();
  window.history.pushState(window.history.state, '', href);
  // AppShell reads the address again on this event (components/palette/CommandPalette.tsx).
  window.dispatchEvent(new CustomEvent('lab86-mail:files-navigate'));
}

export function useStartCapability() {
  const router = useRouter();
  return useCallback(
    (start: CapabilityStart) =>
      startCapability(start, {
        pathname: window.location.pathname,
        push: (href) => router.push(href),
        openInShell,
      }),
    [router],
  );
}
