'use client';

import { AnimatePresence, MotionConfig, motion } from 'motion/react';
import dynamic from 'next/dynamic';
import { type CSSProperties, type ReactNode, useCallback, useEffect, useRef, useState } from 'react';
import { Group, Panel, Separator, useDefaultLayout } from 'react-resizable-panels';
import { AlbatrossCompanion } from '@/components/albatross/AlbatrossCompanion';
import { RecordMailboxesConnected } from '@/components/hosted/HostedOnboarding';
import {
  CalendarWaiting,
  MailWaiting,
  MessageLinesWaiting,
  PageWaiting,
} from '@/components/loading-ui/waiting';
import { NeedsYouArrivals } from '@/components/needs-you/NeedsYouArrivals';
import { NeedsYouPushLinks } from '@/components/needs-you/NeedsYouPushLinks';
import { CommandPalette } from '@/components/palette/CommandPalette';
import { BriefSkeleton } from '@/components/report/BriefSkeleton';
import { briefEditionIdFromSearch, requestBriefEdition } from '@/components/report/brief-edition-request';
import { SidebarProvider } from '@/components/ui/sidebar';
import { TooltipProvider } from '@/components/ui/tooltip';
import { useMediaQuery } from '@/hooks/use-media-query';
import { useIsMobile } from '@/hooks/use-mobile';
import { isWorkThreadOpen, mainSidebarOpen, useClientStore } from '@/lib/client-state';
import {
  areaIdFromSearch,
  hasPersistedPrimaryViewValue,
  normalizePrimaryView,
  type PrimaryView,
  primaryViewFromSearch,
  resolveInitialPrimaryView,
  workIdFromSearch,
} from '@/lib/shared/types';
import { onFrameOpen } from '@/lib/shell/frame-rows';
import { cn } from '@/lib/utils';
import { AssistantWorkspace } from './AssistantWorkspace';
import { KeepFrameLook } from './KeepFrameLook';
import { MobileNavigation } from './MobileNavigation';
import { showsReader } from './page-beside';
import { Rail } from './Rail';
import { ShortcutsBinding } from './ShortcutsBinding';
import { ShortcutsSheet } from './ShortcutsSheet';
import { SurfaceErrorBoundary } from './SurfaceErrorBoundary';
import {
  loadActivitySurface,
  loadAgentSurface,
  loadAlbatrossesSurface,
  loadAreaHome,
  loadAssistantAfterSurface,
  loadCalendarSurface,
  loadFilesSurface,
  loadInbox,
  loadNeedsYouSurface,
  loadTasksSurface,
  loadThreadView,
  loadToday,
  loadWorkThread,
  preloadNextSurfacesWhenIdle,
} from './surface-loaders';
import { WakeNudgeHost } from './WakeNudge';
import { WebSpeedReporter } from './WebSpeedReporter';

// A surface that has not loaded holds its place with the same paper and its own
// shape, so the shell does not move when the code lands.
function SurfacePaper({ children = <PageWaiting /> }: { children?: ReactNode }) {
  return (
    <div data-surface-loading className="h-full w-full bg-[var(--color-content)]">
      {children}
    </div>
  );
}
// The assistant is the largest part of the shell, and it floats over the page.
// It loads after the code of the surface and does not hold up the first paint.
const AIBarTrigger = dynamic(() => loadAssistantAfterSurface().then((mod) => mod.AIBarTrigger), {
  ssr: false,
});
const AssistantChat = dynamic(() => loadAssistantAfterSurface().then((mod) => mod.AssistantChat), {
  ssr: false,
});
const Today = dynamic(() => loadToday().then((mod) => mod.Today), {
  loading: () => <BriefSkeleton masthead />,
  ssr: false,
});
const Inbox = dynamic(() => loadInbox().then((mod) => mod.Inbox), {
  loading: () => (
    <SurfacePaper>
      <MailWaiting />
    </SurfacePaper>
  ),
  ssr: false,
});
const ThreadView = dynamic(() => loadThreadView().then((mod) => mod.ThreadView), {
  loading: () => (
    <SurfacePaper>
      <div className="px-5 pt-28">
        <MessageLinesWaiting />
      </div>
    </SurfacePaper>
  ),
  ssr: false,
});
const ActivitySurface = dynamic(() => loadActivitySurface().then((mod) => mod.ActivitySurface), {
  loading: () => <SurfacePaper />,
  ssr: false,
});
const AgentSurface = dynamic(() => loadAgentSurface().then((mod) => mod.AgentSurface), { ssr: false });
const AlbatrossesSurface = dynamic(() => loadAlbatrossesSurface().then((mod) => mod.AlbatrossesSurface), {
  loading: () => <SurfacePaper />,
  ssr: false,
});
const AreaHome = dynamic(() => loadAreaHome().then((mod) => mod.AreaHome), {
  loading: () => <SurfacePaper />,
  ssr: false,
});
const WorkThread = dynamic(() => loadWorkThread().then((mod) => mod.WorkThread), {
  loading: () => <SurfacePaper />,
  ssr: false,
});
const CalendarSurface = dynamic(() => loadCalendarSurface().then((mod) => mod.CalendarSurface), {
  loading: () => (
    <SurfacePaper>
      <CalendarWaiting />
    </SurfacePaper>
  ),
  ssr: false,
});
const FilesSurface = dynamic(() => loadFilesSurface().then((mod) => mod.FilesSurface), {
  loading: () => <SurfacePaper />,
  ssr: false,
});
const NeedsYouSurface = dynamic(() => loadNeedsYouSurface().then((mod) => mod.NeedsYouSurface), {
  loading: () => <SurfacePaper />,
  ssr: false,
});
const TasksSurface = dynamic(() => loadTasksSurface().then((mod) => mod.TasksSurface), {
  loading: () => <SurfacePaper />,
  ssr: false,
});

// Each visible-pane permutation gets its own persisted layout so the inbox
// doesn't snap to weird sizes when the reader or AI sidebar mounts/unmounts.
// The navigation rail is no longer part of this group — it's a shadcn Sidebar
// that collapses to an icon strip rather than unmounting.
/** The window fits the main sidebar, the thread rail, the conversation, and a region side by side. */
const WIDE_FOR_SIDEBAR_QUERY = '(min-width: 1680px)';

export function AppShell({
  clerkEnabled,
  userName,
  initialView,
}: {
  clerkEnabled: boolean;
  userName?: string;
  initialView?: PrimaryView;
}) {
  const railOpen = useClientStore((s) => s.railOpen);
  const railWidth = useClientStore((s) => s.railWidth);
  const setRailOpen = useClientStore((s) => s.setRailOpen);
  const selectedThreadId = useClientStore((s) => s.selectedThreadId);
  const setSelectedThread = useClientStore((s) => s.setSelectedThread);
  const primaryView = useClientStore((s) => s.primaryView);
  const setPrimaryView = useClientStore((s) => s.setPrimaryView);
  const composeMode = useClientStore((s) => s.compose.mode);
  const isMobile = useIsMobile();
  const [panelResizing, setPanelResizing] = useState(false);
  const mobileHistoryThreadRef = useRef<string | null>(null);
  const initialViewAppliedRef = useRef(false);
  // A tap on a row of the last visit, before this code was here.
  useEffect(
    () =>
      onFrameOpen((threadAccount, id) => useClientStore.setState({ threadAccount, selectedThreadId: id })),
    [],
  );
  const [hasSavedPrimaryView] = useState(() => hasPersistedPrimaryView());
  const normalizedPrimaryView = normalizePrimaryView(primaryView);
  const initialPrimaryView = resolveInitialPrimaryView(primaryView, initialView, hasSavedPrimaryView);
  const [bootView, setBootView] = useState<PrimaryView | null>(() =>
    initialPrimaryView !== normalizedPrimaryView ? initialPrimaryView : null,
  );
  const requestedPrimaryView = normalizePrimaryView(bootView ?? primaryView);
  const visiblePrimaryView =
    requestedPrimaryView === 'chat' ? (primaryView === 'chat' ? 'today' : primaryView) : requestedPrimaryView;
  const selectedWorkId = useClientStore((s) => s.selectedWorkId);
  const setSelectedWorkId = useClientStore((s) => s.setSelectedWorkId);
  const setSelectedAreaId = useClientStore((s) => s.setSelectedAreaId);
  // While a thread is open its rail takes the sidebar's place below 1680 px
  // (docs/albatross-threads.md, lead decision 3). The user may still open the
  // sidebar by hand for this visit; Back restores their usual choice.
  const threadOpen = isWorkThreadOpen({ primaryView: visiblePrimaryView, selectedWorkId });
  const wideForSidebar = useMediaQuery(WIDE_FOR_SIDEBAR_QUERY);
  const [sidebarOverride, setSidebarOverride] = useState(false);
  useEffect(() => {
    if (!threadOpen) setSidebarOverride(false);
  }, [threadOpen]);
  const sidebarOpen = mainSidebarOpen({
    railOpen,
    threadOpen: threadOpen && !isMobile,
    wide: wideForSidebar,
    override: sidebarOverride,
  });
  const onSidebarOpenChange = useCallback(
    (next: boolean) => {
      if (threadOpen && !wideForSidebar && !isMobile) {
        setSidebarOverride(next);
        if (next) setRailOpen(true);
        return;
      }
      setRailOpen(next);
    },
    [threadOpen, wideForSidebar, isMobile, setRailOpen],
  );
  const [deepLinkedView] = useState<PrimaryView | null>(() => {
    if (typeof window === 'undefined') return null;
    return primaryViewFromSearch(window.location.search);
  });
  // `?work=<id>` and `?area=<id>` address one Albatross or one Area directly,
  // so a link out of a notification or a brief opens the thing it names.
  const [deepLinkedWorkId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : workIdFromSearch(window.location.search),
  );
  const [deepLinkedAreaId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : areaIdFromSearch(window.location.search),
  );
  // `?brief=<id>` opens one edition of the Daily Brief on Today.
  const [deepLinkedBriefId] = useState<string | null>(() =>
    typeof window === 'undefined' ? null : briefEditionIdFromSearch(window.location.search),
  );
  // Capture lands on the new Albatross itself — the plan is the payoff for
  // dumping the thought, so the user should see it, not a list.
  const handleWorkCaptured = useCallback(
    (workId: string) => {
      setSelectedWorkId(workId);
      setPrimaryView('albatrosses');
    },
    [setPrimaryView, setSelectedWorkId],
  );

  // The Area Brief captures an area-bound intent, then hands it off here so the
  // dump→plan moment lands on Plans with that intent selected — same contract
  // as the global capture launcher, driven through client state.
  const pendingOpenIntentId = useClientStore((s) => s.pendingOpenIntentId);
  const setPendingOpenIntentId = useClientStore((s) => s.setPendingOpenIntentId);
  useEffect(() => {
    if (!pendingOpenIntentId) return;
    handleWorkCaptured(pendingOpenIntentId);
    setPendingOpenIntentId(null);
  }, [handleWorkCaptured, pendingOpenIntentId, setPendingOpenIntentId]);
  const pendingOpenWorkId = useClientStore((s) => s.pendingOpenWorkId);
  const setPendingOpenWorkId = useClientStore((s) => s.setPendingOpenWorkId);
  useEffect(() => {
    if (!pendingOpenWorkId) return;
    handleWorkCaptured(pendingOpenWorkId);
    setPendingOpenWorkId(null);
  }, [handleWorkCaptured, pendingOpenWorkId, setPendingOpenWorkId]);

  useEffect(() => {
    if (deepLinkedWorkId) {
      initialViewAppliedRef.current = true;
      setBootView(null);
      setSelectedWorkId(deepLinkedWorkId);
      setPrimaryView('albatrosses');
      return;
    }
    if (deepLinkedAreaId) {
      initialViewAppliedRef.current = true;
      setBootView(null);
      setSelectedAreaId(deepLinkedAreaId);
      setPrimaryView('areas');
      return;
    }
    if (deepLinkedBriefId) {
      initialViewAppliedRef.current = true;
      setBootView(null);
      requestBriefEdition(deepLinkedBriefId);
      setPrimaryView('today');
      return;
    }
    if (!deepLinkedView) return;
    initialViewAppliedRef.current = true;
    setBootView(null);
    setPrimaryView(deepLinkedView);
  }, [
    deepLinkedAreaId,
    deepLinkedBriefId,
    deepLinkedView,
    deepLinkedWorkId,
    setPrimaryView,
    setSelectedAreaId,
    setSelectedWorkId,
  ]);

  // The thread reader rides along with the mail-ish surfaces; calendar and
  // tasks keep their pane to themselves. Compose stays available everywhere.
  // Areas count as mail-ish: opening a thread from an area home slides the
  // reader in beside it instead of yanking the user back to the inbox.
  const mailish = showsReader(visiblePrimaryView);
  const readerVisible = !!(composeMode || (selectedThreadId && mailish));
  // A new thread clears a failure of the last one. A draft has no thread, and a
  // change of the selection must not mount its composer again.
  const readerBoundaryKey = composeMode ? 'compose' : (selectedThreadId ?? 'none');
  // Mail splits in place. Linked messages from Today and Areas remain sheets
  // so opening a source does not reflow the document being read.
  const readerSplit = !isMobile && readerVisible && visiblePrimaryView === 'mail';
  const readerSheet = !isMobile && readerVisible && !readerSplit;
  // Beside the chat the page half is too narrow for a list and a mail. The
  // open mail takes all of it, and the list returns when the mail closes.
  const chatBeside = useClientStore((s) => s.aiBarOpen && s.assistantPresentation === 'split');
  const readerSolo = readerSplit && chatBeside;
  const pageCovered = readerVisible && (isMobile || chatBeside);
  // The assistant has its own stable frame around these page/reader panes.
  const permutation = `i${readerSplit ? 't' : ''}`;
  const panelIds = ['inbox', ...(readerSplit ? ['reader'] : [])];
  const layoutStorage = typeof window !== 'undefined' && !isMobile ? window.localStorage : noopLayoutStorage;
  const { defaultLayout, onLayoutChanged } = useDefaultLayout({
    id: `lab86-mail-shell-v2:${permutation}`,
    panelIds,
    storage: layoutStorage,
  });

  useEffect(() => {
    if (!bootView && visiblePrimaryView !== primaryView) setPrimaryView(visiblePrimaryView);
  }, [bootView, primaryView, setPrimaryView, visiblePrimaryView]);

  useEffect(() => preloadNextSurfacesWhenIdle(visiblePrimaryView), [visiblePrimaryView]);

  useEffect(() => {
    if (!initialView || initialViewAppliedRef.current || deepLinkedView) return;

    const retryMs = [0, 150, 600, 1500];
    const timers = retryMs.map((delay, index) =>
      window.setTimeout(() => {
        const currentState = useClientStore.getState();
        const nextView = resolveInitialPrimaryView(
          currentState.primaryView,
          initialView,
          hasSavedPrimaryView,
        );
        if (nextView !== currentState.primaryView) currentState.setPrimaryView(nextView);
        if (index === retryMs.length - 1) {
          initialViewAppliedRef.current = true;
          setBootView(null);
        }
      }, delay),
    );

    return () => {
      for (const timer of timers) window.clearTimeout(timer);
    };
  }, [deepLinkedView, hasSavedPrimaryView, initialView]);

  useEffect(() => {
    if (!isMobile || !selectedThreadId || mobileHistoryThreadRef.current === selectedThreadId) return;
    window.history.pushState(
      {
        ...(window.history.state || {}),
        lab86MailMobileThread: selectedThreadId,
      },
      '',
    );
    mobileHistoryThreadRef.current = selectedThreadId;
  }, [isMobile, selectedThreadId]);

  useEffect(() => {
    if (!isMobile) return;
    const onPopState = () => {
      if (mobileHistoryThreadRef.current) {
        mobileHistoryThreadRef.current = null;
        setSelectedThread(null);
      }
    };
    window.addEventListener('popstate', onPopState);
    return () => window.removeEventListener('popstate', onPopState);
  }, [isMobile, setSelectedThread]);

  // One mounted tree across phone/desktop and every chat presentation. Changing
  // window width must not discard a conversation, file draft, or page scroll.
  return (
    // A reader that slides in only fades for a person who asked for less motion.
    <MotionConfig reducedMotion="user">
      <TooltipProvider delayDuration={isMobile ? 0 : 350}>
        <SidebarProvider
          open={sidebarOpen}
          onOpenChange={onSidebarOpenChange}
          style={{ '--sidebar-width': `${railWidth}px` } as CSSProperties}
          className="app-paper relative h-dvh overflow-hidden"
        >
          <Rail clerkEnabled={clerkEnabled} activeViewOverride={bootView ?? undefined} />
          {/* Drag handle to resize the expanded rail; hidden when collapsed to icons. */}
          {sidebarOpen && !isMobile ? <RailResizeHandle /> : null}
          <main className="relative flex h-dvh min-w-0 flex-1 flex-col overflow-hidden">
            <div data-workspace-panel className="workspace-panel">
              <ChatWorkspace mobile={isMobile} clerkEnabled={clerkEnabled} userName={userName}>
                {isMobile ? (
                  <MobileNavigation onSearch={() => useClientStore.getState().setPaletteOpen(true)} />
                ) : null}
                {/* SidebarProvider nests a 0ms TooltipProvider; restore the app's
              default delay for the reader/inbox content it wraps. */}
                <TooltipProvider delayDuration={350}>
                  <Group
                    orientation="horizontal"
                    defaultLayout={defaultLayout}
                    onLayoutChanged={onLayoutChanged}
                    data-panel-resizing={panelResizing || undefined}
                    data-reader-solo={readerSolo || undefined}
                    className="min-h-0 w-full flex-1"
                  >
                    <Panel
                      id="inbox"
                      defaultSize={panelIds.length === 1 ? '100%' : '40%'}
                      minSize={isMobile ? '0%' : '280px'}
                    >
                      <ReflowPanel>
                        <motion.div
                          animate={{
                            x: isMobile && readerVisible ? '-22%' : '0%',
                            opacity: isMobile && readerVisible ? 0.72 : 1,
                          }}
                          transition={{ duration: 0.26, ease: [0.16, 1, 0.3, 1] }}
                          className="h-full w-full"
                          aria-hidden={pageCovered || undefined}
                          inert={pageCovered}
                        >
                          <PrimarySurface view={visiblePrimaryView} selectedWorkId={selectedWorkId} />
                        </motion.div>
                      </ReflowPanel>
                    </Panel>

                    {readerSplit ? <ResizeSeparator onResizeStateChange={setPanelResizing} /> : null}
                    {readerSplit ? (
                      <Panel id="reader" defaultSize="40%" minSize="360px">
                        <ReflowPanel>
                          {/* Slide-in masks the thread's hydration moment. */}
                          <motion.div
                            key={selectedThreadId || 'compose'}
                            initial={{ x: 28, opacity: 0 }}
                            animate={{ x: 0, opacity: 1 }}
                            transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                            className="h-full min-w-0"
                          >
                            <SurfaceErrorBoundary key={readerBoundaryKey} surface="This conversation">
                              <ThreadView />
                            </SurfaceErrorBoundary>
                          </motion.div>
                        </ReflowPanel>
                      </Panel>
                    ) : null}
                  </Group>

                  {/* Off Mail there is no card to halve, so the thread visits as a
                sheet over the page. The surface underneath keeps its own
                width and stays usable — this is not a modal. */}
                  <AnimatePresence initial={false}>
                    {isMobile && readerVisible ? (
                      <motion.div
                        key="mobile-reader"
                        initial={{ x: '100%' }}
                        animate={{ x: 0 }}
                        exit={{ x: '100%' }}
                        transition={{ duration: 0.28, ease: [0.16, 1, 0.3, 1] }}
                        className="absolute inset-0 z-20 h-full w-full bg-[var(--color-bg)] shadow-[var(--shadow-pop)]"
                      >
                        <SurfaceErrorBoundary key={readerBoundaryKey} surface="This conversation">
                          <ThreadView />
                        </SurfaceErrorBoundary>
                      </motion.div>
                    ) : null}
                    {readerSheet ? (
                      <motion.div
                        key="reader-sheet"
                        initial={{ x: 32, opacity: 0 }}
                        animate={{ x: 0, opacity: 1 }}
                        exit={{ x: 32, opacity: 0 }}
                        transition={{ duration: 0.24, ease: [0.16, 1, 0.3, 1] }}
                        className={cn(
                          'absolute inset-y-0 right-0 z-30',
                          chatBeside ? 'w-full' : 'w-[min(560px,calc(100%-96px))]',
                        )}
                      >
                        <SurfaceErrorBoundary key={readerBoundaryKey} surface="This conversation">
                          <ThreadView variant="sheet" />
                        </SurfaceErrorBoundary>
                      </motion.div>
                    ) : null}
                  </AnimatePresence>
                </TooltipProvider>
              </ChatWorkspace>
            </div>
            <SurfaceErrorBoundary surface="The assistant" quiet>
              <AIBarTrigger />
            </SurfaceErrorBoundary>
            <AlbatrossCompanion />
            <WakeNudgeHost />
            <NeedsYouArrivals />
            <NeedsYouPushLinks />
          </main>
        </SidebarProvider>

        <CommandPalette />
        <ShortcutsSheet />
        <ShortcutsBinding />
        <RecordMailboxesConnected />
        <WebSpeedReporter />
        <KeepFrameLook />
      </TooltipProvider>
    </MotionConfig>
  );
}

function ChatWorkspace({
  children,
  mobile = false,
  clerkEnabled,
  userName,
}: {
  children: ReactNode;
  mobile?: boolean;
  clerkEnabled?: boolean;
  userName?: string;
}) {
  const open = useClientStore((s) => s.aiBarOpen);
  const presentation = useClientStore((s) => s.assistantPresentation);
  const setPresentation = useClientStore((s) => s.setAssistantPresentation);
  const setOpen = useClientStore((s) => s.setAiBarOpen);
  return (
    <AssistantWorkspace
      open={open}
      presentation={presentation}
      onPresentationChange={setPresentation}
      onClose={() => setOpen(false)}
      mobile={mobile}
      assistant={
        <SurfaceErrorBoundary surface="The assistant">
          <AssistantChat clerkEnabled={clerkEnabled} userName={userName} />
        </SurfaceErrorBoundary>
      }
    >
      <div className="relative flex h-full min-h-0 min-w-0 flex-col overflow-hidden">{children}</div>
    </AssistantWorkspace>
  );
}

function PrimarySurface({ view, selectedWorkId }: { view: PrimaryView; selectedWorkId?: string | null }) {
  switch (view) {
    case 'today':
      return (
        <SurfaceErrorBoundary surface="Today">
          <Today />
        </SurfaceErrorBoundary>
      );
    case 'agents':
      return (
        <SurfaceErrorBoundary surface="Agents">
          <AgentSurface />
        </SurfaceErrorBoundary>
      );
    case 'albatrosses':
      // One Albatross, as its own conversation, when the user picked one; otherwise the whole list.
      return (
        <SurfaceErrorBoundary surface="Albatrosses">
          {selectedWorkId ? (
            <WorkThread key={selectedWorkId} workId={selectedWorkId} />
          ) : (
            <AlbatrossesSurface />
          )}
        </SurfaceErrorBoundary>
      );
    case 'areas':
      // The area home page: mail, events, tasks, and context for the selected
      // area. Management/teach flows live in /settings?tab=areas now.
      return (
        <SurfaceErrorBoundary surface="Areas">
          {selectedWorkId ? <WorkThread key={selectedWorkId} workId={selectedWorkId} /> : <AreaHome />}
        </SurfaceErrorBoundary>
      );
    case 'activity':
      return (
        <SurfaceErrorBoundary surface="Activity">
          <ActivitySurface />
        </SurfaceErrorBoundary>
      );
    case 'notifications':
      return (
        <SurfaceErrorBoundary surface="Notifications">
          <NeedsYouSurface onOpenActivity={() => useClientStore.getState().setPrimaryView('activity')} />
        </SurfaceErrorBoundary>
      );
    case 'calendar':
      return (
        <SurfaceErrorBoundary surface="Calendar">
          <CalendarSurface />
        </SurfaceErrorBoundary>
      );
    case 'files':
      return (
        <SurfaceErrorBoundary surface="Files">
          <FilesSurface />
        </SurfaceErrorBoundary>
      );
    case 'tasks':
      // The board left the rail. It stays routable for saved links and for the
      // people who turn it back on in Settings.
      return (
        <SurfaceErrorBoundary surface="Tasks">
          <TasksSurface />
        </SurfaceErrorBoundary>
      );
    default:
      return (
        <SurfaceErrorBoundary surface="Mail">
          <Inbox />
        </SurfaceErrorBoundary>
      );
  }
}

function ReflowPanel({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <motion.div
      layout="size"
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className={cn('panel-reflow-surface h-full min-w-0 overflow-hidden', className)}
    >
      {children}
    </motion.div>
  );
}

const RAIL_MIN = 200;
const RAIL_MAX = 420;
const RAIL_DEFAULT = 240;
const noopLayoutStorage: Pick<Storage, 'getItem' | 'setItem'> = {
  getItem: () => null,
  setItem: () => undefined,
};

function hasPersistedPrimaryView() {
  if (typeof window === 'undefined') return false;
  try {
    return hasPersistedPrimaryViewValue(window.localStorage.getItem('lab86-mail-ui'));
  } catch {
    return false;
  }
}

// Drag handle living between the sidebar and the main content. It nudges the
// `--sidebar-width` CSS variable directly during the drag (so the resize is
// smooth and doesn't re-render the whole shell), then commits the final width
// to the store on release so it persists.
function RailResizeHandle() {
  const setRailWidth = useClientStore((s) => s.setRailWidth);
  const ref = useRef<HTMLButtonElement>(null);
  const [dragging, setDragging] = useState(false);
  // Detaches the window listeners of an in-flight drag; needed so an unmount
  // mid-drag doesn't leave pointermove/pointerup handlers (and the disabled
  // text selection) behind.
  const endDrag = useRef<(() => void) | null>(null);

  useEffect(() => () => endDrag.current?.(), []);

  const onPointerDown = (e: React.PointerEvent<HTMLButtonElement>) => {
    e.preventDefault();
    const wrapper = ref.current?.closest('[data-slot="sidebar-wrapper"]') as HTMLElement | null;
    if (!wrapper) return;
    const startX = e.clientX;
    const startW = useClientStore.getState().railWidth;
    let latest = startW;
    setDragging(true);
    document.body.style.userSelect = 'none';

    const onMove = (ev: PointerEvent) => {
      latest = Math.max(RAIL_MIN, Math.min(RAIL_MAX, startW + (ev.clientX - startX)));
      wrapper.style.setProperty('--sidebar-width', `${latest}px`);
    };
    const detach = () => {
      window.removeEventListener('pointermove', onMove);
      window.removeEventListener('pointerup', onUp);
      document.body.style.userSelect = '';
      endDrag.current = null;
    };
    const onUp = () => {
      detach();
      setDragging(false);
      setRailWidth(latest);
    };
    endDrag.current = detach;
    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
  };

  return (
    <button
      ref={ref}
      type="button"
      tabIndex={-1}
      aria-label="Resize navigation rail"
      data-dragging={dragging || undefined}
      onPointerDown={onPointerDown}
      onDoubleClick={() => setRailWidth(RAIL_DEFAULT)}
      title="Drag to resize. Double-click to reset."
      className="group absolute inset-y-0 left-[var(--sidebar-width)] z-20 hidden w-[6px] -translate-x-1/2 cursor-col-resize rounded-none bg-[var(--color-transparent)] p-0 outline-none md:block"
    >
      <span className="rail-resize-outline" aria-hidden />
    </button>
  );
}

function ResizeSeparator({ onResizeStateChange }: { onResizeStateChange: (resizing: boolean) => void }) {
  // A single interior divider; the shared workspace owns the outer edge.
  return (
    <Separator
      onPointerDown={() => {
        const endResize = () => {
          window.removeEventListener('pointerup', endResize);
          window.removeEventListener('blur', endResize);
          onResizeStateChange(false);
        };
        onResizeStateChange(true);
        window.addEventListener('pointerup', endResize);
        window.addEventListener('blur', endResize);
      }}
      className="group relative w-[6px] shrink-0 cursor-col-resize bg-[var(--color-transparent)] outline-none"
    >
      <span className="pointer-events-none absolute inset-0 bg-[var(--color-content)]" aria-hidden />
      <span
        className="pointer-events-none absolute bottom-0 left-1/2 top-0 w-px -translate-x-1/2 bg-[var(--color-border)]/70 transition-colors group-hover:bg-[var(--color-accent)] group-data-[separator-state=drag]:w-[2px] group-data-[separator-state=drag]:bg-[var(--color-accent)]"
        aria-hidden
      />
    </Separator>
  );
}
