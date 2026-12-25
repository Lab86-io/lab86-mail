'use client';

import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useQuery_experimental as useConvexQuery } from 'convex/react';
import { ChevronDown, ChevronRight, Download, Mail, MoreHorizontal, X } from 'lucide-react';
import { AnimatePresence, LayoutGroup, motion } from 'motion/react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import { toast } from 'sonner';
import { MessageResponse } from '@/components/ai-elements/message';
import { toastWithUndo } from '@/components/inbox/mail-undo-toast';
import { ItemActionList, ItemMenu } from '@/components/item-actions/ItemMenu';
import {
  mustReadAgain,
  type ThreadHead,
  ThreadOpening,
  threadHeadKey,
  threadIsGone,
} from '@/components/loading-ui/thread-opening';
import { ThreadNeedsYou } from '@/components/needs-you/ThreadNeedsYouStrip';
import { MAIL_PUSH_QUERY_KEY, saveMailPushSettings } from '@/components/settings/MailAlertsSettings';
import { ALL_ACCOUNTS } from '@/components/shell/Rail';
import { ProofOffer } from '@/components/thread/ProofOffer';
import { ArchiveIcon } from '@/components/ui/archive';
import { Avatar } from '@/components/ui/avatar';
import { Button } from '@/components/ui/button';
import { CornerUpLeftIcon } from '@/components/ui/corner-up-left';
import { CornerUpRightIcon } from '@/components/ui/corner-up-right';
import { DeleteIcon } from '@/components/ui/delete';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { DropdownMenuItem } from '@/components/ui/dropdown-menu';
import { MaximizeIcon } from '@/components/ui/maximize';
import { MinimizeIcon } from '@/components/ui/minimize';
import { Popover, PopoverContent, PopoverTrigger } from '@/components/ui/popover';
import { ReplyAllIcon } from '@/components/ui/reply-all';
import { RowIcon } from '@/components/ui/row-icon';
import { Tooltip, TooltipContent, TooltipProvider, TooltipTrigger } from '@/components/ui/tooltip';
import { api } from '@/convex/_generated/api';
import { useLastSeen } from '@/hooks/use-last-seen';
import { callTool } from '@/lib/api-client';
import { useClientStore } from '@/lib/client-state';
import { holdsSignInCode } from '@/lib/item-actions/rules';
import { contactSubject, mailSubject } from '@/lib/item-actions/subjects';
import type { JevAssessment } from '@/lib/jev/contract';
import { senderNameDisagrees } from '@/lib/mail/sender-check';
import { DANGER_TEXT } from '@/lib/problem-text';
import { emailNeedsIsolatedFrame, sanitizeEmailFrameHtml, sanitizeEmailHtml } from '@/lib/sanitize';
import { emailFromHeader, formatDate, shortFrom } from '@/lib/shared/format';
import type { Attachment } from '@/lib/shared/types';
import { readLastSeen } from '@/lib/shell/last-seen';
import { unreadMessageIds } from '@/lib/shell/reader-read-state';
import { cn } from '@/lib/utils';
import { AttachmentIcon } from './attachment-chip';
import {
  type AttachmentPreviewItem,
  buildAttachmentPreviewItem,
  canEmbedAttachmentPreview,
} from './attachment-preview';
import { escapeHasAnotherOwner } from './escape-order';
import { InlineComposer } from './InlineComposer';
import { MailReasonDialog, useMailReason } from './JevMailDetails';
import { blockSenderWithUndo, UnsubscribeDialog } from './UnsubscribeDialog';
import { useAllowSend } from './use-allow-send';

// One vocabulary for header icon groups: a segmented control strip. The ring
// offset matches the reader card the header now sits on.
// The floating action bar's quiet buttons; the Albatross declaration beside
// them carries its own accent-hover treatment.
/** The strip and the reply bar have their own buttons for these. */
const READER_BUTTONS = ['reply', 'open_draft', 'archive', 'trash'] as const;

const BAR_BUTTON =
  'flex h-8 items-center gap-1.5 whitespace-nowrap rounded-full px-3 text-[12.5px] text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-control)] hover:text-[var(--color-text)] disabled:pointer-events-none disabled:opacity-50';

const SEGMENT_GROUP =
  'flex items-center overflow-hidden rounded-md border border-[var(--color-control-border)] bg-[var(--color-control)] shadow-[var(--shadow-control)] focus-within:ring-2 focus-within:ring-[var(--color-accent)] focus-within:ring-offset-2 focus-within:ring-offset-[var(--color-bg-elevated)] [&>button]:rounded-none [&>button]:border-0 [&>button]:bg-transparent [&>button]:shadow-none [&>button+button]:border-l [&>button+button]:border-[var(--color-control-border)]';

/**
 * Where the reader is standing.
 *
 * `split` — on Mail, the reader IS the right half of the inbox card: it opens
 * toward the seam, so the two halves read as one surface.
 * `sheet` — on every other surface (Today, Areas), there is no inbox card to
 * halve. The reader arrives as its own complete card floating over the page,
 * so the host surface keeps its own shape underneath.
 */
export type ThreadViewVariant = 'split' | 'sheet';

export function ThreadView({ variant = 'split' }: { variant?: ThreadViewVariant } = {}) {
  // The send permission of a sealed file on a draft (lib/mail/allow-send.ts).
  const allowSend = useAllowSend();
  // The inbox runs unified; the open thread carries its own concrete account.
  const threadAccount = useClientStore((s) => s.threadAccount);
  const inboxAccount = useClientStore((s) => s.account);
  const primaryAccount = useClientStore((s) => s.primaryAccount);
  const account = threadAccount || inboxAccount;
  const threadId = useClientStore((s) => s.selectedThreadId);
  const setSelectedThread = useClientStore((s) => s.setSelectedThread);
  const setQuery = useClientStore((s) => s.setQuery);
  const compose = useClientStore((s) => s.compose);
  const openComposeReply = useClientStore((s) => s.openComposeReply);
  const closeCompose = useClientStore((s) => s.closeCompose);
  const pendingReplyBody = useClientStore((s) => s.pendingReplyBody);
  const setPendingReplyBody = useClientStore((s) => s.setPendingReplyBody);
  const openCaptureWith = useClientStore((s) => s.openCaptureWith);
  const threadFullscreen = useClientStore((s) => s.threadFullscreen);
  // A sheet is a whole card over the page; a split half opens toward the seam
  // and lets the inbox half close the rectangle.
  const sheet = variant === 'sheet' && !threadFullscreen;
  const shellOuter = cn('flex h-full flex-col', sheet && 'p-2');
  const shellInner = cn(
    'corner-smooth flex min-h-0 flex-1 flex-col overflow-hidden',
    sheet
      ? 'rounded-[var(--radius-control)] border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-[var(--shadow-pop)]'
      : 'bg-[var(--color-content)]',
  );
  const setThreadFullscreen = useClientStore((s) => s.setThreadFullscreen);
  const queryClient = useQueryClient();
  const markedReadRef = useRef<Set<string>>(new Set());
  const [portalReady, setPortalReady] = useState(false);

  useEffect(() => setPortalReady(true), []);

  // Primary source: the synced corpus via a live Convex query — opening a
  // thread is a local read and updates in real time. `null` means the thread
  // is not in the corpus yet (brand-new account mid-backfill); the HTTP
  // fallback hydrates it once and the live query takes over.
  const liveThread = useConvexQuery({
    query: api.liveMail.getThread,
    args: account && threadId ? { account, threadId } : 'skip',
  });
  const liveData = liveThread.status === 'success' ? liveThread.data : undefined;
  // A thread that was open before in this visit opens again at once. Message
  // text stays in memory: it can hold a code, so it never goes to the disk.
  const seenKey = account && threadId ? `thread:${account}:${threadId}` : null;
  const {
    data: fallbackThreadData,
    isLoading: fallbackThreadLoading,
    error: fallbackThreadError,
    isFetchedAfterMount: secondReadIsNew,
    refetch: refetchFallbackThread,
  } = useQuery({
    queryKey: ['thread', account, threadId],
    queryFn: async () =>
      callTool<{
        threadId: string;
        subject: string;
        messages: any[];
        summary?: string | null;
        summaryAt?: number | null;
        jev?: JevAssessment | null;
      }>('get_thread', {
        account,
        threadId,
        refresh: false,
      }),
    enabled: !!account && !!threadId && !liveData,
    staleTime: 5 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnMount: false,
    refetchOnWindowFocus: false,
  });
  const liveAnswer = { status: liveThread.status, hasData: Boolean(liveData) };
  const readAgain = mustReadAgain(liveAnswer, {
    hasData: Boolean(fallbackThreadData),
    isNew: secondReadIsNew,
  });
  useEffect(() => {
    if (readAgain) void refetchFallbackThread();
  }, [readAgain, refetchFallbackThread]);
  const gone = threadIsGone(liveAnswer, {
    isNew: secondReadIsNew,
    failed: Boolean(fallbackThreadError),
    messageCount: fallbackThreadData?.messages?.length,
  });
  // An answer without messages is no thread, so it never replaces the text of an earlier visit.
  const secondData = fallbackThreadData?.messages?.length ? fallbackThreadData : undefined;
  const kept = useLastSeen<any>(seenKey, liveData || secondData);
  const data = gone ? undefined : kept;
  const isLoading = !data && (liveThread.status === 'pending' || fallbackThreadLoading);
  const [loadTimedOut, setLoadTimedOut] = useState(false);

  useEffect(() => {
    setLoadTimedOut(false);
    if (data) return;
    const timer = window.setTimeout(() => setLoadTimedOut(true), 12_000);
    return () => window.clearTimeout(timer);
  }, [data]);

  // Fullscreen is a per-open-thread mode; closing the reader always resets it.
  useEffect(() => {
    if (!threadId) setThreadFullscreen(false);
  }, [threadId, setThreadFullscreen]);

  useEffect(() => {
    if (!threadFullscreen) return;
    const previousOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const closePopout = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || escapeHasAnotherOwner(event)) return;
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      setThreadFullscreen(false);
    };

    window.addEventListener('keydown', closePopout, true);
    return () => {
      document.body.style.overflow = previousOverflow;
      window.removeEventListener('keydown', closePopout, true);
    };
  }, [threadFullscreen, setThreadFullscreen]);

  // Corpus rows synced before HTML bodies were stored render their text
  // immediately; one background refresh pulls the real bodies into the corpus
  // and the live query streams them in. Keyed so each thread hydrates once.
  const hydratedRef = useRef<Set<string>>(new Set());
  useEffect(() => {
    if (!account || !threadId || !liveData) return;
    const liveMessages = liveData.messages || [];
    if (!liveMessages.length || !liveMessages.some((m: any) => m.htmlBody == null)) return;
    const key = `${account}:${threadId}`;
    if (hydratedRef.current.has(key)) return;
    hydratedRef.current.add(key);
    callTool('get_thread', { account, threadId, refresh: true }).catch(() => {
      hydratedRef.current.delete(key);
    });
  }, [account, threadId, liveData]);

  const refetchSearch = () => queryClient.invalidateQueries({ queryKey: ['search'] });
  // An answer can come after the user opened another thread. Each change names
  // its thread, and it closes the reader only while the reader still shows it.
  const shown = { account, threadId: threadId || '' };
  const closeThread = (thread: typeof shown) => {
    const now = useClientStore.getState();
    if (now.selectedThreadId === thread.threadId && (now.threadAccount || now.account) === thread.account)
      setSelectedThread(null);
  };
  const archive = useMutation({
    mutationFn: async (thread: typeof shown) => callTool<{ operationId?: string }>('archive_thread', thread),
    onSuccess: (result, thread) => {
      toastWithUndo('Archived', result?.operationId, { onUndone: refetchSearch });
      closeThread(thread);
      refetchSearch();
    },
    onError: () => toast.error('Could not archive this thread. Try again.'),
  });

  const trash = useMutation({
    mutationFn: async (thread: typeof shown) => callTool<{ operationId?: string }>('trash_thread', thread),
    onSuccess: (result, thread) => {
      toastWithUndo('Moved to Trash', result?.operationId, { onUndone: refetchSearch });
      closeThread(thread);
      refetchSearch();
    },
    onError: () => toast.error('Could not move this thread to Trash. Try again.'),
  });

  // Unsubscribe asks first (it cannot be undone); block acts and offers Undo.
  const [unsubscribeOpen, setUnsubscribeOpen] = useState(false);
  const accountsQuery = useQuery({
    queryKey: ['accounts'],
    queryFn: async () => callTool<{ accounts: Array<{ accountId: string; email: string }> }>('list_accounts'),
    staleTime: 60_000,
  });
  const mailboxEmail =
    accountsQuery.data?.accounts?.find((row) => row.accountId === account)?.email || account || null;
  const block = useMutation({
    mutationFn: async (thread: typeof shown) =>
      blockSenderWithUndo(thread, {
        onUndone: () => queryClient.invalidateQueries({ queryKey: ['search'] }),
      }),
    onSuccess: (_result, thread) => {
      closeThread(thread);
      queryClient.invalidateQueries({ queryKey: ['search'] });
    },
    onError: (error: Error) => toast.error(error.message || 'Could not block this sender.'),
  });

  // VIP: this sender's mail always pushes, in quiet hours too (item 12).
  const markVip = useMutation({
    mutationFn: async (sender: string) => {
      const settings = await saveMailPushSettings({ addVipSenders: [sender] });
      queryClient.setQueryData(MAIL_PUSH_QUERY_KEY, settings);
      return sender;
    },
    onSuccess: (sender) =>
      toast.success(`Mail from ${sender} always pushes now`, {
        action: {
          label: 'Undo',
          onClick: () => {
            void saveMailPushSettings({ removeVipSenders: [sender] }).then(
              (settings) => {
                queryClient.setQueryData(MAIL_PUSH_QUERY_KEY, settings);
                toast.success('Undone');
              },
              (error: Error) => toast.error(error.message || 'Could not undo this change.'),
            );
          },
        },
      }),
    onError: (error: Error) => toast.error(error.message || 'Could not mark this sender as VIP.'),
  });

  // Collect every sender visible in this thread up front so we can resolve
  // profile or company images once, then pass them down to each card.
  const messages = useMemo(
    () => [...(data?.messages || [])].sort((a, b) => (Number(a.date) || 0) - (Number(b.date) || 0)),
    [data?.messages],
  );
  const markThreadRead = useMutation({
    mutationFn: async ({ ids }: { ids: string[] }) => {
      const result = await callTool<{ ok: boolean; marked: number }>('mark_thread_read', {
        account,
        threadId,
        messageIds: ids,
      });
      if (!result.ok) throw new Error('mark_thread_read rejected by provider');
      return result;
    },
    onMutate: async ({ ids }) => {
      if (!account || !threadId || !ids.length) return;
      queryClient.setQueriesData({ queryKey: ['search'] }, (old: any) => {
        if (!old?.pages) return old;
        return {
          ...old,
          pages: old.pages.map((page: any) => ({
            ...page,
            items: (page.items || []).map((item: any) =>
              item._id === threadId && item.account === account
                ? {
                    ...item,
                    unread: false,
                    labels: (item.labels || []).filter((label: string) => label !== 'UNREAD'),
                  }
                : item,
            ),
          })),
        };
      });
    },
    onError: () => {
      // Allow a retry on the next visit; the ref is added optimistically
      // before the mutation to dedupe while it is in flight.
      markedReadRef.current.delete(`${account}:${threadId}`);
    },
    onSettled: () => {
      queryClient.invalidateQueries({ queryKey: ['search'], refetchType: 'none' });
      queryClient.invalidateQueries({ queryKey: ['daily-report'], refetchType: 'inactive' });
      queryClient.invalidateQueries({ queryKey: ['tracked-threads'], refetchType: 'inactive' });
    },
  });
  useEffect(() => {
    if (!account || !threadId || !messages.length) return;
    const key = `${account}:${threadId}`;
    if (markedReadRef.current.has(key)) return;
    const unreadIds = unreadMessageIds(messages);
    if (!unreadIds.length) return;
    markedReadRef.current.add(key);
    markThreadRead.mutate({ ids: unreadIds });
  }, [account, threadId, messages, markThreadRead]);
  const lastMessage = messages[messages.length - 1];
  const latestMessageStamp = `${lastMessage?._id || ''}:${lastMessage?.date || 0}:${messages.length}`;
  const cachedSummary = data?.summary || '';
  const cachedSummaryFresh = Boolean(data?.summaryAt && Date.now() - data.summaryAt < 6 * 60 * 60_000);
  const [summaryEnabled, setSummaryEnabled] = useState(false);
  const [reasonOpen, setReasonOpen] = useState(false);
  const showReason = useMailReason(data?.jev);
  const canSummarizeThread = messages.length > 1;
  useEffect(() => {
    setSummaryEnabled(false);
    if (!account || !threadId || !canSummarizeThread || cachedSummaryFresh) return;
    const timeout = window.setTimeout(() => setSummaryEnabled(true), 700);
    return () => window.clearTimeout(timeout);
  }, [account, threadId, canSummarizeThread, cachedSummaryFresh]);
  const summary = useQuery({
    queryKey: ['summary', account, threadId, latestMessageStamp],
    queryFn: async () =>
      callTool<{ summary: string; model: string }>('summarize_thread', { account, threadId }),
    enabled: summaryEnabled && !!account && !!threadId && canSummarizeThread && !cachedSummaryFresh,
    staleTime: 6 * 60 * 60_000,
    gcTime: 30 * 60_000,
    refetchOnWindowFocus: false,
    retry: 0,
  });
  // The `s` shortcut asks for a summary; run it the same way the button does.
  const summaryRequestThreadId = useClientStore((s) => s.summaryRequestThreadId);
  const refetchSummary = summary.refetch;
  useEffect(() => {
    if (!threadId || summaryRequestThreadId !== threadId) return;
    if (!useClientStore.getState().claimThreadSummaryRequest(threadId)) return;
    if (!canSummarizeThread) return;
    setSummaryEnabled(true);
    void refetchSummary();
  }, [threadId, summaryRequestThreadId, canSummarizeThread, refetchSummary]);
  const ordered = useMemo(() => [...messages].reverse(), [messages]);

  const photoAccount =
    primaryAccount && primaryAccount !== ALL_ACCOUNTS
      ? primaryAccount
      : account && account !== ALL_ACCOUNTS
        ? account
        : ALL_ACCOUNTS;
  const photoEmails = useMemo(() => {
    const set = new Set<string>();
    for (const m of messages) {
      const email = emailFromHeader(m?.from);
      if (email) set.add(email);
    }
    return [...set].sort();
  }, [messages]);
  const photosQuery = useQuery({
    queryKey: ['photos', photoAccount, photoEmails.join(',')],
    queryFn: async () =>
      callTool<{ photos: Record<string, string | null> }>('resolve_photos', {
        account: photoAccount,
        emails: photoEmails,
      }),
    enabled: photoEmails.length > 0,
    staleTime: 24 * 60 * 60_000,
  });
  const photos = photosQuery.data?.photos || {};

  // The in-thread composer is hidden by default and only mounts when the user
  // explicitly hits Reply / Reply-all / Forward (header buttons) or the AI
  // agent fires ui_open_reply. Both paths flow through the store's compose
  // state so there's a single source of truth.
  const newest = ordered[0];
  const replyAnchor = newest?._id || null;
  const replyLabel = newest ? shortFrom(newest.from) : undefined;
  // A sign-in code stays in the mail, and it can be in any message of the thread.
  const signInCode = useMemo(
    () =>
      ordered.some((message) =>
        holdsSignInCode(
          message.subject,
          `${message.snippet || ''}\n${(message.textBody || '').slice(0, 4_000)}`,
        ),
      ),
    [ordered],
  );
  useEffect(() => {
    if (pendingReplyBody == null) return;
    if (!threadId || !replyAnchor) return;
    openComposeReply({
      mode: 'reply',
      threadId,
      messageId: replyAnchor,
      account,
      prefill: { body: pendingReplyBody },
    });
    setPendingReplyBody(null);
  }, [pendingReplyBody, threadId, replyAnchor, account, openComposeReply, setPendingReplyBody]);

  const startReply = (replyMode: 'reply' | 'reply_all' | 'forward') => {
    if (!threadId || !replyAnchor) return;
    openComposeReply({ mode: replyMode, threadId, messageId: replyAnchor, account });
  };

  // Compose 'new' takes the entire reading pane. We honor it regardless of
  // whether a thread is open — this is the user's "I'm writing a new
  // message" state.
  if (compose.mode === 'new') {
    const fromAccount = compose.anchorAccount
      ? compose.anchorAccount
      : primaryAccount && primaryAccount !== ALL_ACCOUNTS
        ? primaryAccount
        : account && account !== ALL_ACCOUNTS
          ? account
          : '';
    return (
      <div className={shellOuter}>
        {/* Same shell as the reader: split half on Mail, sheet elsewhere. */}
        <div className={shellInner}>
          {/* Same h-12 as the reader strip and MailNav, so every header border
              across the surface lands on one line. */}
          <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-[var(--color-border)] px-3">
            <h1 className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold leading-tight tracking-[-0.01em]">
              New message
            </h1>
            <button
              type="button"
              onClick={() => closeCompose()}
              className="grid size-8 shrink-0 place-items-center rounded-md border border-[var(--color-control-border)] bg-[var(--color-control)] text-[var(--color-text-muted)] shadow-[var(--shadow-control)] hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)]"
              title="Close"
            >
              <X className="h-3.5 w-3.5" />
            </button>
          </header>
          <div className="scrollable flex-1 px-5 py-6">
            <InlineComposer
              mode="new"
              account={fromAccount}
              allowSend={allowSend}
              initialPrefill={compose.prefill || undefined}
              prefillNonce={compose.nonce}
              onSent={() => closeCompose()}
              onClose={() => closeCompose()}
            />
          </div>
        </div>
      </div>
    );
  }

  if (!threadId) {
    return (
      <div className="grid h-full place-items-center text-center text-[12px] text-[var(--color-text-muted)]">
        <p>Select a thread to read.</p>
      </div>
    );
  }

  if (!data && (loadTimedOut || gone || (liveThread.status !== 'pending' && fallbackThreadError))) {
    const detail = gone
      ? 'This mailbox has no messages for this thread.'
      : fallbackThreadError instanceof Error
        ? fallbackThreadError.message
        : liveThread.status === 'error'
          ? 'Albatross could not read this thread.'
          : 'The thread did not finish loading.';
    return (
      <div className="grid h-full place-items-center px-6 text-center">
        <div className="max-w-sm">
          <Mail className="mx-auto h-7 w-7 text-[var(--color-text-faint)]" aria-hidden="true" />
          <h2 className="mt-3 text-[14px] font-semibold text-[var(--color-text)]">Thread unavailable</h2>
          <p className="mt-1 text-[12px] leading-relaxed text-[var(--color-text-muted)]">{detail}</p>
          <button
            type="button"
            onClick={() => {
              setLoadTimedOut(false);
              void refetchFallbackThread();
            }}
            className="mt-4 rounded-md border border-[var(--color-control-border)] bg-[var(--color-control)] px-3 py-2 text-[12px] font-medium text-[var(--color-text)]"
          >
            Try Again
          </button>
        </div>
      </div>
    );
  }

  if (isLoading || !data) {
    return (
      <div className={shellOuter}>
        <div className={shellInner}>
          <ThreadOpening
            head={threadId ? readLastSeen<ThreadHead>(threadHeadKey(account, threadId)) : undefined}
            onClose={() => setSelectedThread(null)}
          />
        </div>
      </div>
    );
  }

  // Only mount the composer when the store has an active reply/forward
  // anchored at this thread. The user hits Reply/Reply-all/Forward in the
  // header (or the AI agent calls ui_open_reply) to populate it.
  const composeForThisThread = compose.mode && compose.anchorThreadId === threadId ? compose : null;
  const activeMode = composeForThisThread?.mode as 'reply' | 'reply_all' | 'forward' | undefined;
  const activeAnchorMessageId = composeForThisThread?.anchorMessageId;
  const activeAccount = composeForThisThread?.anchorAccount || account;
  const activePrefill = composeForThisThread?.prefill || undefined;
  const activeNonce = composeForThisThread?.nonce ?? 0;

  const reader = (
    <motion.div
      key={`${account}:${threadId}:${threadFullscreen ? 'popout' : 'pane'}`}
      initial={threadFullscreen ? { opacity: 0.3, x: 72 } : { opacity: 0, y: 6 }}
      animate={threadFullscreen ? { opacity: 1, x: 0 } : { opacity: 1, y: 0 }}
      exit={threadFullscreen ? { opacity: 0, x: 56 } : undefined}
      transition={{ duration: threadFullscreen ? 0.22 : 0.18, ease: [0.16, 1, 0.3, 1] }}
      role={threadFullscreen ? 'dialog' : undefined}
      aria-modal={threadFullscreen ? true : undefined}
      aria-label={threadFullscreen ? data.subject : undefined}
      className={cn(
        shellOuter,
        // GitHub-projects-style side panel: full height, flush to the right
        // edge (squared), rounded on the left, sliding in from the right.
        threadFullscreen &&
          'fixed inset-y-0 right-0 z-50 h-auto w-[calc(100vw-24px)] overflow-hidden rounded-l-ui border-l border-[var(--color-border)] shadow-[-24px_0_80px_-12px_rgb(0_0_0/0.45)] sm:w-[min(calc(100vw-72px),1280px)]',
      )}
    >
      <div className={cn('@container relative', shellInner)}>
        {/* The only fixed chrome: one strip carrying the title and the four
            view actions. h-12 is MailNav's exact row height, so this bottom
            border meets the inbox half's across the seam. */}
        <div className="flex h-12 shrink-0 items-center gap-3 border-b border-[var(--color-border)] px-3">
          <h1
            title={data.subject}
            className="min-w-0 flex-1 truncate font-display text-[15px] font-semibold leading-tight tracking-[-0.01em]"
          >
            {data.subject}
          </h1>
          {/* Trash stays out of the strip that holds Close: a one-slot miss
              must not throw mail away. */}
          <div className={SEGMENT_GROUP}>
            <IconBtn title="Archive (e)" onClick={() => archive.mutate(shown)}>
              <RowIcon icon={ArchiveIcon} size={14} />
            </IconBtn>
            <IconBtn title="Trash (#)" onClick={() => trash.mutate(shown)}>
              <RowIcon icon={DeleteIcon} size={14} />
            </IconBtn>
            <ItemMenu
              item={mailSubject('mail_open', {
                accountId: account,
                threadId: threadId || '',
                messageId: newest?._id,
                subject: data.subject,
                from: replyLabel,
                signInCode,
              })}
              exclude={READER_BUTTONS}
              className="w-56"
              onChanged={refetchSearch}
              onDone={(action) => {
                if (action.id === 'remind') closeThread(shown);
              }}
              trigger={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-sm"
                  title="More actions"
                  aria-label="More actions"
                  className="text-[var(--color-text-muted)] hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)]"
                >
                  <MoreHorizontal className="h-3.5 w-3.5" />
                </Button>
              }
            >
              <DropdownMenuItem className="text-[12.5px]" onSelectAfterClose={() => setUnsubscribeOpen(true)}>
                Unsubscribe…
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-[12.5px]"
                disabled={block.isPending}
                onSelect={() => block.mutate(shown)}
              >
                Block sender
              </DropdownMenuItem>
              <DropdownMenuItem
                className="text-[12.5px]"
                disabled={markVip.isPending || !emailFromHeader(newest?.from)}
                onSelect={() => {
                  const sender = emailFromHeader(newest?.from);
                  if (sender) markVip.mutate(sender);
                }}
              >
                Always push this sender
              </DropdownMenuItem>
              {showReason ? (
                <DropdownMenuItem className="text-[12.5px]" onSelectAfterClose={() => setReasonOpen(true)}>
                  Why this mail is here
                </DropdownMenuItem>
              ) : null}
            </ItemMenu>
          </div>
          <UnsubscribeDialog
            target={threadId ? { account, threadId, mailbox: mailboxEmail } : null}
            open={unsubscribeOpen}
            onOpenChange={setUnsubscribeOpen}
          />
          <MailReasonDialog assessment={data.jev} open={reasonOpen} onOpenChange={setReasonOpen} />
          <div className={SEGMENT_GROUP}>
            <IconBtn
              title={threadFullscreen ? 'Exit full screen' : 'Full screen'}
              onClick={() => setThreadFullscreen(!threadFullscreen)}
            >
              {threadFullscreen ? (
                <RowIcon icon={MinimizeIcon} size={14} />
              ) : (
                <RowIcon icon={MaximizeIcon} size={14} />
              )}
            </IconBtn>
            <IconBtn
              title={threadFullscreen ? 'Close popout' : 'Close'}
              onClick={() => {
                if (threadFullscreen) {
                  setThreadFullscreen(false);
                  return;
                }
                setSelectedThread(null);
              }}
            >
              <X className="h-3.5 w-3.5" />
            </IconBtn>
          </div>
        </div>

        {/* Needs you: what this thread owes, with its actions, for users in the flag. */}
        <ThreadNeedsYou accountId={account || null} threadId={threadId} />

        <div className="scrollable flex-1 px-5 pb-24 pt-4">
          {/* The thread object has no top-level _id (getThread returns
              providerThreadId as `threadId`); use the canonical thread id from
              the store so chips match the cards' sourceThreadId, not ''. */}
          <LinkedTaskChips threadId={threadId || ''} />
          {/* Most proof that a real-life thing happened arrives by email. The
              offer sits directly under the thread that might be it. */}
          <ProofOffer
            threadId={threadId || ''}
            accountId={account}
            subject={data.subject}
            snippet={lastMessage?.snippet}
          />
          {canSummarizeThread ? (
            <SummaryCard
              data={summary.data?.summary || cachedSummary}
              loading={!cachedSummary && summaryEnabled && summary.isLoading}
              failed={summary.isError}
              onRetry={() => {
                setSummaryEnabled(true);
                summary.refetch();
              }}
            />
          ) : null}

          {composeForThisThread && activeMode && activeAnchorMessageId ? (
            <div className="mt-4">
              <InlineComposer
                key={`${activeMode}-${activeAnchorMessageId}-${activeNonce}`}
                mode={activeMode}
                account={activeAccount}
                allowSend={allowSend}
                threadId={threadId}
                anchorMessageId={activeAnchorMessageId}
                replyToLabel={replyLabel}
                initialPrefill={activePrefill}
                prefillNonce={activeNonce}
                onSent={() => closeCompose()}
                onClose={() => closeCompose()}
              />
            </div>
          ) : null}

          <LayoutGroup>
            <div className="mt-2 flex flex-col">
              {ordered.map((m, i) => {
                const email = emailFromHeader(m?.from);
                return (
                  <MessageCard
                    key={m._id}
                    message={m}
                    defaultOpen={i === 0}
                    account={account}
                    photoUrl={email ? (photos[email] ?? null) : null}
                    onShowContactEmails={(contactEmail) => {
                      setQuery(`(from:${contactEmail} OR to:${contactEmail}) -in:trash -in:spam`);
                      setSelectedThread(null);
                    }}
                  />
                );
              })}
            </div>
          </LayoutGroup>
        </div>

        {/* The thread's verbs float at the bottom, where a finished read
            lands: the correspondence verbs, then the recognition — this email
            carries tasks to get done. The composer replaces the bar while it
            is open. */}
        {composeForThisThread ? null : (
          <div className="pointer-events-none absolute inset-x-0 bottom-4 z-10 flex justify-end px-5">
            <div className="pointer-events-auto flex items-center gap-0.5 rounded-full border border-[var(--color-control-border)] bg-[var(--color-bg-elevated)]/95 p-1 shadow-[var(--shadow-pop)] backdrop-blur-sm">
              <button
                type="button"
                onClick={() => startReply('reply')}
                disabled={!replyAnchor}
                title="Reply (r)"
                aria-label="Reply"
                className={BAR_BUTTON}
              >
                {/* Icon when narrow, the word when wide: never an icon before text. */}
                <span className="inline-flex @[520px]:hidden">
                  <RowIcon icon={CornerUpLeftIcon} size={14} />
                </span>
                <span className="hidden @[520px]:inline">Reply</span>
              </button>
              <button
                type="button"
                onClick={() => startReply('reply_all')}
                disabled={!replyAnchor}
                title="Reply all"
                aria-label="Reply all"
                className={BAR_BUTTON}
              >
                {/* Icon when narrow, the word when wide: never an icon before text. */}
                <span className="inline-flex @[520px]:hidden">
                  <RowIcon icon={ReplyAllIcon} size={14} />
                </span>
                <span className="hidden @[520px]:inline">Reply all</span>
              </button>
              <button
                type="button"
                onClick={() => startReply('forward')}
                disabled={!replyAnchor}
                title="Forward"
                aria-label="Forward"
                className={BAR_BUTTON}
              >
                {/* Icon when narrow, the word when wide: never an icon before text. */}
                <span className="inline-flex @[520px]:hidden">
                  <RowIcon icon={CornerUpRightIcon} size={14} />
                </span>
                <span className="hidden @[520px]:inline">Forward</span>
              </button>
              <span className="mx-1 h-4 w-px shrink-0 bg-[var(--color-border)]" aria-hidden />
              <button
                type="button"
                title="This email carries tasks to get done"
                onClick={() =>
                  openCaptureWith(
                    `${data.subject}\n\nFrom ${shortFrom(lastMessage?.from)}. What I need to do about this: `,
                  )
                }
                className="flex h-8 items-center whitespace-nowrap rounded-ui px-3 text-[12.5px] font-medium text-[var(--color-text)] transition-colors hover:bg-[var(--color-accent)] hover:text-[var(--color-accent-foreground)]"
              >
                This is an Albatross
              </button>
            </div>
          </div>
        )}
      </div>
    </motion.div>
  );

  if (threadFullscreen && portalReady) {
    return createPortal(
      <>
        <motion.button
          type="button"
          aria-label="Exit full screen"
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: 0.18 }}
          onClick={() => setThreadFullscreen(false)}
          // The layer of the menus and the dialogs: they come later in the page, so they are on top.
          className="fixed inset-0 z-50 cursor-default bg-black/50 backdrop-blur-[2px]"
        />
        {reader}
      </>,
      document.body,
    );
  }

  return reader;
}

// Flat interior: the summary is a section with a rule, not a box — the
// surface already did the depth work.
export function SummaryCard({
  data,
  loading,
  failed,
  onRetry,
}: {
  data: string;
  loading: boolean;
  failed: boolean;
  onRetry: () => void;
}) {
  if (!loading && !failed && !data) return null;
  return (
    <motion.section
      aria-label="Summary"
      layout
      initial={{ opacity: 0, y: -6 }}
      animate={{ opacity: 1, y: 0 }}
      className="relative border-b border-[var(--color-border)]/70 pb-3"
    >
      {loading ? (
        <div className="space-y-1.5">
          <div className="h-3 w-3/4 rounded shimmer" />
          <div className="h-3 w-4/5 rounded shimmer" />
          <div className="h-3 w-2/3 rounded shimmer" />
        </div>
      ) : data ? (
        <motion.div
          layout="size"
          initial={{ opacity: 0, y: -4 }}
          animate={{ opacity: 1, y: 0 }}
          transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
          className="reflow-text"
        >
          <MessageResponse className="text-[12.5px] leading-relaxed text-[var(--color-text)] [&_p]:my-0 [&_ul]:mt-1 [&_ul]:mb-0 [&_ul]:pl-4 [&_li]:my-0.5 [&_li]:marker:text-[var(--color-text-faint)]">
            {data}
          </MessageResponse>
        </motion.div>
      ) : null}
      {failed && !loading ? (
        // An older summary stays readable, and the failure stays visible with it.
        <div className={cn('flex items-center gap-3 text-[12.5px]', data && 'mt-2', DANGER_TEXT)}>
          {data
            ? 'Albatross could not update this summary.'
            : 'Albatross could not write a summary of this thread.'}
          <Button type="button" size="xs" variant="outline" onClick={onRetry}>
            Try again
          </Button>
        </div>
      ) : null}
    </motion.section>
  );
}

function MessageCard({
  message,
  defaultOpen,
  account,
  photoUrl,
  onShowContactEmails,
}: {
  message: any;
  defaultOpen: boolean;
  account: string;
  photoUrl?: string | null;
  onShowContactEmails: (email: string) => void;
}) {
  const [open, setOpen] = useState(defaultOpen);
  const sender = contactFromHeader(message.from, message.fromName);
  const recipient = contactFromHeader(message.to || message.account);
  const nameDisagrees = senderNameDisagrees(sender.name, sender.email);
  return (
    // Flat interior: messages separate with hairlines, not boxes — the
    // surface already did the depth work.
    <article className="border-b border-[var(--color-border)]/70 last:border-b-0">
      <div className="grid w-full grid-cols-[30px_1fr_auto] items-center gap-3 py-2.5 text-left">
        <ContactButton
          contact={sender}
          account={account}
          avatarSrc={photoUrl}
          onShowEmails={onShowContactEmails}
        >
          <Avatar name={sender.name} src={photoUrl} size={26} />
        </ContactButton>
        <div className="flex min-w-0 flex-col gap-0">
          {/* The whole real address must show, so a long one goes to its own line. */}
          <div className={cn('flex min-w-0 items-center gap-x-2', nameDisagrees && 'flex-wrap')}>
            <ContactButton
              contact={sender}
              account={account}
              avatarSrc={photoUrl}
              onShowEmails={onShowContactEmails}
            >
              {/* font-display matches the sender voice everywhere else: the
                  list rows and the thread title. */}
              <span className="block truncate font-display text-[13px] font-semibold text-[var(--color-text)]">
                {sender.name}
              </span>
            </ContactButton>
            {nameDisagrees ? (
              <span
                data-real-address
                className="min-w-0 break-all text-[11.5px] font-medium text-[var(--color-text)]"
              >
                {sender.email}
              </span>
            ) : null}
            {/* "to" is the mail convention; an arrow reads as a forward. */}
            <span className="shrink-0 text-[11.5px] italic text-[var(--color-text-faint)]">to</span>
            <ContactButton contact={recipient} account={account} onShowEmails={onShowContactEmails}>
              <span className="block truncate text-[11.5px] text-[var(--color-text-muted)]">
                {recipient.name}
              </span>
            </ContactButton>
          </div>
          {!open ? (
            <button
              type="button"
              onClick={() => setOpen(true)}
              className="line-clamp-1 text-left text-[11.5px] text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
            >
              {message.snippet}
            </button>
          ) : null}
        </div>
        <button
          type="button"
          onClick={() => setOpen((v) => !v)}
          // min-height keeps the collapse toggle a real target; the bare
          // chevron alone was a sliver.
          className="flex min-h-7 items-center gap-2 rounded-md px-2 py-1 text-[var(--color-text-muted)] hover:bg-[var(--color-bg-subtle)] hover:text-[var(--color-text)]"
          aria-expanded={open}
          title={open ? 'Hide details' : 'Show details'}
        >
          <span className="text-[11px]">{formatDate(message.date)}</span>
          {open ? <ChevronDown className="h-3.5 w-3.5" /> : <ChevronRight className="h-3.5 w-3.5" />}
        </button>
      </div>

      <AnimatePresence initial={false}>
        {open ? (
          <motion.div
            initial={{ height: 0, opacity: 0 }}
            animate={{ height: 'auto', opacity: 1 }}
            exit={{ height: 0, opacity: 0 }}
            transition={{ height: { duration: 0.22, ease: [0.16, 1, 0.3, 1] }, opacity: { duration: 0.14 } }}
            className="overflow-hidden border-t border-[var(--color-border)]"
          >
            <motion.div
              initial={{ opacity: 0, y: -5 }}
              animate={{ opacity: 1, y: 0 }}
              exit={{ opacity: 0, y: -3 }}
              transition={{ duration: 0.18, ease: [0.16, 1, 0.3, 1] }}
              className="py-3"
            >
              <MessageBody html={message.htmlBody} text={message.textBody} />
              <Attachments attachments={message.attachments} messageId={message._id} account={account} />
            </motion.div>
          </motion.div>
        ) : null}
      </AnimatePresence>
    </article>
  );
}

type ContactInfo = {
  name: string;
  email: string | null;
  raw: string;
};

// `savedName` is the contact name the server found for a header that gives
// only an address.
function contactFromHeader(value: string | null | undefined, savedName?: string): ContactInfo {
  const raw = String(value || '').trim();
  const email = emailFromHeader(raw);
  const name = savedName || shortFrom(raw || email || 'Unknown');
  return { name, email, raw };
}

/** The card of a person has its own "Show emails with them". */
const CONTACT_BUTTONS = ['find_mail'] as const;

function ContactButton({
  contact,
  account,
  avatarSrc,
  children,
  onShowEmails,
}: {
  contact: ContactInfo;
  account: string;
  avatarSrc?: string | null;
  children: React.ReactNode;
  onShowEmails: (email: string) => void;
}) {
  if (!contact.email) return <span className="min-w-0 truncate">{children}</span>;

  return (
    <Popover>
      <PopoverTrigger asChild>
        <button
          type="button"
          className="min-w-0 rounded-sm text-left outline-none hover:text-[var(--color-accent)] focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]"
          title={contact.email}
        >
          {children}
        </button>
      </PopoverTrigger>
      <PopoverContent
        align="start"
        sideOffset={8}
        className="w-72 border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-0 text-[var(--color-text)] shadow-[var(--shadow-pop)]"
      >
        <div className="flex gap-3 border-b border-[var(--color-border)] p-3">
          <Avatar name={contact.name} src={avatarSrc} size={36} />
          <div className="min-w-0">
            <div className="truncate text-[13px] font-semibold">{contact.name}</div>
            <div className="truncate text-[11.5px] text-[var(--color-text-muted)]">{contact.email}</div>
          </div>
        </div>
        <div className="grid gap-1 p-2">
          <button
            type="button"
            onClick={() => onShowEmails(contact.email!)}
            className="flex h-8 items-center gap-2 rounded-md px-2 text-left text-[12px] text-[var(--color-text)] hover:bg-[var(--color-bg-subtle)]"
          >
            Show emails with them
          </button>
          <ItemActionList
            item={contactSubject({ name: contact.name, email: contact.email }, account)}
            exclude={CONTACT_BUTTONS}
            itemClassName="flex h-8 items-center gap-2 rounded-md px-2 text-left text-[12px] text-[var(--color-text)] hover:bg-[var(--color-bg-subtle)]"
          />
        </div>
      </PopoverContent>
    </Popover>
  );
}

function MessageBody({ html, text }: { html?: string; text?: string }) {
  const [rendered, setRendered] = useState<{ mode: 'adaptive' | 'frame'; html: string } | null>(null);
  useEffect(() => {
    if (!html) {
      setRendered(null);
      return;
    }
    // Full/styled email documents render in an isolated iframe so CSS, table
    // layout, and brand colors survive. Simple fragments/replies adapt inline.
    if (emailNeedsIsolatedFrame(html)) {
      setRendered({ mode: 'frame', html: sanitizeEmailFrameHtml(html) });
    } else {
      setRendered({ mode: 'adaptive', html: sanitizeEmailHtml(html) });
    }
  }, [html]);
  if (rendered?.mode === 'frame') {
    return <EmailFrame html={rendered.html} />;
  }
  if (rendered?.mode === 'adaptive') {
    return (
      <div
        className="email-body email-adaptive reflow-text break-words text-[13.5px]"
        // biome-ignore lint/security/noDangerouslySetInnerHtml: provider HTML is sanitized before rendering.
        dangerouslySetInnerHTML={{ __html: rendered.html }}
      />
    );
  }
  if (html && !rendered) {
    return <div className="h-24 rounded shimmer" />;
  }
  return <PlainTextBody text={text || ''} />;
}

// Renders styled email HTML inside a sandboxed iframe: the email's own <style>
// and colors survive, scoped away from the app, and it reads as a light "paper"
// document the way every other mail client shows it. sandbox has NO
// allow-scripts (email JS can never run); allow-same-origin lets us measure the
// content height from the parent. Links open in a new tab via <base>.
const EMAIL_FRAME_RESET =
  '<meta name="color-scheme" content="light"><base target="_blank" rel="noopener noreferrer"><style>' +
  ':root{color-scheme:light}' +
  // Defaults only — element selectors (0,0,1), so the email's own class/id
  // rules always win. Unstyled emails fall back to dark-on-white.
  'html,body{margin:0;padding:0;background:#ffffff;color:#1f2937;' +
  "font-family:-apple-system,BlinkMacSystemFont,'Segoe UI',Roboto,Helvetica,Arial,sans-serif;font-size:13.5px;line-height:1.5}" +
  // overflow-x is only the fallback for engines without CSS zoom; EmailFrame
  // scales fixed-width mail down to the pane so no inner scrollbar appears.
  'body{padding:6px 2px;overflow-x:auto}' +
  'img{max-width:100%;height:auto}' +
  '</style>';

// Inject the reset into the email's own <head> (preserving its document so its
// stylesheet applies natively); synthesize a head/document for fragments.
function buildEmailSrcDoc(html: string): string {
  if (/<head[\s>]/i.test(html)) return html.replace(/<head([^>]*)>/i, `<head$1>${EMAIL_FRAME_RESET}`);
  if (/<html[\s>]/i.test(html))
    return html.replace(/<html([^>]*)>/i, `<html$1><head>${EMAIL_FRAME_RESET}</head>`);
  return `<!doctype html><html><head>${EMAIL_FRAME_RESET}</head><body>${html}</body></html>`;
}

function EmailFrame({ html }: { html: string }) {
  const ref = useRef<HTMLIFrameElement>(null);
  const observerRef = useRef<ResizeObserver | null>(null);
  const frameObserverRef = useRef<ResizeObserver | null>(null);
  // The frame width the current zoom was computed for; 0 forces a refit.
  const fittedWidthRef = useRef(0);
  const [height, setHeight] = useState(160);
  const srcDoc = useMemo(() => buildEmailSrcDoc(html), [html]);

  useEffect(() => {
    const iframe = ref.current;
    if (!iframe) return;
    let raf = 0;
    const measure = () => {
      const doc = iframe.contentDocument;
      if (!doc?.body) return;
      // body.scrollHeight is in the body's own (pre-zoom) coordinates; scale
      // it so a scaled-down email does not leave dead space below itself.
      const zoom = Number.parseFloat(doc.body.style.zoom || '1') || 1;
      const next = Math.max(Math.round(doc.body.scrollHeight * zoom), doc.documentElement.scrollHeight, 40);
      setHeight((prev) => (Math.abs(prev - next) > 1 ? next : prev));
    };
    // Fixed-width mail (600–900px marketing tables) scales down to the pane
    // width instead of clipping and growing an inner horizontal scrollbar.
    const fit = () => {
      const doc = iframe.contentDocument;
      const frameWidth = iframe.clientWidth;
      if (!doc?.body || !frameWidth) return;
      if (frameWidth !== fittedWidthRef.current) {
        fittedWidthRef.current = frameWidth;
        doc.body.style.removeProperty('zoom');
        const contentWidth = Math.max(doc.body.scrollWidth, doc.documentElement.scrollWidth);
        if (contentWidth > frameWidth + 1) {
          doc.body.style.zoom = String(frameWidth / contentWidth);
        }
      }
      measure();
    };
    const onLoad = () => {
      fittedWidthRef.current = 0;
      fit();
      const doc = iframe.contentDocument;
      if (!doc) return;
      // Re-measure as images and webfonts settle (they change layout height).
      for (const img of Array.from(doc.images)) {
        if (!img.complete) img.addEventListener('load', measure, { once: true });
      }
      if ('ResizeObserver' in window && doc.body) {
        const ro = new ResizeObserver(() => {
          cancelAnimationFrame(raf);
          raf = requestAnimationFrame(measure);
        });
        ro.observe(doc.body);
        observerRef.current = ro;
        // Panel resizes change the frame width; refit the zoom to match.
        const frameRo = new ResizeObserver(() => {
          cancelAnimationFrame(raf);
          raf = requestAnimationFrame(fit);
        });
        frameRo.observe(iframe);
        frameObserverRef.current = frameRo;
      }
    };
    iframe.addEventListener('load', onLoad);
    // srcDoc may already be loaded on mount.
    if (iframe.contentDocument?.readyState === 'complete') onLoad();
    return () => {
      iframe.removeEventListener('load', onLoad);
      cancelAnimationFrame(raf);
      observerRef.current?.disconnect();
      observerRef.current = null;
      frameObserverRef.current?.disconnect();
      frameObserverRef.current = null;
    };
  }, []);

  return (
    <iframe
      ref={ref}
      title="Email message"
      sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
      srcDoc={srcDoc}
      className="email-frame w-full"
      style={{ height }}
    />
  );
}

function PlainTextBody({ text }: { text: string }) {
  const paragraphs = String(text || '').split(/\r?\n\s*\r?\n/);
  return (
    <motion.div
      layout="size"
      transition={{ duration: 0.2, ease: [0.16, 1, 0.3, 1] }}
      className="email-body reflow-text break-words text-[13.5px] text-[var(--color-text)]"
    >
      {paragraphs.map((paragraph) => (
        <p key={`${paragraph.slice(0, 24)}:${paragraph.length}`} className="whitespace-pre-wrap">
          {paragraph}
        </p>
      ))}
    </motion.div>
  );
}

function Attachments({
  attachments,
  messageId,
  account,
}: {
  attachments?: Attachment[];
  messageId: string;
  account: string;
}) {
  const list = (attachments || []).filter((a) => a.attachmentId);
  const [preview, setPreview] = useState<AttachmentPreviewItem | null>(null);
  if (!list.length) return null;
  return (
    <>
      <TooltipProvider delayDuration={250}>
        <div className="mt-3 flex flex-wrap gap-2 border-t border-[var(--color-border)] pt-3">
          {list.map((att, i) => {
            const href = attachmentHref({ account, messageId, attachment: att, preview: false });
            const previewHref = attachmentHref({ account, messageId, attachment: att, preview: true });
            const item = attachmentPreviewItem(att, href, previewHref);
            return (
              <div
                key={att.attachmentId || i}
                className="group flex max-w-[300px] items-stretch overflow-hidden rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-[var(--shadow-control)] transition-colors hover:border-[var(--color-border-strong)] hover:bg-[var(--color-hover-soft)]"
              >
                <Tooltip>
                  <TooltipTrigger asChild>
                    <button
                      type="button"
                      onClick={() => setPreview(item)}
                      title={`Preview ${att.filename}`}
                      className="flex min-w-0 flex-1 items-center gap-2.5 px-2.5 py-1.5 text-left"
                    >
                      <span className="grid size-8 shrink-0 place-items-center rounded-lg bg-[var(--color-control)] text-[var(--color-text-muted)] shadow-[inset_0_1px_0_rgb(255_255_255/0.45)] group-hover:text-[var(--color-text)]">
                        <AttachmentIcon mime={att.mimeType} />
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block truncate text-[12px] font-medium text-[var(--color-text)]">
                          {att.filename}
                        </span>
                        {item.meta ? (
                          <span className="block text-[10.5px] text-[var(--color-text-faint)]">
                            {item.meta}
                          </span>
                        ) : null}
                      </span>
                    </button>
                  </TooltipTrigger>
                  <TooltipContent
                    side="top"
                    align="start"
                    className="border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-2 text-[var(--color-text)] shadow-[var(--shadow-pop)]"
                  >
                    <AttachmentPreview item={item} compact />
                  </TooltipContent>
                </Tooltip>
                <a
                  href={href}
                  download={att.filename}
                  title={`Download ${att.filename}`}
                  className="grid min-h-[48px] w-10 shrink-0 place-items-center border-l border-[var(--color-border)] bg-[var(--color-control)] text-[var(--color-text-faint)] hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)]"
                >
                  <Download className="size-3.5" />
                </a>
              </div>
            );
          })}
        </div>
      </TooltipProvider>
      <Dialog open={!!preview} onOpenChange={(open) => !open && setPreview(null)}>
        <DialogContent className="max-h-[92vh] gap-3 overflow-hidden border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-0 shadow-[var(--shadow-pop)] sm:max-w-[min(1000px,92vw)]">
          {preview ? (
            <>
              <DialogHeader className="border-b border-[var(--color-border)] px-4 py-3 pr-11">
                <DialogTitle className="truncate text-[14px]">{preview.filename}</DialogTitle>
                <DialogDescription className="text-[11px]">
                  {preview.meta || preview.previewLabel}
                </DialogDescription>
              </DialogHeader>
              <div className="min-h-0 bg-[var(--color-bg)] px-4 pb-4 pt-1">
                <AttachmentPreview item={preview} />
                <div className="mt-3 flex justify-end gap-2">
                  <a
                    href={preview.downloadHref}
                    download={preview.filename}
                    className="flex h-8 items-center gap-1.5 rounded-lg border border-[var(--color-control-border)] bg-[var(--color-control)] px-2.5 text-[12px] text-[var(--color-text)] shadow-[var(--shadow-control)] hover:bg-[var(--color-control-hover)]"
                  >
                    Download
                  </a>
                  <a
                    href={preview.previewHref}
                    target="_blank"
                    rel="noreferrer"
                    className="flex h-8 items-center gap-1.5 rounded-lg border border-[var(--color-control-border)] bg-[var(--color-control)] px-2.5 text-[12px] text-[var(--color-text-muted)] shadow-[var(--shadow-control)] hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)]"
                  >
                    Open
                  </a>
                </div>
              </div>
            </>
          ) : null}
        </DialogContent>
      </Dialog>
    </>
  );
}

function attachmentHref({
  account,
  messageId,
  attachment,
  preview,
}: {
  account: string;
  messageId: string;
  attachment: Attachment;
  preview: boolean;
}) {
  const href = `/api/attachments/${encodeURIComponent(messageId)}/${encodeURIComponent(
    attachment.attachmentId,
  )}?account=${encodeURIComponent(account)}&name=${encodeURIComponent(
    attachment.filename,
  )}&mime=${encodeURIComponent(attachment.mimeType)}`;
  return preview ? `${href}&preview=1` : href;
}

function attachmentPreviewItem(
  att: Attachment,
  downloadHref: string,
  previewHref: string,
): AttachmentPreviewItem {
  return buildAttachmentPreviewItem({
    filename: att.filename,
    mimeType: att.mimeType,
    size: att.size,
    downloadHref,
    previewHref,
  });
}

function AttachmentPreview({ item, compact = false }: { item: AttachmentPreviewItem; compact?: boolean }) {
  const frameClass = compact
    ? 'h-40 w-64 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-[var(--shadow-soft)]'
    : 'h-[min(68vh,760px)] w-full rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-[var(--shadow-soft)]';

  if (item.previewKind === 'image') {
    const className = compact
      ? 'grid h-40 w-64 place-items-center overflow-hidden rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-[var(--shadow-soft)]'
      : 'grid max-h-[68vh] min-h-[240px] place-items-center overflow-auto rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] shadow-[var(--shadow-soft)]';
    return (
      <div className={className}>
        <img src={item.previewHref} alt={item.filename} className="max-h-full max-w-full object-contain" />
      </div>
    );
  }

  if (['pdf', 'text', 'code', 'calendar'].includes(item.previewKind)) {
    return <iframe title={item.filename} src={item.previewHref} className={frameClass} sandbox="" />;
  }

  if (item.previewKind === 'video') {
    // biome-ignore lint/a11y/useMediaCaption: user attachments do not provide caption tracks.
    return <video src={item.previewHref} controls className={frameClass} />;
  }

  if (item.previewKind === 'audio') {
    return (
      <div className="grid min-h-40 place-items-center rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-4 shadow-[var(--shadow-soft)]">
        {/* biome-ignore lint/a11y/useMediaCaption: user attachments do not provide caption tracks. */}
        <audio src={item.previewHref} controls className="w-full" />
      </div>
    );
  }

  const className = compact
    ? 'grid h-40 w-64 place-items-center rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-4 text-center shadow-[var(--shadow-soft)]'
    : 'grid min-h-[260px] place-items-center rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-6 text-center shadow-[var(--shadow-soft)]';
  return (
    <div className={className}>
      <div className="flex max-w-sm flex-col items-center gap-2">
        <span className="grid size-12 place-items-center rounded-xl bg-[var(--color-control)] text-[var(--color-text-muted)] shadow-[var(--shadow-control)]">
          <AttachmentIcon mime={item.mime} className="size-5" />
        </span>
        <div className="text-[12px] font-medium text-[var(--color-text)]">
          {canEmbedAttachmentPreview(item.previewKind)
            ? 'Open preview'
            : `${item.previewLabel} preview unavailable`}
        </div>
        <div className="text-[11px] text-[var(--color-text-muted)]">
          This file type can still be opened or downloaded.
        </div>
      </div>
    </div>
  );
}

function IconBtn({
  children,
  title,
  onClick,
}: {
  children: React.ReactNode;
  title: string;
  onClick: () => void;
}) {
  return (
    <Button
      type="button"
      variant="ghost"
      size="icon-sm"
      onClick={onClick}
      title={title}
      className="text-[var(--color-text-muted)] hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)]"
    >
      {children}
    </Button>
  );
}

// Provenance, mail → tasks: cards the AI (or you) filed from this thread.
function LinkedTaskChips({ threadId }: { threadId: string }) {
  const setPrimaryView = useClientStore((s) => s.setPrimaryView);
  const live = useConvexQuery({
    query: api.boards.liveCardsForThread,
    args: { threadId },
  });
  const cards: Array<{ cardId: string; title: string; completedAt?: number }> =
    live.status === 'success' ? live.data || [] : [];
  if (!cards.length) return null;
  return (
    <div className="mt-1 flex flex-wrap items-center gap-1.5">
      {cards.slice(0, 4).map((card) => (
        <button
          key={card.cardId}
          type="button"
          onClick={() => setPrimaryView('tasks')}
          className="inline-flex max-w-56 items-center gap-1 truncate rounded-ui border border-[var(--color-border)] px-2 py-0.5 text-[10.5px] text-[var(--color-text-muted)] hover:border-[var(--color-accent)] hover:text-[var(--color-accent)]"
          title="Open the Tasks board"
        >
          <span className={card.completedAt ? 'truncate line-through opacity-70' : 'truncate'}>
            {card.completedAt ? <span className="sr-only">Done: </span> : null}
            {card.title}
          </span>
        </button>
      ))}
    </div>
  );
}
