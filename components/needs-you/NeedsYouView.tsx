'use client';

import { ArrowUpRight } from 'lucide-react';
import { Fragment, type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { useRetainedApprovals } from '@/components/albatross/ApprovalDecision';
import { appItemActionDeps } from '@/components/item-actions/deps';
import { ItemDialogHost, type ItemDialogRequest } from '@/components/item-actions/ItemDialogs';
import type { NotificationAction, NotificationItem } from '@/components/notifications/model';
import { Button } from '@/components/ui/button';
import { decideApproval } from '@/lib/albatross/approval-decision';
import type { ItemAction, RemindOption } from '@/lib/item-actions/contract';
import { failureText, type ItemActionDeps, runItemAction } from '@/lib/item-actions/run';
import type {
  ObligationAction,
  ObligationActionResponse,
  ObligationAlbatrossResponse,
  ObligationDraftResponse,
  ObligationReplyResponse,
  ObligationView,
} from '@/lib/obligations/contract';
import { NEWER_MAIL } from '@/lib/obligations/contract';
import {
  groupNeedsYou,
  isClosedObligation,
  type LaterOption,
  type NeedsYouGroup,
  needsYouSummary,
  withObligationOverrides,
} from '@/lib/obligations/groups';
import { actionToastTitle, canSendReply } from '@/lib/obligations/labels';
import { cn } from '@/lib/utils';
import { useReadMail } from './data';
import { entryActions, entrySubject, laterFor } from './entryActions';
import { AlbatrossDetail, type DraftState, EmptyDetail, ObligationDetail } from './NeedsYouDetail';
import { ClosedGroupHead, GroupHead, type NeedsYouListEntry, NeedsYouRow } from './NeedsYouRow';
import { predictedObligation } from './useObligationActions';

/** A group shows this many rows, then "Show N more". */
export const NEEDS_YOU_ROW_CAP = 20;
/** "Copied" stays on the button this long. */
export const COPIED_MS = 2000;

/** The toasts of the page. The default uses sonner; tests pass a record. */
export interface NeedsYouNotifier {
  undo(input: { title: string; description?: string; until: number; onUndo: () => Promise<void> }): void;
  info(message: string, description?: string): void;
  error(message: string): void;
}

export const sonnerNeedsYouNotifier: NeedsYouNotifier = {
  undo: ({ title, description, until, onUndo }) =>
    toast(title, {
      description,
      duration: Math.max(1_000, until - Date.now()),
      action: {
        label: 'Undo',
        onClick: () => {
          void onUndo().catch((error: unknown) =>
            toast.error(error instanceof Error ? error.message : 'Could not undo this.'),
          );
        },
      },
    }),
  info: (message, description) => toast(message, description ? { description } : undefined),
  error: (message) => toast.error(message),
};

function defaultCopy(text: string): Promise<void> {
  return navigator.clipboard.writeText(text);
}

export interface NeedsYouViewProps {
  items: readonly ObligationView[];
  extras: readonly NotificationItem[];
  timezone: string;
  now: number;
  isLoading?: boolean;
  storageKey?: string;
  /** Set by the arrival toast: open this item. */
  openRequest?: { id: string; at: number } | null;
  onObligationAction: (
    obligation: ObligationView,
    action: ObligationAction,
  ) => Promise<ObligationActionResponse>;
  onLoadDraft: (obligation: ObligationView) => Promise<ObligationDraftResponse>;
  onSendReply: (obligation: ObligationView, body: string) => Promise<ObligationReplyResponse>;
  onOpenSource: (obligation: ObligationView) => void;
  onAlbatrossAction: (action: NotificationAction) => Promise<void> | void;
  /** "Start in Albatross": the response names the Albatross to open. */
  onStartAlbatross: (
    obligation: ObligationView,
    instruction?: string,
  ) => Promise<ObligationAlbatrossResponse>;
  /** Opens one Albatross thread: "Open thread", and after a start. */
  onOpenWork: (workId: string) => void;
  onOpenActivity?: () => void;
  notify?: NeedsYouNotifier;
  copyText?: (text: string) => Promise<void>;
  /** The app behind the actions that the page does not do itself. */
  deps?: ItemActionDeps;
}

type ListGroup = NeedsYouGroup<NotificationItem> & { shown: NeedsYouListEntry[] };

function isEditable(target: EventTarget | null): boolean {
  const node = target as HTMLElement | null;
  if (!node || typeof node.tagName !== 'string') return false;
  return node.tagName === 'TEXTAREA' || node.tagName === 'INPUT' || node.isContentEditable === true;
}

function restoreSelected(storageKey: string | undefined): string | null {
  if (!storageKey) return null;
  try {
    const raw = sessionStorage.getItem(storageKey);
    const value = raw ? JSON.parse(raw) : null;
    return typeof value?.selectedId === 'string' && value.selectedId.length < 600 ? value.selectedId : null;
  } catch {
    return null;
  }
}

/**
 * The Needs you page: the list with its groups, the detail, the actions with
 * Undo, and the keys. Pure in the sense of the Notifications view: every
 * side effect is a prop, so the preview and the tests drive it.
 */
/** The counts after "3 now". A zero says nothing, so it is left out. */
export function summaryRest({ now, open, closedToday }: { now: number; open: number; closedToday: number }) {
  const parts = [
    open > now ? `${open} open` : '',
    closedToday > 0 ? `${closedToday} closed today` : '',
  ].filter(Boolean);
  return `${now > 0 && parts.length > 0 ? ', ' : ''}${parts.join(', ')}`;
}

export function NeedsYouView({
  items,
  extras,
  timezone,
  now,
  isLoading = false,
  storageKey,
  openRequest,
  onObligationAction,
  onLoadDraft,
  onSendReply,
  onOpenSource,
  onAlbatrossAction,
  onStartAlbatross,
  onOpenWork,
  onOpenActivity,
  notify = sonnerNeedsYouNotifier,
  copyText = defaultCopy,
  deps = appItemActionDeps,
}: NeedsYouViewProps) {
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [closedOpen, setClosedOpen] = useState(false);
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(() => new Set());
  const [overrides, setOverrides] = useState<ReadonlyMap<string, ObligationView>>(() => new Map());
  const [drafts, setDrafts] = useState<ReadonlyMap<string, DraftState>>(() => new Map());
  const readMail = useReadMail(items);
  const [copiedId, setCopiedId] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  // The failure belongs to one item: its row or its detail says it, and only there is Retry.
  const [error, setError] = useState<{ id: string; text: string } | null>(null);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [laterOpen, setLaterOpen] = useState(false);
  const rowRefs = useRef(new Map<string, HTMLButtonElement>());
  const detailRef = useRef<HTMLElement>(null);
  const copiedTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const retryRef = useRef<{ id: string; operation: () => Promise<void> } | null>(null);
  const handledRequest = useRef<number | null>(null);
  const draftRequests = useRef(new Set<string>());

  useEffect(() => {
    const restored = restoreSelected(storageKey);
    if (restored) setSelectedId(restored);
  }, [storageKey]);
  useEffect(() => {
    if (!storageKey) return;
    try {
      sessionStorage.setItem(storageKey, JSON.stringify({ selectedId }));
    } catch {
      /* View state is optional. */
    }
  }, [storageKey, selectedId]);
  useEffect(() => {
    if (!openRequest || handledRequest.current === openRequest.at) return;
    handledRequest.current = openRequest.at;
    setSelectedId(openRequest.id);
    setError(null);
  }, [openRequest]);
  useEffect(
    () => () => {
      if (copiedTimer.current) clearTimeout(copiedTimer.current);
    },
    [],
  );

  // What the user just did shows at once; the server row replaces it when it
  // catches up.
  const merged = useMemo(() => withObligationOverrides(items, overrides), [items, overrides]);
  // A row the user just decided stays to say what happened. The counts leave it out.
  const shownExtras = useRetainedApprovals(extras, now);
  const groups = useMemo(
    () => groupNeedsYou(merged, shownExtras, now, timezone),
    [merged, shownExtras, now, timezone],
  );
  const summary = useMemo(
    () => needsYouSummary(groupNeedsYou(merged, extras, now, timezone)),
    [merged, extras, now, timezone],
  );
  const listGroups: ListGroup[] = useMemo(
    () =>
      groups.map((group) => ({
        ...group,
        shown:
          group.id === 'closed_today' && !closedOpen
            ? []
            : expanded.has(group.id)
              ? group.entries
              : group.entries.slice(0, NEEDS_YOU_ROW_CAP),
      })),
    [groups, closedOpen, expanded],
  );
  const flat = useMemo(() => listGroups.flatMap((group) => group.shown), [listGroups]);
  const allEntries = useMemo(() => groups.flatMap((group) => group.entries), [groups]);
  const selected = allEntries.find((entry) => entry.id === selectedId) ?? null;
  // The same times as in the row: none after an invitation or a meeting starts.
  const later = useMemo(
    () => (selected?.type === 'obligation' ? laterFor(selected.obligation, { now, timezone }) : []),
    [selected, now, timezone],
  );
  // The row that has the focus is the one in the tab order, so Tab goes from it to its own actions.
  const focusable =
    [focusedId, selectedId].find((id) => id && flat.some((entry) => entry.id === id)) ?? flat[0]?.id ?? null;
  const hasOpenItems = groups.some((group) => group.id !== 'closed_today');

  const applyOverride = useCallback((obligation: ObligationView) => {
    setOverrides((current) => new Map(current).set(obligation.id, obligation));
  }, []);

  const selectAfter = useCallback(
    (id: string) => {
      if (selectedId !== id) return;
      const index = flat.findIndex((entry) => entry.id === id);
      const next = flat[index + 1] ?? flat[index - 1] ?? null;
      setSelectedId(next && next.id !== id ? next.id : null);
    },
    [flat, selectedId],
  );

  const focusRow = useCallback((id: string | null) => {
    if (!id) return;
    setFocusedId(id);
    rowRefs.current.get(id)?.focus({ preventScroll: false });
  }, []);

  const open = useCallback((entry: NeedsYouListEntry) => {
    setSelectedId(entry.id);
    setFocusedId(entry.id);
    setError(null);
    setLaterOpen(false);
    if (typeof window !== 'undefined' && window.matchMedia?.('(max-width: 1023px)').matches) {
      requestAnimationFrame(() => detailRef.current?.focus());
    }
  }, []);

  const goBack = useCallback(() => {
    const previous = selectedId;
    setSelectedId(null);
    setError(null);
    setLaterOpen(false);
    if (typeof requestAnimationFrame === 'function') {
      requestAnimationFrame(() => focusRow(previous ?? flat[0]?.id ?? null));
    }
  }, [selectedId, flat, focusRow]);

  const move = useCallback(
    (from: string | null, step: number | 'home' | 'end') => {
      if (!flat.length) return;
      const index = flat.findIndex((entry) => entry.id === from);
      const target =
        step === 'home'
          ? 0
          : step === 'end'
            ? flat.length - 1
            : Math.min(flat.length - 1, Math.max(0, (index < 0 ? -1 : index) + step));
      focusRow(flat[target]?.id ?? null);
    },
    [flat, focusRow],
  );

  const perform = useCallback(
    async (id: string, operation: () => Promise<void>, failure: string): Promise<string | null> => {
      if (busyId) return failure;
      setBusyId(id);
      setError(null);
      retryRef.current = { id, operation };
      try {
        await operation();
        retryRef.current = null;
        return null;
      } catch (caught) {
        const text = caught instanceof Error && caught.message ? caught.message : failure;
        // A newer mail came. The next send must be a new decision, so there is no Retry.
        if (text === NEWER_MAIL) retryRef.current = null;
        setError({ id, text });
        return text;
      } finally {
        setBusyId(null);
      }
    },
    [busyId],
  );

  const close = useCallback(
    (obligation: ObligationView, action: ObligationAction, title: string, description?: string) =>
      perform(
        obligation.id,
        async () => {
          // A private change shows at once. A failure puts the item back, and `perform` says why.
          const predicted = predictedObligation(obligation, action, Date.now());
          if (predicted) applyOverride(predicted);
          const response = await onObligationAction(obligation, action).catch((caught: unknown) => {
            if (predicted) applyOverride(obligation);
            throw caught;
          });
          applyOverride(response.obligation);
          selectAfter(obligation.id);
          const until = response.undoUntil;
          if (until && until > Date.now()) {
            notify.undo({
              title,
              description,
              until,
              onUndo: async () => {
                const undone = await onObligationAction(obligation, { action: 'undo' });
                applyOverride(undone.obligation);
              },
            });
          } else notify.info(title, description);
        },
        'Could not save this change. Nothing has changed.',
      ),
    [perform, onObligationAction, applyOverride, selectAfter, notify],
  );

  const done = useCallback(
    (obligation: ObligationView) => {
      const action: ObligationAction = { action: 'done' };
      return close(
        obligation,
        action,
        actionToastTitle(action),
        canSendReply(obligation) ? 'No reply sent.' : undefined,
      );
    },
    [close],
  );
  const snooze = useCallback(
    (obligation: ObligationView, option: Pick<LaterOption, 'label' | 'until'>) => {
      const action: ObligationAction = { action: 'later', until: option.until };
      const when = option.label.replace(/^Remind me /, '');
      return close(
        obligation,
        action,
        'Put off',
        `Back ${/^(Later|Tomorrow|Next)/.test(when) ? when.toLowerCase() : /^[A-Z]/.test(when) ? `on ${when}` : when}.`,
      );
    },
    [close],
  );
  const notMine = useCallback(
    (obligation: ObligationView) => {
      const action: ObligationAction = { action: 'not_mine' };
      return close(obligation, action, actionToastTitle(action), 'This thread will not ask you again.');
    },
    [close],
  );
  const rsvp = useCallback(
    (obligation: ObligationView, response: 'yes' | 'no' | 'maybe') => {
      const action: ObligationAction = { action: 'rsvp', response };
      return close(obligation, action, actionToastTitle(action), 'Your answer went to the calendar.');
    },
    [close],
  );
  // The row stays open until the run reports the step done; the thread opens.
  const startAlbatross = useCallback(
    (obligation: ObligationView, instruction?: string) =>
      perform(
        obligation.id,
        async () => {
          const response = await onStartAlbatross(obligation, instruction);
          applyOverride(response.obligation);
          notify.info(
            response.created ? 'Started a new Albatross' : 'Started in Albatross',
            response.obligation.workTitle?.trim() || undefined,
          );
          onOpenWork(response.workId);
        },
        'Could not start this in Albatross. Nothing has changed.',
      ),
    [perform, onStartAlbatross, applyOverride, notify, onOpenWork],
  );
  // Retry sends the words that are on the screen then, not the words of the first try.
  const shownDrafts = useRef(drafts);
  shownDrafts.current = drafts;
  const sendReply = useCallback(
    (obligation: ObligationView) => {
      const words = () => shownDrafts.current.get(obligation.id)?.body.trim();
      if (!words()) return;
      return perform(
        obligation.id,
        async () => {
          const body = words();
          if (!body) throw new Error('Write the reply first.');
          const response = await readMail.send(obligation, (item) => onSendReply(item, body));
          applyOverride(response.obligation);
          selectAfter(obligation.id);
          const until = response.undoUntil;
          if (until && until > Date.now()) {
            notify.undo({
              title: 'Replied',
              description: 'Sent in the thread.',
              until,
              onUndo: async () => {
                const undone = await onObligationAction(obligation, { action: 'undo' });
                applyOverride(undone.obligation);
              },
            });
          } else notify.info('Replied', 'Sent in the thread.');
        },
        'Could not send the reply. The draft is still here.',
      );
    },
    [perform, onSendReply, readMail, applyOverride, selectAfter, notify, onObligationAction],
  );
  const copy = useCallback(
    (obligation: ObligationView) => {
      const value = obligation.code?.value.replace(/\s+/g, '');
      if (!value) return;
      void copyText(value).then(
        () => {
          setCopiedId(obligation.id);
          if (copiedTimer.current) clearTimeout(copiedTimer.current);
          copiedTimer.current = setTimeout(() => setCopiedId(null), COPIED_MS);
        },
        () => notify.error('Could not copy the code.'),
      );
    },
    [copyText, notify],
  );
  const albatross = useCallback(
    (item: NotificationItem) => {
      if (!item.action) return;
      const action = item.action;
      return perform(
        item.id,
        async () => {
          await onAlbatrossAction(action);
        },
        'Could not open this. Please try again.',
      );
    },
    [perform, onAlbatrossAction],
  );

  // A reply opens with its prepared draft. One request for each item; the
  // answer lands by id, so a re-render never cancels it.
  useEffect(() => {
    if (!selected || selected.type !== 'obligation') return;
    const { obligation } = selected;
    if (!canSendReply(obligation) || isClosedObligation(obligation)) return;
    if (drafts.has(obligation.id) || draftRequests.current.has(obligation.id)) return;
    draftRequests.current.add(obligation.id);
    readMail.open(obligation);
    setDrafts((current) =>
      new Map(current).set(obligation.id, { status: 'loading', to: [], body: '', edited: false }),
    );
    onLoadDraft(obligation).then(
      (response) => {
        setDrafts((current) =>
          new Map(current).set(obligation.id, {
            status: 'ready',
            to: response.draft.to,
            body: response.draft.body,
            edited: false,
          }),
        );
      },
      () => {
        setDrafts((current) =>
          new Map(current).set(obligation.id, { status: 'error', to: [], body: '', edited: false }),
        );
      },
    );
  }, [selected, drafts, onLoadDraft, readMail]);

  const minute = Math.floor(now / 60_000) * 60_000;
  const clock = useMemo(() => ({ now: minute, timezone }), [minute, timezone]);
  const [asking, setAsking] = useState<(ItemDialogRequest & { entry: NeedsYouListEntry }) | null>(null);

  /** One action of one row, or of the open item. An answer and an instruction wait for their dialog. */
  const run = (entry: NeedsYouListEntry, action: ItemAction, option?: RemindOption) => {
    const item = entrySubject(entry);
    if (action.approval === 'confirm' && item) return setAsking({ entry, item, action });
    if (entry.type === 'albatross' && (action.id === 'answer' || action.id === 'open_work'))
      return void albatross(entry.item);
    if (entry.type === 'obligation') {
      const { obligation } = entry;
      switch (action.id) {
        case 'reply':
        case 'open_draft':
          // The prepared draft is in the detail, with its Send button.
          return canSendReply(obligation) ? open(entry) : onOpenSource(obligation);
        case 'copy_code':
          return copy(obligation);
        case 'done':
          return void done(obligation);
        case 'not_mine':
          return void notMine(obligation);
        case 'remind':
          return option ? void snooze(obligation, option) : undefined;
        case 'prepare':
        case 'check_impact':
          return void startAlbatross(obligation);
        case 'open_work':
          return obligation.workId ? onOpenWork(obligation.workId) : undefined;
        case 'open_mail':
          return onOpenSource(obligation);
      }
    }
    if (item)
      runItemAction(item, action, deps, option ? { option } : {}).catch((caught: unknown) =>
        notify.error(failureText(action, caught)),
      );
  };

  /** Cmd+Enter: the first button of the detail. The detail shows the whole reply or event, so it is the approval. */
  const primary = (entry: NeedsYouListEntry) => {
    if (entry.type === 'albatross') {
      if (entry.item.approval) return void decideApproval(entry.item.approval, 'approve');
      return void albatross(entry.item);
    }
    const { obligation } = entry;
    if (isClosedObligation(obligation)) return;
    if (canSendReply(obligation)) return void sendReply(obligation);
    if (obligation.kind === 'rsvp') return void rsvp(obligation, 'yes');
    const [best] = entryActions(entry, clock);
    if (best) run(entry, best);
  };

  /** The press on the button of the dialog. The answer is the reason of a failure, or null. */
  const confirm = async (instruction?: string): Promise<string | null> => {
    if (!asking) return null;
    const { entry, item, action } = asking;
    if (entry.type === 'obligation') {
      if (action.id === 'ask') return startAlbatross(entry.obligation, instruction);
      const response = ({ accept: 'yes', maybe: 'maybe', decline: 'no' } as const)[action.id as 'accept'];
      if (response) return rsvp(entry.obligation, response);
    }
    return runItemAction(item, action, deps, { confirmed: true, instruction }).then(
      () => null,
      (caught: unknown) => failureText(action, caught),
    );
  };

  const actOnKey = useCallback(
    (event: KeyboardEvent<HTMLElement>, entry: NeedsYouListEntry | null): boolean => {
      if (!entry || entry.type !== 'obligation' || isClosedObligation(entry.obligation)) return false;
      if (event.key === 'e') {
        void done(entry.obligation);
        return true;
      }
      if (event.key === 'l') {
        if (entry.obligation.kind === 'code') return false;
        open(entry);
        setLaterOpen(true);
        return true;
      }
      return false;
    },
    [done, open],
  );

  const onRowKey = (event: KeyboardEvent<HTMLElement>, entry: NeedsYouListEntry) => {
    if (event.metaKey || event.ctrlKey || event.altKey) return;
    let handled = true;
    switch (event.key) {
      case 'ArrowDown':
      case 'j':
        move(entry.id, 1);
        break;
      case 'ArrowUp':
      case 'k':
        move(entry.id, -1);
        break;
      case 'Home':
        move(entry.id, 'home');
        break;
      case 'End':
        move(entry.id, 'end');
        break;
      case 'Enter':
        open(entry);
        break;
      case 'Escape':
        if (selected) goBack();
        else handled = false;
        break;
      default:
        handled = actOnKey(event, entry);
    }
    if (handled) event.preventDefault();
  };

  const onDetailKey = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key === 'Escape') {
      event.preventDefault();
      goBack();
      return;
    }
    if (!selected) return;
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      primary(selected);
      return;
    }
    if (event.metaKey || event.ctrlKey || event.altKey || isEditable(event.target)) return;
    if (actOnKey(event, selected)) event.preventDefault();
  };

  const busy = (id: string) => busyId === id;
  const errorOf = (id: string) => (error?.id === id ? error.text : null);
  const retry = () => {
    const last = retryRef.current;
    if (last) void perform(last.id, last.operation, 'Still could not save this. Please try again.');
  };

  return (
    <div className="flex h-full min-h-0 min-w-0 flex-col bg-[var(--color-content)]" data-needs-you-workspace>
      <header className="flex shrink-0 flex-wrap items-center gap-x-4 gap-y-2 border-b border-[var(--color-border)] bg-[var(--color-content)] px-5 py-3 sm:px-7">
        <h1 className="font-serif text-[20px] tracking-tight text-[var(--color-text)]">Needs you</h1>
        <p className="text-[12.5px] text-[var(--color-text-muted)]" aria-live="polite">
          {isLoading ? (
            'Finding what needs you'
          ) : (
            <>
              {summary.now > 0 ? (
                <b className="font-medium text-[var(--color-text)]">{summary.now} now</b>
              ) : null}
              {summaryRest(summary)}
            </>
          )}
        </p>
        {onOpenActivity ? (
          <Button variant="outline" size="sm" onClick={onOpenActivity} className="ml-auto shrink-0">
            Activity history <ArrowUpRight className="size-3.5" aria-hidden />
          </Button>
        ) : null}
      </header>
      <div className="flex min-h-0 flex-1">
        <div
          data-needs-you-list
          className={cn(
            'min-h-0 w-full shrink-0 overflow-y-auto overscroll-contain lg:block lg:w-[min(42%,440px)] lg:border-r lg:border-[var(--color-border)]',
            selected && 'hidden',
          )}
        >
          {isLoading ? (
            <div role="status" className="space-y-6 px-5 py-8">
              <span className="sr-only">Finding what needs you</span>
              {[0, 1, 2, 3, 4].map((key) => (
                <div key={key} className="space-y-2">
                  <div className="h-3 w-4/5 rounded bg-[var(--color-control)]" />
                  <div className="h-2.5 w-1/2 rounded bg-[var(--color-control)]" />
                </div>
              ))}
            </div>
          ) : (
            <>
              {!hasOpenItems ? (
                <p className="px-5 py-7 text-[12px] leading-relaxed text-[var(--color-text-muted)]">
                  Nothing needs you right now.
                </p>
              ) : null}
              {listGroups.map((group, index) => (
                <section key={group.id} aria-label={group.label}>
                  {group.id === 'closed_today' ? (
                    <ClosedGroupHead
                      count={group.entries.length}
                      open={closedOpen}
                      onToggle={() => setClosedOpen((value) => !value)}
                    />
                  ) : (
                    <GroupHead group={group} first={index === 0} />
                  )}
                  {group.shown.length ? (
                    <ul>
                      {group.shown.map((entry) => {
                        // The detail says why its own item failed. Another row says it here.
                        const failure = selectedId === entry.id ? null : errorOf(entry.id);
                        const row = (
                          <NeedsYouRow
                            key={entry.id}
                            entry={entry}
                            undivided={Boolean(failure)}
                            now={now}
                            timezone={timezone}
                            selected={selectedId === entry.id}
                            focusable={focusable === entry.id}
                            copied={copiedId === entry.id}
                            busy={busy(entry.id)}
                            onOpen={() => open(entry)}
                            onKeyDown={(event) => onRowKey(event, entry)}
                            actions={entryActions(entry, clock)}
                            onAction={(action, option) => run(entry, action, option)}
                            registerRef={(node) => {
                              if (node) rowRefs.current.set(entry.id, node);
                              else rowRefs.current.delete(entry.id);
                            }}
                          />
                        );
                        if (!failure) return row;
                        return (
                          <Fragment key={entry.id}>
                            {row}
                            <li
                              role="alert"
                              className="border-b border-[var(--color-list-divider,var(--color-border))] pb-2.5 pl-[60px] pr-5 text-[13px] text-[var(--color-danger)]"
                            >
                              {failure}
                            </li>
                          </Fragment>
                        );
                      })}
                    </ul>
                  ) : null}
                  {group.shown.length && group.shown.length < group.entries.length ? (
                    <div className="px-5 py-3">
                      <button
                        type="button"
                        onClick={() => setExpanded((current) => new Set([...current, group.id]))}
                        className="text-[12px] text-[var(--color-text-muted)] underline-offset-2 hover:text-[var(--color-text)] hover:underline"
                      >
                        Show {group.entries.length - group.shown.length} more
                      </button>
                    </div>
                  ) : null}
                </section>
              ))}
            </>
          )}
        </div>
        <section
          ref={detailRef}
          tabIndex={-1}
          aria-label="Details"
          onKeyDown={onDetailKey}
          className={cn(
            'min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain outline-none lg:block',
            !selected && 'hidden',
          )}
        >
          {selected ? (
            <div className="mx-auto flex min-h-full max-w-[720px] flex-col px-5 py-5 sm:px-8 sm:py-7">
              <Button
                variant="ghost"
                size="sm"
                className="-ml-2 mb-6 h-11 self-start lg:hidden"
                onClick={goBack}
              >
                Back to the list
              </Button>
              {selected.type === 'albatross' ? (
                <AlbatrossDetail
                  item={selected.item}
                  now={now}
                  timezone={timezone}
                  busy={busy(selected.id)}
                  error={errorOf(selected.id)}
                  onAction={() => void albatross(selected.item)}
                  onRetry={errorOf(selected.id) && retryRef.current?.id === selected.id ? retry : undefined}
                />
              ) : (
                <ObligationDetail
                  obligation={selected.obligation}
                  now={now}
                  timezone={timezone}
                  draft={drafts.get(selected.id)}
                  busy={busy(selected.id)}
                  error={errorOf(selected.id)}
                  copied={copiedId === selected.id}
                  laterOpen={laterOpen}
                  laterOptions={later}
                  onLaterOpenChange={setLaterOpen}
                  onDone={() => void done(selected.obligation)}
                  onLater={(option) => void snooze(selected.obligation, option)}
                  onNotMine={() => void notMine(selected.obligation)}
                  onSendReply={() => void sendReply(selected.obligation)}
                  onDraftChange={(body) =>
                    setDrafts((current) => {
                      const draft = current.get(selected.id);
                      return new Map(current).set(selected.id, {
                        status: draft?.status === 'loading' ? 'ready' : (draft?.status ?? 'ready'),
                        to: draft?.to ?? [],
                        body,
                        edited: true,
                      });
                    })
                  }
                  onCopy={() => copy(selected.obligation)}
                  onOpenSource={() => onOpenSource(selected.obligation)}
                  onRsvp={(response) => void rsvp(selected.obligation, response)}
                  actions={entryActions(selected, clock)}
                  onAction={(action, option) => run(selected, action, option)}
                  onOpenWork={onOpenWork}
                  onRetry={errorOf(selected.id) && retryRef.current?.id === selected.id ? retry : undefined}
                />
              )}
            </div>
          ) : (
            <EmptyDetail hasItems={hasOpenItems} />
          )}
        </section>
      </div>
      <ItemDialogHost
        request={asking}
        timezone={timezone}
        onConfirm={(_, instruction) => confirm(instruction)}
        onClose={() => setAsking(null)}
      />
    </div>
  );
}
