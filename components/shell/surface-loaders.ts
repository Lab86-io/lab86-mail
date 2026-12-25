'use client';

import { useClientStore } from '@/lib/client-state';
import type { PrimaryView } from '@/lib/shared/types';
import { CHAT_RESTORE_WINDOW_MS, preloadChat } from '@/lib/shell/chat-preload';
import { afterFirstSurface, firstSurface } from '@/lib/shell/first-surface';
import {
  createSurfacePreloader,
  nextSurfaces,
  type SurfaceLoaders,
  whenBrowserIdle,
} from '@/lib/shell/surface-preload';
import { codeOf } from './code-surface';

// One chunk per surface. The shell and the preloader share these functions, so a
// preload makes the later render instant.
export const loadAgentSurface = codeOf(() => import('@/components/agents/AgentSurface'));
export const loadActivitySurface = codeOf(() => import('@/components/albatross/ActivitySurface'));
export const loadAlbatrossesSurface = codeOf(() => import('@/components/albatross/AlbatrossesSurface'));
export const loadAreaHome = codeOf(() => import('@/components/albatross/AreaHome'));
export const loadWorkThread = codeOf(() => import('@/components/albatross/WorkThread'));
export const loadCalendarSurface = codeOf(() => import('@/components/calendar/CalendarSurface'));
export const loadFilesSurface = codeOf(() => import('@/components/files/FilesSurface'));
export const loadInbox = codeOf(() => import('@/components/inbox/Inbox'));
export const loadNeedsYouSurface = codeOf(() => import('@/components/needs-you/NeedsYouSurface'));
export const loadToday = codeOf(() => import('@/components/report/Today'));
export const loadTasksSurface = codeOf(() => import('@/components/tasks/TasksSurface'));
export const loadThreadView = codeOf(() => import('@/components/thread/ThreadView'));
const loadAssistant = () => import('./AIBar');

/** Ask: its code, and the conversation that it opens. */
function loadAsk() {
  const { lastChatId, lastChatAt } = useClientStore.getState();
  if (lastChatAt && Date.now() - lastChatAt < CHAT_RESTORE_WINDOW_MS) preloadChat(lastChatId);
  return loadAssistant();
}

const loaders: SurfaceLoaders = {
  agents: loadAgentSurface,
  activity: loadActivitySurface,
  albatrosses: loadAlbatrossesSurface,
  areas: loadAreaHome,
  calendar: loadCalendarSurface,
  chat: loadAsk,
  files: loadFilesSurface,
  mail: () => Promise.all([loadInbox(), loadThreadView()]),
  notifications: loadNeedsYouSurface,
  tasks: loadTasksSurface,
  today: loadToday,
};

/** Starts the load of a surface. The rail calls it on hover and on keyboard focus. */
export const preloadSurface = createSurfacePreloader(loaders);

let firstSurfaceCode: Promise<unknown> = Promise.resolve();

/** Starts the code of the surface that this page load opens. The page calls it before the shell runs. */
export function startFirstSurface() {
  const { view, workOpen } = firstSurface(window.location.search, useClientStore.getState());
  // The list alone: the reader is half of the code of Mail, and no message is open yet.
  const load = workOpen ? loadWorkThread : view === 'mail' ? loadInbox : loaders[view];
  if (load) firstSurfaceCode = load().catch(() => undefined);
}

/**
 * The assistant is the largest part of the shell. It waits for the code of the
 * first surface, so the two do not share the network and the processor. An open
 * Ask panel does not wait.
 */
export function loadAssistantAfterSurface() {
  if (useClientStore.getState().aiBarOpen) return loadAssistant();
  return afterFirstSurface(firstSurfaceCode, (now) =>
    useClientStore.subscribe((state) => {
      if (state.aiBarOpen) now();
    }),
  ).then(loadAssistant);
}

/** After the current surface paints, loads the surfaces that come next most often. */
export function preloadNextSurfacesWhenIdle(view: PrimaryView) {
  return whenBrowserIdle(() => {
    if (view === 'mail') void loadThreadView().catch(() => undefined);
    for (const next of nextSurfaces(view)) preloadSurface(next);
  });
}
