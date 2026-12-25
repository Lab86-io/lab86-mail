import type { ShapeAction, ToolShape } from '@/lib/ai/tool-shapes';
import { toolActivityState } from '@/lib/albatross/teach-ui';
import { useClientStore } from '@/lib/client-state';
import type { PrimaryView } from '@/lib/shared/types';
import { ASSISTANT_SPLIT_MIN_WIDTH_PX } from './assistant-geometry';

// An item that the conversation is about opens beside the conversation, in
// the page half of the split. On a phone, or in a window that is too narrow
// for two panes, the chat steps aside and the page shows the item.

export function besideLayout(viewport: { mobile: boolean; width?: number }): 'split' | 'page' {
  return viewport.mobile || (viewport.width !== undefined && viewport.width < ASSISTANT_SPLIT_MIN_WIDTH_PX)
    ? 'page'
    : 'split';
}

function currentViewport() {
  if (typeof document === 'undefined') return { mobile: false };
  return {
    mobile: Boolean(window.matchMedia?.('(max-width: 767px)').matches),
    width: document.querySelector<HTMLElement>('[data-assistant-workspace]')?.clientWidth || undefined,
  };
}

/** Call this before an item opens from the chat. A closed chat stays closed. */
export function showPageBesideChat(viewport: { mobile: boolean; width?: number } = currentViewport()) {
  const state = useClientStore.getState();
  if (!state.aiBarOpen) return;
  if (besideLayout(viewport) === 'page') state.setAiBarOpen(false);
  else if (state.assistantPresentation !== 'split') state.setAssistantPresentation('split');
}

/** The pages that can show an open mail beside them. */
const READER_VIEWS: ReadonlySet<PrimaryView> = new Set<PrimaryView>(['mail', 'today', 'areas', 'agents']);

export function showsReader(view: PrimaryView): boolean {
  return READER_VIEWS.has(view);
}

/** The same, before a mail opens. A page with no reader gives its place to the inbox. */
export function showReaderBesideChat(viewport?: { mobile: boolean; width?: number }) {
  showPageBesideChat(viewport);
  const state = useClientStore.getState();
  if (!showsReader(state.primaryView)) state.setPrimaryView('mail');
}

const SUBJECT_ACTIONS: Partial<Record<ToolShape['kind'], ShapeAction['kind']>> = {
  thread: 'open_thread',
  event: 'open_event',
  document: 'open_document',
  // One saved file comes as a list of one.
  files: 'open_document',
};

/**
 * The one mail, event, or file that a reply is about, as the action that opens
 * it. A reply about several items has no single subject, so nothing opens. A
 * reply with a failed step keeps the chat in view, because it says what failed.
 */
export function conversationSubject(message: { role?: string; parts?: unknown[] } | undefined) {
  if (message?.role !== 'assistant') return null;
  const found = new Map<string, ShapeAction>();
  for (const value of message.parts ?? []) {
    const part = value as { type?: string; state?: string; output?: unknown; data?: ToolShape };
    if (part?.state && toolActivityState(part.state, part.output) === 'failed') return null;
    const shape = part?.type === 'data-tool-shape' ? part.data : undefined;
    const wanted = shape ? SUBJECT_ACTIONS[shape.kind] : undefined;
    if (!shape || !wanted) continue;
    // A list of files is a choice, not a subject.
    if (shape.kind === 'files' && shape.items.length !== 1) continue;
    const actions = [
      ...('actions' in shape && Array.isArray(shape.actions) ? shape.actions : []),
      ...(shape.kind === 'files' ? shape.items[0].actions : []),
      ...('item' in shape && shape.item && 'actions' in shape.item
        ? (shape.item.actions as ShapeAction[])
        : []),
    ];
    const open = actions.find((action) => action.kind === wanted);
    if (open) found.set(JSON.stringify(open), open);
  }
  return found.size === 1 ? [...found.values()][0] : null;
}
