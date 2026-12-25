import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useQuery_experimental as useConvexQuery } from 'convex/react';
import { useCallback, useSyncExternalStore } from 'react';
import { api } from '@/convex/_generated/api';

// The rows of an empty chat: two or three things that Albatross can do now.
// GET /api/capabilities puts them in order and names the user's own items.
// Without an answer from it, the general rows show.

export interface AssistantSuggestion {
  id: string;
  /** The words on the row. */
  label: string;
  /** The request that goes to the chat. Without it the row opens `href`. */
  prompt?: string;
  href?: string;
}

export const SUGGESTION_LIMIT = 3;

export const GENERAL_SUGGESTIONS: readonly AssistantSuggestion[] = [
  {
    id: 'first-today',
    label: 'Pick what comes first today',
    prompt: 'What needs me first today? Check deadlines and what is already in progress.',
  },
  {
    id: 'draft-reply',
    label: 'Draft the reply that waits longest',
    prompt: 'Who waits longest for my reply? Draft that reply and show it to me. Do not send it.',
  },
  {
    id: 'watch-reply',
    label: 'Find who did not answer me',
    prompt: 'Which emails that I sent this week still wait for an answer?',
  },
];

interface CapabilityRow {
  id?: unknown;
  group?: unknown;
  label?: unknown;
  state?: unknown;
  personal?: unknown;
  start?: { kind?: unknown; prompt?: unknown; href?: unknown };
}

const text = (value: unknown) => (typeof value === 'string' && value.trim() ? value.trim() : undefined);

/**
 * The rows to show: entries that work now, the user's own items first, and one
 * of each kind before a second of the same kind.
 */
export function suggestionsFromCapabilities(value: unknown, limit = SUGGESTION_LIMIT): AssistantSuggestion[] {
  if (!Array.isArray(value)) return [];
  const rows = (value as CapabilityRow[]).flatMap((row) => {
    const id = text(row?.id);
    const label = text(row?.label);
    const prompt = row?.start?.kind === 'ask' ? text(row.start.prompt) : undefined;
    const href = row?.start?.kind === 'open' ? text(row.start.href) : undefined;
    if (row?.state !== 'ready' || !id || !label || (!prompt && !href?.startsWith('/'))) return [];
    return [{ id, label, prompt, href, group: String(row.group ?? id), personal: row.personal === true }];
  });
  const own = [...rows].sort((a, b) => Number(b.personal) - Number(a.personal));
  const groups = new Set<string>();
  const first = own.filter((row) => {
    if (groups.has(row.group)) return false;
    groups.add(row.group);
    return true;
  });
  const chosen = [...first, ...own.filter((row) => !first.includes(row))].slice(0, limit);
  return chosen.map(({ id, label, prompt, href }) => ({ id, label, prompt, href }));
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
  const { data } = useQuery({
    queryKey: ['ask-suggestions'],
    queryFn: async () => {
      const response = await fetch('/api/capabilities');
      if (!response.ok) return [];
      const body = (await response.json()) as { capabilities?: unknown };
      return suggestionsFromCapabilities(body?.capabilities);
    },
    enabled,
    staleTime: 60_000,
    retry: false,
  });
  return data?.length ? data : GENERAL_SUGGESTIONS;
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
      if (!query.queryKey.includes(threadId)) continue;
      const subject = (query.state.data as { subject?: unknown } | undefined)?.subject;
      if (typeof subject === 'string' && subject.trim()) return subject.trim();
    }
    return null;
  };
  const subscribe = useCallback((notify: () => void) => cache.subscribe(notify), [cache]);
  const loaded = useSyncExternalStore(subscribe, read, () => null);
  return threadId ? liveSubject || loaded : null;
}
