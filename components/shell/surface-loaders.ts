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

// One chunk per surface. The shell's dynamic() calls and the preloader share
// these functions, so a preload makes the later render instant.
export const loadAgentSurface = () => import('@/components/agents/AgentSurface');
export const loadActivitySurface = () => import('@/components/albatross/ActivitySurface');
export const loadAlbatrossesSurface = () => import('@/components/albatross/AlbatrossesSurface');
export const loadAreaHome = () => import('@/components/albatross/AreaHome');
export const loadWorkThread = () => import('@/components/albatross/WorkThread');
export const loadCalendarSurface = () => import('@/components/calendar/CalendarSurface');
export const loadFilesSurface = () => import('@/components/files/FilesSurface');
export const loadInbox = () => import('@/components/inbox/Inbox');
export const loadNeedsYouSurface = () => import('@/components/needs-you/NeedsYouSurface');
export const loadToday = () => import('@/components/report/Today');
export const loadTasksSurface = () => import('@/components/tasks/TasksSurface');
export const loadThreadView = () => import('@/components/thread/ThreadView');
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
