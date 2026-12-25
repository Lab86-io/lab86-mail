import { useQueryClient } from '@tanstack/react-query';
import { useQuery_experimental as useConvexQuery } from 'convex/react';
import { useCallback, useMemo, useSyncExternalStore } from 'react';
import { useCapabilities } from '@/components/capabilities/use-capabilities';
import { api } from '@/convex/_generated/api';
import type { RankedCapability } from '@/lib/capabilities';

// The rows of an empty chat: two or three things that Albatross can do now.
// The capability list (lib/capabilities) puts them in order and names the
// user's own items. Before its first answer, the general rows show.

export interface AssistantSuggestion {
  id: string;
  /** The words on the row. */
  label: string;
  /** The request that goes to the chat. Without it the row opens `href`. */
  prompt?: string;
  href?: string;
}

export const SUGGESTION_LIMIT = 3;

/** One row of the capability list, as a row of the empty chat. */
export function suggestionOf({ id, label, start }: RankedCapability): AssistantSuggestion {
  return start.kind === 'ask' ? { id, label, prompt: start.prompt } : { id, label, href: start.href };
}

/** The rows for the page that the chat floats over. */
export function contextSuggestions(context: {
  scope: 'global' | 'area' | 'work';
  scopeLabel?: string | null;
  selectedMail?: number | null;
  mailSubject?: string | null;
  documentPhrases?: readonly string[] | null;
}): AssistantSuggestion[] | null {
  const rows = (labels: ReadonlyArray<string | readonly [string, string]>) =>
    labels.map((entry) => {
      const [label, prompt] = typeof entry === 'string' ? [entry, entry] : entry;
      return { id: label, label, prompt };
    });
  if (context.selectedMail != null)
    return context.selectedMail > 0
      ? rows([
          'Read these conversations and say what changed',
          'Draft replies where I owe an answer',
          'List the commitments and dates in these',
        ])
      : rows([
          'Show the messages that need my reply',
          'List the deadlines and decisions of this week',
          'Show the replies that I wait for in this Area',
        ]);
  if (context.documentPhrases?.length) return rows(context.documentPhrases);
  if (context.scope === 'work')
    return rows([
      ['Name the next concrete step', 'What is the next concrete step?'],
      [
        'Find the steps that are already done',
        'Check my connected sources. Which steps of this plan are already done?',
      ],
      [
        'Update the plan with my progress',
        'I have already made progress. Search my connected sources and update this plan.',
      ],
    ]);
  if (context.mailSubject)
    return rows([
      ['Say what they need from me', 'Read this conversation. What do they need from me, and by when?'],
      ['Draft my reply', 'Draft my reply to the latest message in this conversation. Do not send it.'],
      [
        'Tell me when they answer',
        'Watch for a reply to my last sent message in this conversation and tell me when it arrives.',
      ],
    ]);
  return null;
}

export function useCapabilitySuggestions(enabled: boolean): readonly AssistantSuggestion[] {
  const { suggestions } = useCapabilities({ enabled, suggest: SUGGESTION_LIMIT });
  return useMemo(() => suggestions.map(suggestionOf), [suggestions]);
}

/**
 * The subject of the open mail, from the copy that the reader already has: its
 * live query, which this one shares, or the fetched mail before that arrives.
 */
export function useOpenMailSubject(threadId: string | null, account: string | null): string | null {
  const live = useConvexQuery({
    query: api.liveMail.getThread,
    args: account && threadId ? { account, threadId } : 'skip',
  });
  const liveSubject = live.status === 'success' ? live.data?.subject?.trim() : '';
  const cache = useQueryClient().getQueryCache();
  const read = () => {
    if (!threadId) return null;
    for (const query of cache.findAll({ queryKey: ['thread'] })) {
      if (!query.queryKey.includes(threadId) || (account && !query.queryKey.includes(account))) continue;
      const subject = (query.state.data as { subject?: unknown } | undefined)?.subject;
      if (typeof subject === 'string' && subject.trim()) return subject.trim();
    }
    return null;
  };
  // Only a new answer can change the subject. The cache also reports a read that
  // starts while the reader draws, and a store must not change during a draw.
  const subscribe = useCallback(
    (notify: () => void) =>
      cache.subscribe((event) => {
        if (event.type === 'updated' && event.query.queryKey[0] === 'thread') notify();
      }),
    [cache],
  );
  const loaded = useSyncExternalStore(subscribe, read, () => null);
  return threadId ? liveSubject || loaded : null;
}
