'use client';

import { useAuth } from '@clerk/nextjs';
import { useMutation } from 'convex/react';
import { Bell, CircleHelp, Clock3, ShieldCheck } from 'lucide-react';
import { useRouter } from 'next/navigation';
import { Component, type KeyboardEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import {
  ApprovalDecision,
  ApprovalDecisionPills,
  useApprovalView,
  useRetainedApprovals,
} from '@/components/albatross/ApprovalDecision';
import { DailyCheckin } from '@/components/albatross/DailyCheckin';
import { useNeedsYouOpenRequest } from '@/components/needs-you/data';
import { requestBriefEdition } from '@/components/report/brief-edition-request';
import { Button } from '@/components/ui/button';
import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';
import { APPROVAL_COPY, approvalDetailParts, approvalRowLine } from '@/lib/albatross/approval-decision';
import { useClientStore } from '@/lib/client-state';
import { cn } from '@/lib/utils';
import {
  filterNotificationItems,
  INITIAL_NOTIFICATION_VIEW,
  type NotificationAction,
  type NotificationFilter,
  type NotificationItem,
  type NotificationProjection,
  type NotificationViewState,
  notificationFilters,
  parseNotificationViewState,
} from './model';
import { useNotifications } from './useNotifications';

const glyphs = { question: CircleHelp, approval: ShieldCheck, checkin: Clock3, update: Bell };

function timeLabel(timestamp?: number) {
  if (!timestamp) return null;
  return new Intl.DateTimeFormat(undefined, {
    month: 'short',
    day: 'numeric',
    hour: 'numeric',
    minute: '2-digit',
  }).format(timestamp);
}

/** The line under an approval's title: who gets it, or what happened. */
function ApprovalRowWords({ item }: { item: NotificationItem }) {
  const view = useApprovalView(item.approval);
  if (!view) return null;
  return (
    <span
      className={cn(
        'mt-1 block text-[11.5px] leading-[1.45]',
        view.tone === 'done'
          ? 'font-medium text-[var(--color-text)]'
          : view.tone === 'hot'
            ? 'font-medium text-[var(--color-danger)]'
            : 'text-[var(--color-text-muted)]',
      )}
    >
      {view.line ?? approvalRowLine(item.body)}
    </span>
  );
}

/** Approve and Decline on the row, on hover or focus, while a press can reach the server. */
function ApprovalRowPills({ item }: { item: NotificationItem }) {
  const view = useApprovalView(item.approval);
  if (!item.approval || !view?.canDecide) return null;
  return (
    <ApprovalDecisionPills
      approval={item.approval}
      size="row"
      className="absolute bottom-3 right-3 hidden group-hover/row:flex group-focus-within/row:flex"
    />
  );
}

export interface NotificationsViewProps {
  projection: NotificationProjection;
  isLoading?: boolean;
  storageKey?: string;
  onRead: (item: NotificationItem) => Promise<void>;
  onDismiss: (item: NotificationItem) => Promise<void>;
  onAction: (action: NotificationAction) => Promise<void> | void;
  onOpenActivity?: () => void;
  /** Set when another surface asks for one item (a handoff's approval). */
  openRequest?: { id: string; at: number } | null;
  /** The clock for how long a decided row stays. */
  now?: number;
}

/** Pure presentation is shared with synthetic browser verification. */
export function NotificationsView({
  projection,
  isLoading = false,
  storageKey,
  onRead,
  onDismiss,
  onAction,
  onOpenActivity,
  openRequest,
  now = Date.now(),
}: NotificationsViewProps) {
  const [view, setView] = useState<NotificationViewState>(INITIAL_NOTIFICATION_VIEW);
  const [hydrated, setHydrated] = useState(false);
  const viewRef = useRef(view);
  const scrollTopRef = useRef(0);
  const pendingScrollRestore = useRef<number | null>(null);
  const listRef = useRef<HTMLDivElement>(null);
  const detailRef = useRef<HTMLElement>(null);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const busyRef = useRef(false);
  const retryRef = useRef<(() => Promise<void>) | null>(null);
  const actionEpoch = useRef(0);
  // The live queue drops a row at once. A row the user just decided stays to say what happened.
  const attentionItems = useRetainedApprovals(projection.attention, now);
  const allItems = [...attentionItems, ...projection.updates];
  const selected = allItems.find((item) => item.id === view.selectedId) || null;
  viewRef.current = { ...view, scrollTop: scrollTopRef.current };

  useEffect(() => {
    let restored = INITIAL_NOTIFICATION_VIEW;
    if (storageKey) {
      try {
        restored = parseNotificationViewState(sessionStorage.getItem(storageKey));
      } catch {
        /* Private mode may deny view-state storage. */
      }
    }
    setView(restored);
    scrollTopRef.current = restored.scrollTop;
    pendingScrollRestore.current = restored.scrollTop;
    viewRef.current = restored;
    setHydrated(true);
    return () => {
      if (storageKey) {
        try {
          sessionStorage.setItem(storageKey, JSON.stringify(viewRef.current));
        } catch {
          /* View-state persistence is optional; no user content is stored. */
        }
      }
    };
  }, [storageKey]);

  useEffect(() => {
    if (openRequest) setView((current) => ({ ...current, selectedId: openRequest.id }));
  }, [openRequest]);

  useEffect(() => {
    if (!hydrated || isLoading || pendingScrollRestore.current === null) return;
    const list = listRef.current;
    if (!list) return;
    let frame = 0;
    const observer = new ResizeObserver(() => scheduleRestore());
    const restore = () => {
      // The list may be hidden behind phone detail. Restore once it is visible
      // and actual rows have loaded, not against the shorter loading skeleton.
      if (list.clientHeight > 0 && pendingScrollRestore.current !== null) {
        list.scrollTop = pendingScrollRestore.current;
        scrollTopRef.current = list.scrollTop;
        viewRef.current = { ...viewRef.current, scrollTop: list.scrollTop };
        pendingScrollRestore.current = null;
        observer.disconnect();
      }
    };
    function scheduleRestore() {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(restore);
    }
    // A phone detail can become a split view without a selection change.
    // Observe visibility/size so widening the window also restores the list.
    observer.observe(list);
    scheduleRestore();
    return () => {
      observer.disconnect();
      cancelAnimationFrame(frame);
    };
  }, [hydrated, isLoading]);

  useEffect(() => {
    if (hydrated && storageKey) {
      try {
        sessionStorage.setItem(storageKey, JSON.stringify({ ...view, scrollTop: scrollTopRef.current }));
      } catch {
        /* Keep navigation usable without browser storage. */
      }
    }
  }, [hydrated, storageKey, view]);

  // Reading an update may remove it from an unread filter. Keep the selected
  // detail visible until the user goes back, without retaining stale contents.
  const filters = notificationFilters({ attention: [...attentionItems], updates: projection.updates });
  // A filter whose last item is gone must not leave an empty list with no way out.
  const activeFilter = filters.some((filter) => filter.value === view.filter) ? view.filter : 'all';
  const attention = filterNotificationItems([...attentionItems], activeFilter);
  const updates = filterNotificationItems(projection.updates, activeFilter);
  const visibleItems = [...attention, ...updates];
  const unreadUpdates = updates.filter((item) => item.unreadNotificationIds.length > 0);

  const applyFilter = (filter: NotificationFilter) => {
    scrollTopRef.current = 0;
    pendingScrollRestore.current = null;
    setView((current) => ({ ...current, filter, selectedId: null, scrollTop: 0 }));
    if (listRef.current) listRef.current.scrollTop = 0;
  };

  const perform = async (operation: () => Promise<void>, failure: string) => {
    if (busyRef.current) return;
    const epoch = ++actionEpoch.current;
    busyRef.current = true;
    setBusy(true);
    setError(null);
    retryRef.current = operation;
    try {
      await operation();
      if (epoch === actionEpoch.current) retryRef.current = null;
    } catch {
      if (epoch === actionEpoch.current) setError(failure);
    } finally {
      if (epoch === actionEpoch.current) {
        busyRef.current = false;
        setBusy(false);
      }
    }
  };

  const openItem = (item: NotificationItem) => {
    // Selection itself never resolves or dismisses an outstanding action.
    setView((current) => ({ ...current, selectedId: item.id, scrollTop: listRef.current?.scrollTop || 0 }));
    setError(null);
    // Reading is independent of explicit actions. A previous read in flight
    // must not prevent marking a newly opened item read.
    const epoch = ++actionEpoch.current;
    busyRef.current = false;
    setBusy(false);
    retryRef.current = null;
    if (item.unreadNotificationIds.length) {
      const operation = () => onRead(item);
      void operation().catch(() => {
        if (epoch === actionEpoch.current) {
          retryRef.current = operation;
          setError('Could not mark this notification read. Nothing has been resolved or dismissed.');
        }
      });
    }
    requestAnimationFrame(() => {
      if (window.matchMedia('(max-width: 1023px)').matches) detailRef.current?.focus();
    });
  };

  const goBack = () => {
    const previous = view.selectedId;
    setView((current) => ({ ...current, selectedId: null }));
    setError(null);
    actionEpoch.current++;
    busyRef.current = false;
    setBusy(false);
    retryRef.current = null;
    requestAnimationFrame(() => {
      if (listRef.current) listRef.current.scrollTop = viewRef.current.scrollTop;
      ((previous && rowRefs.current.get(previous)) || rowRefs.current.get(visibleItems[0]?.id))?.focus({
        preventScroll: true,
      });
    });
  };

  const onRowKey = (event: KeyboardEvent<HTMLButtonElement>, id: string) => {
    if (event.key === 'Escape' && selected) {
      event.preventDefault();
      goBack();
      return;
    }
    const index = visibleItems.findIndex((row) => row.id === id);
    const next =
      event.key === 'ArrowDown'
        ? Math.min(index + 1, visibleItems.length - 1)
        : event.key === 'ArrowUp'
          ? Math.max(index - 1, 0)
          : event.key === 'Home'
            ? 0
            : event.key === 'End'
              ? visibleItems.length - 1
              : -1;
    if (next >= 0) {
      event.preventDefault();
      rowRefs.current.get(visibleItems[next].id)?.focus();
    }
  };

  const section = (title: string, items: NotificationItem[], action?: ReactNode) =>
    items.length ? (
      <section aria-label={title}>
        <div className="flex items-baseline justify-between gap-3 border-b border-[var(--color-border)] px-5 pb-2 pt-6">
          <h2 className="text-[12px] font-semibold text-[var(--color-text-muted)]">{title}</h2>
          {action}
        </div>
        <ul>
          {items.map((item) => {
            const Glyph = glyphs[item.kind];
            return (
              <li
                key={item.id}
                className="group/row relative border-b border-[var(--color-list-divider,var(--color-border))]"
              >
                <button
                  type="button"
                  ref={(node) => {
                    if (node) rowRefs.current.set(item.id, node);
                    else rowRefs.current.delete(item.id);
                  }}
                  aria-current={selected?.id === item.id ? 'true' : undefined}
                  onClick={() => openItem(item)}
                  onKeyDown={(event) => onRowKey(event, item.id)}
                  className={cn(
                    'flex min-h-14 w-full items-start gap-3 rounded-ui px-5 py-3 text-left transition-colors hover:bg-[var(--color-hover-soft)] focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-ring)]',
                    selected?.id === item.id && 'bg-[var(--color-accent-soft)]',
                  )}
                >
                  <Glyph className="mt-0.5 size-4 shrink-0 text-[var(--color-text-muted)]" aria-hidden />
                  <span className="min-w-0 flex-1">
                    <span
                      className={cn(
                        'block text-[13px] leading-[1.45]',
                        item.attention || item.unread
                          ? 'font-medium text-[var(--color-text)]'
                          : 'text-[var(--color-text-muted)]',
                      )}
                    >
                      {item.title}
                    </span>
                    <span className="sr-only">{item.source}</span>
                    {item.approval ? (
                      <ApprovalRowWords item={item} />
                    ) : item.context ? (
                      <span className="mt-1 block truncate text-[11.5px] text-[var(--color-text-muted)]">
                        {item.context}
                      </span>
                    ) : item.kind === 'update' && item.createdAt ? (
                      <time
                        dateTime={new Date(item.createdAt).toISOString()}
                        className="mt-1 block text-[11.5px] text-[var(--color-text-muted)]"
                      >
                        {timeLabel(item.createdAt)}
                      </time>
                    ) : null}
                  </span>
                  {item.unread ? (
                    <span className="mt-1.5 size-1.5 shrink-0 rounded-full bg-[var(--color-text)]">
                      <span className="sr-only">Unread</span>
                    </span>
                  ) : null}
                </button>
                <ApprovalRowPills item={item} />
              </li>
            );
          })}
        </ul>
      </section>
    ) : null;

  return (
    <div
      className="flex h-full min-h-0 min-w-0 flex-col bg-[var(--color-content)]"
      data-notifications-workspace
    >
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-border)] bg-[var(--color-content)] px-5 py-3 sm:px-7">
        <h1 className="font-serif text-[20px] tracking-tight text-[var(--color-text)]">Notifications</h1>
        <p className="sr-only" aria-live="polite">
          {isLoading
            ? 'Finding what needs you…'
            : `${projection.attention.length} waiting on you, ${projection.unreadUpdates} unread updates`}
        </p>
        {filters.length ? (
          <fieldset className="flex min-w-0 flex-wrap items-center gap-1 border-0 p-0">
            <legend className="sr-only">Filter notifications</legend>
            {filters.map((filter) => {
              const active = activeFilter === filter.value;
              return (
                <button
                  key={filter.value}
                  type="button"
                  aria-pressed={active}
                  onClick={() => applyFilter(filter.value)}
                  className={cn(
                    'flex h-9 items-center gap-1.5 rounded-ui px-3 text-[12px] transition-colors focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[var(--color-ring)]',
                    active
                      ? 'bg-[var(--color-accent-soft)] font-medium text-[var(--color-accent)]'
                      : 'text-[var(--color-text-muted)] hover:bg-[var(--color-hover-soft)] hover:text-[var(--color-text)]',
                  )}
                >
                  {filter.label}
                </button>
              );
            })}
          </fieldset>
        ) : null}
        {onOpenActivity && (
          <Button variant="outline" size="sm" onClick={onOpenActivity} className="ml-auto shrink-0">
            Activity
          </Button>
        )}
      </header>
      {error && !selected ? (
        <p role="alert" className="px-5 pt-3 text-[12px] text-[var(--color-danger)] sm:px-7">
          {error}
        </p>
      ) : null}
      <div className="flex min-h-0 flex-1">
        <div
          ref={listRef}
          data-notifications-list
          onScroll={(event) => {
            if (pendingScrollRestore.current !== null) return;
            const scrollTop = event.currentTarget.scrollTop;
            scrollTopRef.current = scrollTop;
            // Preserve position without rendering on every scroll event.
            viewRef.current = { ...viewRef.current, scrollTop };
          }}
          className={cn(
            'min-h-0 w-full shrink-0 overflow-y-auto overscroll-contain',
            selected && 'hidden lg:block lg:w-[min(42%,440px)] lg:border-r lg:border-[var(--color-border)]',
          )}
        >
          <div className={cn(!selected && 'mx-auto max-w-3xl')}>
            {isLoading ? (
              <div role="status" className="space-y-6 px-5 py-8">
                <span className="sr-only">Loading notifications</span>
                {[0, 1, 2, 3, 4].map((key) => (
                  <div key={key} className="space-y-2">
                    <div className="h-3 w-4/5 rounded bg-[var(--color-control)]" />
                    <div className="h-2.5 w-1/2 rounded bg-[var(--color-control)]" />
                  </div>
                ))}
              </div>
            ) : (
              <>
                {visibleItems.length ? null : (
                  <p className="px-5 py-16 text-center font-serif text-[20px]">You’re caught up.</p>
                )}
                {section('Needs your attention', attention)}
                {section(
                  'Updates',
                  updates,
                  unreadUpdates.length > 0 ? (
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          for (const item of unreadUpdates) await onRead(item);
                        }, 'Could not mark these updates read. They are still unread.')
                      }
                      className="text-[11.5px] text-[var(--color-text-muted)] underline-offset-2 hover:text-[var(--color-text)] hover:underline disabled:opacity-60"
                    >
                      Mark all read
                    </button>
                  ) : null,
                )}
              </>
            )}
          </div>
        </div>
        {selected ? (
          <section
            ref={detailRef}
            tabIndex={-1}
            aria-label="Notification details"
            onKeyDown={(event) => {
              if (event.key === 'Escape') {
                event.preventDefault();
                goBack();
              }
            }}
            className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain outline-none"
          >
            <div className="mx-auto flex min-h-full max-w-[720px] flex-col px-5 py-5 sm:px-8 sm:py-7">
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2 mb-6 h-11 self-start lg:hidden"
                onClick={goBack}
              >
                Back to notifications
              </Button>
              <h2 className="text-[22px] font-medium leading-snug tracking-tight text-[var(--color-text)]">
                {selected.title}
              </h2>
              {selected.approval || !selected.context ? null : (
                <p className="mt-3 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
                  {selected.context}
                </p>
              )}
              {selected.kind === 'update' && selected.createdAt && (
                <time
                  className="mt-1 text-[11px] text-[var(--color-text-faint)]"
                  dateTime={new Date(selected.createdAt).toISOString()}
                >
                  {timeLabel(selected.createdAt)}
                </time>
              )}
              {selected.body ? (
                <p className="mt-5 whitespace-pre-wrap break-words text-[14px] leading-[1.75] text-[var(--color-text)]">
                  {selected.approval
                    ? approvalDetailParts(selected.body).what || selected.body
                    : selected.body}
                </p>
              ) : null}
              <div className="mt-6">
                {error && (
                  <div role="alert" className="mb-4 text-[12px] text-[var(--color-danger)]">
                    {error}{' '}
                    <Button
                      variant="ghost"
                      size="sm"
                      className="h-11"
                      disabled={busy}
                      onClick={() => {
                        if (retryRef.current)
                          void perform(
                            retryRef.current,
                            'Still could not save this change. Please try again.',
                          );
                      }}
                    >
                      Retry
                    </Button>
                  </div>
                )}
                {selected.approval ? (
                  <ApprovalDecision approval={selected.approval} note={APPROVAL_COPY.note} className="mb-3" />
                ) : null}
                <div className="flex flex-wrap items-center gap-2">
                  {selected.action && (
                    <Button
                      className="h-11"
                      variant={selected.approval ? 'ghost' : 'default'}
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          if (selected.action) await onAction(selected.action);
                        }, 'Could not open this action. Please try again.')
                      }
                    >
                      {selected.actionLabel}
                    </Button>
                  )}
                  {!selected.attention && selected.notificationIds.length > 0 && (
                    <Button
                      variant="ghost"
                      className="h-11"
                      disabled={busy}
                      onClick={() =>
                        void perform(async () => {
                          await onDismiss(selected);
                          // A slow dismissal must not close a different item
                          // the user opened while the request was in flight.
                          if (viewRef.current.selectedId === selected.id) goBack();
                        }, 'Could not dismiss this update. It is still here.')
                      }
                    >
                      Dismiss
                    </Button>
                  )}
                </div>
              </div>
            </div>
          </section>
        ) : null}
      </div>
    </div>
  );
}

/**
 * What an Albatross item's action does: open the Work, the Area, the check-in
 * dialog, a page, or a link. The Notifications page and the Needs you page
 * share it.
 */
export function useNotificationActions() {
  const router = useRouter();
  const openCheckin = useMutation(api.albatrossNotifications.openCheckin);
  const setPrimaryView = useClientStore((state) => state.setPrimaryView);
  const setSelectedWorkId = useClientStore((state) => state.setSelectedWorkId);
  const setSelectedAreaId = useClientStore((state) => state.setSelectedAreaId);
  const [checkinOpen, setCheckinOpen] = useState(false);
  const onAction = async (action: NotificationAction) => {
    if (action.kind === 'work') {
      setSelectedWorkId(action.workId);
      if (action.areaId) setSelectedAreaId(action.areaId);
      setPrimaryView('albatrosses');
    } else if (action.kind === 'area') {
      setSelectedAreaId(action.areaId);
      setPrimaryView('areas');
    } else if (action.kind === 'checkin') {
      await openCheckin({ checkinId: action.checkinId as Id<'albatrossDailyCheckins'> });
      setCheckinOpen(true);
    } else if (action.kind === 'url') {
      router.push(action.url);
    } else if (action.kind === 'view') {
      setPrimaryView(action.view);
    } else if (action.kind === 'today') {
      requestBriefEdition(action.reportId ?? null);
      setPrimaryView('today');
    } else {
      setPrimaryView(action.kind);
    }
  };
  return { onAction, checkinOpen, setCheckinOpen };
}

function ConnectedNotifications({ onOpenActivity }: { onOpenActivity?: () => void }) {
  const data = useNotifications();
  const { userId } = useAuth();
  const mark = useMutation(api.albatrossNotifications.markNotification);
  const setPrimaryView = useClientStore((state) => state.setPrimaryView);
  const { onAction, checkinOpen, setCheckinOpen } = useNotificationActions();
  const openRequest = useNeedsYouOpenRequest((state) => state.request);
  const clearOpenRequest = useNeedsYouOpenRequest((state) => state.clear);
  useEffect(() => {
    if (openRequest) clearOpenRequest();
  }, [openRequest, clearOpenRequest]);
  return (
    <>
      <NotificationsView
        {...data}
        openRequest={openRequest}
        storageKey={userId ? `albatross.notifications.v1:${userId}` : undefined}
        onRead={async (item) => {
          await Promise.all(
            item.unreadNotificationIds.map((id) =>
              mark({ notificationId: id as Id<'albatrossNotifications'>, status: 'read' }),
            ),
          );
        }}
        onDismiss={async (item) => {
          await Promise.all(
            item.notificationIds.map((id) =>
              mark({ notificationId: id as Id<'albatrossNotifications'>, status: 'dismissed' }),
            ),
          );
        }}
        onAction={onAction}
        onOpenActivity={onOpenActivity || (() => setPrimaryView('activity'))}
      />
      <DailyCheckin checkin={data.checkin} open={checkinOpen} onOpenChange={setCheckinOpen} />
    </>
  );
}

class NotificationsBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  render() {
    if (this.state.failed)
      return (
        <div role="alert" className="p-7">
          <h1 className="font-serif text-2xl">Notifications</h1>
          <p className="my-4 text-sm text-[var(--color-text-muted)]">
            Could not load notifications. Your pending decisions have not changed.
          </p>
          <Button variant="outline" className="h-11" onClick={() => this.setState({ failed: false })}>
            Retry
          </Button>
        </div>
      );
    return this.props.children;
  }
}

export function NotificationsSurface({ onOpenActivity }: { onOpenActivity?: () => void } = {}) {
  return (
    <NotificationsBoundary>
      <ConnectedNotifications onOpenActivity={onOpenActivity} />
    </NotificationsBoundary>
  );
}
