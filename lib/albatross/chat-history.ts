import type { ChatSessionScope } from '../store/chat-sessions';

// Scope identity drives both the live transport and History. Selecting the
// same filings in a different order still refers to the same conversations.
export function chatScopeKey(scope?: ChatSessionScope) {
  return JSON.stringify([
    scope?.kind ?? 'global',
    scope?.areaId,
    scope?.workId,
    scope?.inboxLinkIds?.toSorted(),
  ]);
}

export function historyAction(
  currentKey: string,
  saved: ChatSessionScope | undefined,
  inboxName: string | null | undefined,
  automatic: boolean,
) {
  if (automatic && (saved?.kind ?? 'global') !== 'global') return 'ignore';
  if (saved?.inboxLinkIds && !inboxName) return 'read-only';
  if (chatScopeKey(saved) === currentKey) return 'resume';
  if (automatic) return 'ignore';
  return saved?.kind === 'area' && saved.areaId ? 'reattach' : 'read-only';
}

// A settled turn may still be waiting for the debounce when useChat swaps
// transports. Flush the captured save once, before the new chat takes over.
export function scheduleChatSave(save: () => void, replaced: () => boolean, delay = 600) {
  let pending = true;
  const timer = setTimeout(() => {
    pending = false;
    save();
  }, delay);
  return () => {
    if (!pending) return;
    clearTimeout(timer);
    pending = false;
    if (replaced()) save();
  };
}
