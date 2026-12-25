'use client';

import { useChat } from '@ai-sdk/react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import {
  type ChatTransport,
  DefaultChatTransport,
  lastAssistantMessageIsCompleteWithApprovalResponses,
  type UIMessage,
} from 'ai';
import { ChevronDown, Maximize2, Minimize2, Paperclip, Plus, X } from 'lucide-react';
import { useReducedMotion } from 'motion/react';
import {
  createContext,
  memo,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from 'react';
import { toast } from 'sonner';
import { type AskAnswer, AskUserForm } from '@/components/ai-elements/choice-prompt';
import {
  FormQuestionCard,
  type FormReceipt,
  undoPersonalDetails,
} from '@/components/ai-elements/form-question-card';
import {
  HitlPart,
  isToolApprovalPart,
  PassedRequest,
  ToolApprovalPart,
} from '@/components/ai-elements/hitl-parts';
import { SecureRequestCard, type SecureRequestState } from '@/components/ai-elements/secure-request-card';
import { buildShapeActionDeps } from '@/components/ai-elements/shapes/shape-actions';
import { ShapeCard } from '@/components/ai-elements/shapes/shape-card';
import { ToolActivityRow } from '@/components/ai-elements/tool-activity';
import { TOOL_UI_RENDERED_TOOLS, ToolUiDisplayPart } from '@/components/ai-elements/tool-ui-part';
import { usePersonalDetails } from '@/components/ai-elements/use-personal-details';
import {
  createSecureItem,
  SECURE_DETAILS_QUERY_KEY,
  useSecureDetails,
} from '@/components/ai-elements/use-secure-details';
import { WorkLog } from '@/components/ai-elements/work-log';
import {
  NoteReceiptLine,
  ReplyInProgressBubble,
  type ThreadComposerMode,
  ThreadRouteLine,
  type ThreadSteerRun,
  threadComposerMode,
  threadComposerPlaceholder,
} from '@/components/albatross/thread/ThreadSteering';
import { useStartCapability } from '@/components/capabilities/use-capabilities';
import { WhatAlbatrossCanDo } from '@/components/capabilities/WhatAlbatrossCanDo';
import {
  ChatContainer,
  ChatContainerContent,
  ChatContainerMessage,
  type ChatContainerScrollMemory,
} from '@/components/odysseyui/chat-container';
import { MessageBubble, MessageBubbleContent } from '@/components/odysseyui/message-bubble';
import {
  ThoughtChain,
  ThoughtChainContent,
  ThoughtChainStep,
  ThoughtChainTrigger,
} from '@/components/odysseyui/thought-chain';
import { SecureItemSheet, type SecureSheetRequest } from '@/components/settings/SecureItemSheet';
import {
  AskHoldComposer,
  type AskHoldComposerProps,
  type DoorRequest,
  RUN_WORDS_ONLY,
} from '@/components/shell/AskHoldComposer';
import { AssistantEmptyAbove, AssistantEmptyBelow } from '@/components/shell/AssistantEmpty';
import { AssistantTail } from '@/components/shell/AssistantTail';
import { type ChatFrame, frameMoves, useFrameState } from '@/components/shell/assistant-frame';
import {
  assistantStatus,
  assistantWorks,
  launcherLine,
  runningToolCallId,
  useAssistantActivity,
} from '@/components/shell/assistant-status';
import { HoldThisControl } from '@/components/shell/HoldThisControl';
import {
  conversationSubject,
  showPageBesideChat,
  showReaderBesideChat,
  showsReader,
} from '@/components/shell/page-beside';
import { ALL_ACCOUNTS } from '@/components/shell/Rail';
import { SecretNotice } from '@/components/shell/SecretNotice';
import {
  type AssistantSuggestion,
  contextSuggestions,
  useCapabilitySuggestions,
  useOpenMailSubject,
} from '@/components/shell/use-assistant-suggestions';
import { Button } from '@/components/ui/button';
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { Markdown } from '@/components/ui/markdown';
import { createApprovalAutoContinueGuard } from '@/lib/ai/approval';
import {
  CHAT_FILE_ACCEPT,
  chatUploadPath,
  isChatAttachmentUrl,
  validateChatFiles,
} from '@/lib/ai/chat-attachments';
import { routeEmailPreviewThread } from '@/lib/ai/email-preview-routing';
import type { ToolShape } from '@/lib/ai/tool-shapes';
import { seedHandledToolCalls, uiToolFailureText } from '@/lib/ai/ui-tool-calls';
import { type HoldCard, holdText, kickAdvance } from '@/lib/albatross/capture-client';
import { chatScopeKey, historyAction, scheduleChatSave } from '@/lib/albatross/chat-history';
import type { DocumentContextAttachment } from '@/lib/albatross/document-handoff';
import {
  draftWithMarker,
  savedMarker,
  secretNoticeCanSave,
  secretToItem,
  secureRequestExisting,
} from '@/lib/albatross/secure-view';
import { formatLogTime } from '@/lib/albatross/step-run-client';
import {
  createHitlAutoContinueGuard,
  isHitlToolName,
  toolActivityLine,
  toolActivityState,
  toolPartName,
} from '@/lib/albatross/teach-ui';
import {
  addMergedThreadMessages,
  type FormAnswer,
  formQuestionSchema,
  interleaveThreadExtras,
  mergeThreadTimeline,
  type PersonalDetailView,
  type ThreadRunView,
  type ThreadTimelineExtra,
} from '@/lib/albatross/thread-contract';
import { noteReceipt, steerNoteMessage, withSteerFailed } from '@/lib/albatross/thread-notes';
import {
  EARLIER_CHAT_DIVIDER,
  FORM_COPY,
  messageCreatedAt,
  startedRunIds,
} from '@/lib/albatross/thread-view';
import { executeShapeAction } from '@/lib/chat/shape-actions';
import { groupMessageParts, reasoningLabel, toolPartSignature } from '@/lib/chat/work-log';
import {
  assistantLauncherPlacement,
  assistantShortcutTarget,
  isAssistantShortcut,
  isWorkThreadOpen,
  useClientStore,
} from '@/lib/client-state';
import { attachedItemContext } from '@/lib/item-actions/attach';
import { mailSearchShortcutLabel } from '@/lib/mail/search/focus-contract';
import type { SecureItemView, SecureRequestAnswer, SecureRequestInput } from '@/lib/secure/contract';
import { detectSecretShapes, redactSecretShapes } from '@/lib/secure/redact';
import { formatDate } from '@/lib/shared/format';
import { assistantPageContext, assistantPhrases } from '@/lib/shell/assistant-context';
import { CHAT_RESTORE_WINDOW_MS, readChat } from '@/lib/shell/chat-preload';
import type { ChatSessionSummary } from '@/lib/store/chat-sessions';
import { cn } from '@/lib/utils';
import { AssistantLauncher } from './ShellActions';
import './assistant-chat.css';

interface StagedChatUpload {
  uploadId: string;
  name: string;
  contentType?: string;
  size: number;
}

async function stageChatFiles(files: File[]): Promise<StagedChatUpload[]> {
  const form = new FormData();
  for (const file of files) form.append('files', file, file.name);
  const response = await fetch('/api/agent/uploads', { method: 'POST', body: form });
  const data = await response.json().catch(() => ({}));
  if (!response.ok || !data?.ok) throw new Error(data?.error || 'Could not upload files for the assistant.');
  if (
    !Array.isArray(data.uploads) ||
    data.uploads.length !== files.length ||
    data.uploads.some((file: StagedChatUpload) => !file.uploadId)
  )
    throw new Error('The upload was incomplete. Try again.');
  return data.uploads;
}

function newChatId() {
  return (
    globalThis.crypto?.randomUUID?.().replaceAll('-', '') ??
    `chat${Date.now().toString(36)}${Math.random().toString(36).slice(2, 10)}`
  );
}

// ---------- Trigger: the launcher, bottom-right of the shell ----------
// The companion waits here while the chat is closed, and shows the work that
// still runs. Shortcut handling stays mounted while the panel is open.
export function AIBarTrigger() {
  const setAiBarOpen = useClientStore((s) => s.setAiBarOpen);
  const aiBarOpen = useClientStore((s) => s.aiBarOpen);
  const threadFullscreen = useClientStore((s) => s.threadFullscreen);
  const readerOpen = useClientStore(
    (s) => !!((s.selectedThreadId && showsReader(s.primaryView)) || s.compose.mode),
  );
  const primaryView = useClientStore((s) => s.primaryView);
  const assistantDocument = useClientStore((s) => s.assistantDocument);
  const workThreadOpen = useClientStore((s) => isWorkThreadOpen(s));
  const status = useAssistantActivity((s) => s.status);
  const unread = useAssistantActivity((s) => s.unread);
  const [shortcut, setShortcut] = useState('⌘K');
  useEffect(() => {
    setShortcut(mailSearchShortcutLabel(navigator.platform).replace('F', 'K'));
  }, []);

  // ⌘K toggles the assistant panel from anywhere in the shell, including
  // while the button itself is hidden behind the open panel.
  useEffect(() => {
    const handler = (e: KeyboardEvent) => {
      if (isAssistantShortcut(e)) {
        e.preventDefault();
        // On the Work thread the page is the chat: the shortcut goes to its composer.
        if (assistantShortcutTarget(useClientStore.getState()) === 'thread') {
          document.querySelector<HTMLTextAreaElement>('[data-thread-composer] textarea')?.focus();
          return;
        }
        if (!aiBarOpen) {
          const launcher = document.querySelector<HTMLButtonElement>('[data-assistant-launcher]');
          if (launcher) {
            // The shortcut opens the chat the way the button does, with the
            // same presentation.
            launcher.click();
            return;
          }
        }
        setAiBarOpen(!aiBarOpen);
      }
    };
    window.addEventListener('keydown', handler);
    return () => window.removeEventListener('keydown', handler);
  }, [setAiBarOpen, aiBarOpen]);

  // The open panel owns its own pane and Close button, and the fullscreen
  // reader popout owns the whole window — no floating chrome above either.
  // An open reader's action bar shares this corner, so the launcher stacks
  // above it rather than overlapping. The capture pill is gone: the bar is
  // the one door for Hold.
  const placement = assistantLauncherPlacement({
    aiBarOpen,
    threadFullscreen,
    capturePillVisible: false,
    readerOpen,
    workThreadOpen,
  });
  if (placement === 'hidden') return null;

  return (
    <AssistantLauncher
      placement={placement}
      shortcut={shortcut}
      line={launcherLine(status, unread)}
      working={assistantWorks(status)}
      failed={status.phase === 'error'}
      onOpen={() => {
        // A chat that starts on an open document or mail stands beside it.
        if ((primaryView === 'files' && assistantDocument) || readerOpen)
          useClientStore.getState().setAssistantPresentation('split');
        else setAiBarOpen(true);
      }}
    />
  );
}

/**
 * The Work thread mounts the same chat with a fixed session and an attached
 * Work (docs/albatross-thread.md). The runs merge into the message list by
 * time; a run that a message started renders inside that message.
 */
export interface ThreadChatProps {
  /** `work-<workId>`: loaded from `/api/chats?workThread=` on mount and saved with `baseUpdatedAt`. */
  sessionId: string;
  scope: { kind: 'work'; workId: string; label: string };
  runs: readonly ThreadRunView[];
  renderRun: (run: ThreadRunView, continues: boolean) => ReactNode;
  /** Above the first item: the plan block. */
  intro?: ReactNode;
  /** Below the last item: the closing line of a done Albatross. */
  outro?: ReactNode;
  placeholder?: string;
  /** The control over the composer (the jump pill). Rendered inside the chat container. */
  scrollButton?: ReactNode;
  /** The dev harness: messages to show in preview mode, where nothing loads. */
  initialMessages?: UIMessage[];
  /** Cards between the messages, placed by time: the Needs you items of the thread. */
  extras?: readonly ThreadChatExtra[];
  /** A run the composer can steer (docs/albatross-threads.md, T7–T9): the route line, Ask instead, Stop and redirect. */
  steer?: ThreadSteer;
  /** The reply of this thread still runs on the server (T5): a placeholder shows until the saved reply arrives. */
  replyInProgress?: boolean;
  /** The document open in the thread's document mode: the chat edits it (docs/albatross-document-handoff.md, D5). */
  document?: DocumentContextAttachment | null;
  /** The draft and the reader's place, kept across hops (T3). */
  memory?: {
    draft: { get: () => string; set: (text: string) => void };
    scroll: ChatContainerScrollMemory;
  };
}

/** One card in the thread, placed by its time (docs/needs-you-phases-2-5.md, open item 2). */
export interface ThreadChatExtra extends ThreadTimelineExtra {
  node: ReactNode;
}

export interface ThreadSteer {
  /** The run that works now, or null. */
  run: ThreadSteerRun | null;
  /** Sends a note to the run (`steer`, with the thread message id as `noteId`). False when it did not reach the run. */
  send: (runId: string, text: string, noteId: string) => Promise<boolean>;
  /** "Stop and redirect": stops the run at once; the composer arms itself (lead decision 6). */
  stop: (runId: string) => Promise<boolean>;
  /** The armed send: resumes the stopped run with the note. */
  resume: (runId: string, text: string) => Promise<boolean>;
}

/** The thread composer takes focus after a hop that started from it (T3). */
export function focusThreadComposer() {
  document.querySelector<HTMLTextAreaElement>('[data-thread-composer] textarea')?.focus();
}

/** Moves the failure notes into the request, and keeps them until the request reaches the agent. */
function takeToolFailures(queue: { current: string[] }, sent: { current: string[] }) {
  sent.current = queue.current.splice(0);
  return sent.current;
}

// One conversation owner across corner, split, and chat-only presentations.
// AssistantWorkspace owns the outer frame; transport, tool cards, attachments
// and composer state stay mounted here when that presentation changes.
export function AssistantChat({
  transport: previewTransport,
  preview = false,
  clerkEnabled = false,
  userName,
  thread,
}: {
  transport?: ChatTransport<UIMessage>;
  preview?: boolean;
  clerkEnabled?: boolean;
  userName?: string;
  thread?: ThreadChatProps;
} = {}) {
  const reduceMotion = useReducedMotion() ?? false;
  const aiBarOpen = useClientStore((s) => s.aiBarOpen);
  const setAiBarOpen = useClientStore((s) => s.setAiBarOpen);
  const presentation = useClientStore((s) => s.assistantPresentation);
  const { shrink, grow } = frameMoves(useFrameState(presentation));
  const setPresentation = useClientStore((s) => s.setAssistantPresentation);
  const account = useClientStore((s) => s.account);
  const threadAccount = useClientStore((s) => s.threadAccount);
  const inboxAccount = useClientStore((s) => s.account);
  const selectedThreadId = useClientStore((s) => s.selectedThreadId);
  const pendingBriefResponse = useClientStore((s) => s.assistantBriefRequest);
  const assistantPrompt = useClientStore((s) => s.assistantPrompt);
  const briefContext = useClientStore((s) => s.assistantBriefContext);
  const primaryView = useClientStore((s) => s.primaryView);
  const assistantDocument = useClientStore((s) => s.assistantDocument);
  const storeScopeKind = useClientStore((s) => s.chatScopeKind);
  const storeInboxLinkIds = useClientStore((s) => s.chatInboxLinkIds);
  const inboxLinkIds = thread ? null : storeInboxLinkIds;
  const storeScopeAreaId = useClientStore((s) => s.chatScopeAreaId);
  const storeScopeWorkId = useClientStore((s) => s.chatScopeWorkId);
  const storeScopeLabel = useClientStore((s) => s.chatScopeLabel);
  const setChatScope = useClientStore((s) => s.setChatScope);
  // The thread's scope comes from its props, never from the shared store: the
  // inert global chat must not re-scope when a Work opens.
  const chatScopeKind: 'global' | 'area' | 'work' = thread ? 'work' : storeScopeKind;
  const chatScopeAreaId = thread ? null : storeScopeAreaId;
  const chatScopeWorkId = thread ? thread.scope.workId : storeScopeWorkId;
  const chatScopeLabel = thread ? thread.scope.label : storeScopeLabel;
  const scopeKey = chatScopeKey({
    kind: chatScopeKind,
    areaId: chatScopeAreaId ?? undefined,
    workId: chatScopeWorkId ?? undefined,
    inboxLinkIds: inboxLinkIds ?? undefined,
  });
  const personalDetails = usePersonalDetails(!preview);
  // Passwords and IDs: the chat card and the composer notice open one add sheet, hosted here.
  const secureDetails = useSecureDetails(!preview);
  const [secureSheet, setSecureSheet] = useState<{
    request: SecureSheetRequest;
    onSaved: (item: SecureItemView) => void;
    onClosed?: () => void;
  } | null>(null);
  const openSecureSheet = useCallback(
    (request: SecureSheetRequest, onSaved: (item: SecureItemView) => void, onClosed?: () => void) =>
      setSecureSheet({ request, onSaved, onClosed }),
    [],
  );

  const setQuery = useClientStore((s) => s.setQuery);
  const setSelectedThread = useClientStore((s) => s.setSelectedThread);
  const openComposeNew = useClientStore((s) => s.openComposeNew);
  const setThreadAccount = useClientStore((s) => s.setThreadAccount);
  const setPendingReplyBody = useClientStore((s) => s.setPendingReplyBody);
  const qc = useQueryClient();

  // Files attached to the next message (images/PDFs the model can read).
  const [pendingFiles, setPendingFiles] = useState<File[]>([]);
  const [uploadingFiles, setUploadingFiles] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const sendingFilesRef = useRef(false);
  const pendingFilesRef = useRef(pendingFiles);
  useLayoutEffect(() => {
    pendingFilesRef.current = pendingFiles;
  }, [pendingFiles]);
  const addFiles = (picked: File[]) => {
    const next = [...pendingFilesRef.current];
    for (const file of picked) {
      if (
        !next.some(
          (item) =>
            item.name === file.name && item.size === file.size && item.lastModified === file.lastModified,
        )
      )
        next.push(file);
    }
    const error = validateChatFiles(next);
    if (error) {
      toast.error(error);
      return;
    }
    pendingFilesRef.current = next;
    setPendingFiles(next);
  };

  const inputWrapRef = useRef<HTMLDivElement>(null);

  // The browser's IANA timezone rides along so the agent (and calendar
  // tools) interpret wall-clock times like "2:30" in the user's zone.
  const activeRunId = useRef<string | null>(null);
  // Read at send time, so opening or closing a document does not rebuild the transport.
  const threadDocumentRef = useRef<DocumentContextAttachment | null>(null);
  threadDocumentRef.current = thread?.document ?? null;
  // A Work thread has its own context: the shared chat's Brief reply context
  // never reaches its requests, or it would replace the Work and the open document.
  const inThreadRef = useRef(false);
  inThreadRef.current = Boolean(thread);
  const sharedBriefContext = useCallback(
    () => (inThreadRef.current ? null : useClientStore.getState().assistantBriefContext),
    [],
  );
  // The Work of this chat, and the document open in its document mode. Read at send time.
  const workContextAttachments = useCallback(
    () =>
      !sharedBriefContext() && chatScopeKind === 'work' && chatScopeWorkId
        ? [
            { kind: 'work' as const, id: chatScopeWorkId },
            ...(threadDocumentRef.current ? [threadDocumentRef.current] : []),
          ]
        : undefined,
    [chatScopeKind, chatScopeWorkId, sharedBriefContext],
  );
  const clientToolFailuresRef = useRef<string[]>([]);
  const sentToolFailuresRef = useRef<string[]>([]);
  const transport = useMemo(
    () =>
      new DefaultChatTransport({
        api: '/api/agent',
        // The assertion only matters under Bun's types, where fetch also has preconnect.
        fetch: (async (input, init) => {
          // A request that does not reach the agent keeps its failure notes for the next one.
          const restoreFailures = () =>
            clientToolFailuresRef.current.unshift(...sentToolFailuresRef.current.splice(0));
          let response: Response;
          try {
            response = await fetch(input, init);
          } catch (error) {
            restoreFailures();
            throw error;
          }
          if (response.ok) sentToolFailuresRef.current = [];
          else restoreFailures();
          activeRunId.current = response.headers.get('x-agent-run-id');
          return response;
        }) as typeof fetch,
        body: () => ({
          // This client renders ask_form and ask_secure_detail; the server offers them only to clients that say so.
          clientCapabilities: ['ask_form', 'ask_secure_detail'],
          // UI tools that failed here since the last request. The server answered them blindly.
          clientToolFailures: takeToolFailures(clientToolFailuresRef, sentToolFailuresRef),
          // A Work thread reply runs to its end on the server and is saved there
          // (docs/albatross-threads.md, T5); the base lets that save merge correctly.
          sessionId: sessionIdRef.current ?? undefined,
          threadBaseUpdatedAt: sessionIdRef.current?.startsWith('work-')
            ? baseUpdatedAtRef.current
            : undefined,
          timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          briefResponse: sharedBriefContext()?.reference,
          areaDiscovery:
            !sharedBriefContext() && chatScopeKind === 'area' && chatScopeAreaId
              ? inboxLinkIds
                ? { mode: 'inbox', areaId: chatScopeAreaId, linkIds: inboxLinkIds }
                : { mode: 'area', areaId: chatScopeAreaId }
              : undefined,
          contextAttachments: workContextAttachments(),
          extraSystem: [
            assistantPageContext(
              useClientStore.getState().primaryView,
              useClientStore.getState().assistantDocument,
            ),
            chatScopeKind === 'area' && chatScopeAreaId
              ? `This conversation is scoped to Albatross Area ${chatScopeAreaId}. Keep context and questions within that Area unless the user explicitly broadens scope.`
              : '',
          ]
            .filter(Boolean)
            .join('\n'),
        }),
      }),
    [chatScopeAreaId, chatScopeKind, inboxLinkIds, workContextAttachments, sharedBriefContext],
  );
  const shouldAutoContinueHitl = useMemo(() => createHitlAutoContinueGuard(), []);
  const shouldAutoContinueApproval = useMemo(
    () =>
      createApprovalAutoContinueGuard((msgs) =>
        lastAssistantMessageIsCompleteWithApprovalResponses({ messages: msgs as UIMessage[] }),
      ),
    [],
  );
  const {
    messages,
    sendMessage,
    status,
    stop,
    error,
    setMessages,
    addToolResult,
    addToolApprovalResponse,
    regenerate,
    clearError,
  } = useChat({
    // useChat retains its original transport until its id changes. Scope
    // changes must replace it for manual sends and approval continuations.
    id: scopeKey,
    transport: previewTransport ?? transport,
    onFinish: () => {
      void qc.invalidateQueries({ queryKey: ['brief-v2', 'inactive'] });
    },
    onError: (cause) => {
      console.warn('[agent-client-error]', { runId: activeRunId.current, error: cause.message });
    },
    // Auto-continue ONLY after the user answers a human-in-the-loop tool call
    // (ask_user, ask_approval, ask_parameters, ask_preferences,
    // ask_question_flow). The built-in
    // lastAssistantMessageIsCompleteWithToolCalls also fires after ordinary
    // server-tool turns, which can resubmit in a loop — our server already
    // runs server tools to completion in one response.
    // An answered approval card (a server-gated call that reaches another
    // person) also continues the run, so the server runs or skips the call.
    sendAutomaticallyWhen: ({ messages: msgs }) =>
      shouldAutoContinueHitl(msgs as any) || shouldAutoContinueApproval(msgs as any),
  });

  // Hand human-in-the-loop answers back into the stream. Memoized so the
  // context value is stable across renders.
  const answerHitl = useCallback(
    (tool: string, toolCallId: string, output: Record<string, unknown>) => {
      void addToolResult({ tool: tool as any, toolCallId, output });
    },
    [addToolResult],
  );
  const respondApproval = useCallback(
    (approvalId: string, approved: boolean) => {
      void addToolApprovalResponse({ id: approvalId, approved });
    },
    [addToolApprovalResponse],
  );

  // The model (esp. gpt-5.x via OpenRouter) intermittently returns an EMPTY
  // completion — finishReason 'other', zero tokens — which lands as a blank
  // assistant turn ("loads, then nothing"). Transparently retry an empty turn a
  // couple times so the chat recovers instead of silently dropping.
  const emptyRetryCount = useRef(0);
  /** The user stopped the last reply. Then nothing starts again and no page opens. */
  const stoppedRef = useRef(false);
  useEffect(() => {
    if (status === 'submitted') stoppedRef.current = false;
  }, [status]);
  useEffect(() => {
    if (status !== 'ready' || stoppedRef.current) return;
    const last = messages[messages.length - 1] as any;
    if (!last || last.role !== 'assistant') return;
    if (hasVisibleContent(last)) {
      emptyRetryCount.current = 0;
      return;
    }
    if (emptyRetryCount.current >= EMPTY_REPLY_RETRIES) return; // The tail then offers Try again.
    emptyRetryCount.current += 1;
    void regenerate();
  }, [status, messages, regenerate]);

  const streaming = status === 'streaming' || status === 'submitted';
  const busy = streaming || uploadingFiles;

  // --- Persistent sessions: restore the last chat, autosave as you go ---
  const lastChatId = useClientStore((s) => s.lastChatId);
  const lastChatAt = useClientStore((s) => s.lastChatAt);
  const setLastChatId = useClientStore((s) => s.setLastChatId);
  const sessionIdRef = useRef<string | null>(null);
  const sessionLoadGenerationRef = useRef(0);
  const activeScopeKeyRef = useRef(scopeKey);
  activeScopeKeyRef.current = scopeKey;
  const restoredRef = useRef(false);
  // Tool calls this client already acted on. A restored chat fills it, so its old calls never run again.
  const handled = useRef<Set<string>>(new Set());
  type HistoryChat = ChatSessionSummary & { messages: typeof messages };
  const [historyPreview, setHistoryPreview] = useState<{ chat: HistoryChat; canReattach: boolean } | null>(
    null,
  );
  const pendingHistory = useRef<HistoryChat | null>(null);
  const priorScopeRef = useRef(scopeKey);

  useEffect(() => {
    if (priorScopeRef.current === scopeKey) return;
    priorScopeRef.current = scopeKey;
    sessionLoadGenerationRef.current += 1;
    setHistoryPreview(null);
    const pending = pendingHistory.current;
    pendingHistory.current = null;
    if (pending && chatScopeKey(pending.scope) === scopeKey) {
      sessionIdRef.current = pending._id;
      seedHandledToolCalls(handled.current, pending.messages);
      setMessages(pending.messages);
    } else {
      sessionIdRef.current = null;
      setMessages([]);
    }
    clearError();
  }, [scopeKey, setMessages, clearError]);

  const loadSession = useCallback(
    async (id: string, mode: 'history' | 'automatic' | 'reattach' = 'history') => {
      if (busy) return false;
      const generation = ++sessionLoadGenerationRef.current;
      const loadScopeKey = activeScopeKeyRef.current;
      try {
        // Ask starts this read on hover and when the page is idle.
        const data = await readChat(id);
        if (generation !== sessionLoadGenerationRef.current || loadScopeKey !== activeScopeKeyRef.current) {
          return false;
        }
        if (data?.ok && data.session?._id === id && Array.isArray(data.session.messages)) {
          const chat: HistoryChat = data.session;
          const action = historyAction(loadScopeKey, chat.scope, data.inboxName, mode === 'automatic');
          if (action === 'ignore') {
            setLastChatId(null);
            return false;
          }
          if (action !== 'resume') {
            if (action === 'reattach' && mode === 'reattach' && chat.scope) {
              // Rechecked on click. Install the transcript only after useChat
              // has the saved selection's transport.
              const links = chat.scope.inboxLinkIds;
              pendingHistory.current = chat;
              useClientStore.getState().clearBriefResponse();
              setChatScope({
                ...chat.scope,
                label: links
                  ? links.length
                    ? `${data.inboxName}, ${links.length} selected`
                    : `${data.inboxName} inbox`
                  : 'Area',
              });
              return true;
            }
            setHistoryPreview({ chat, canReattach: action === 'reattach' });
            return false;
          }
          useClientStore.getState().clearBriefResponse();
          setHistoryPreview(null);
          sessionIdRef.current = id;
          if (chatScopeKind === 'global') setLastChatId(id);
          seedHandledToolCalls(handled.current, chat.messages);
          setMessages(chat.messages);
          // An error belongs to the chat where it occurred.
          clearError();
          return true;
        }
      } catch {
        // history is best-effort; a failed load just starts fresh
      }
      return false;
    },
    [busy, chatScopeKind, setChatScope, setLastChatId, setMessages, clearError],
  );

  // First open: pick up where the user left off — but only if that
  // conversation is RECENT. Restoring an hours-old thread on cmd+k reads as
  // a bug, not a continuation; stale sessions stay in history instead.
  useEffect(() => {
    if (preview || thread || !aiBarOpen || restoredRef.current) return;
    restoredRef.current = true;
    const fresh = lastChatAt && Date.now() - lastChatAt < CHAT_RESTORE_WINDOW_MS;
    if (
      !useClientStore.getState().assistantBriefRequest &&
      !useClientStore.getState().assistantPrompt &&
      chatScopeKind === 'global' &&
      lastChatId &&
      fresh &&
      messages.length === 0
    ) {
      void loadSession(lastChatId, 'automatic');
    }
  }, [preview, thread, aiBarOpen, chatScopeKind, lastChatId, lastChatAt, messages.length, loadSession]);

  // The thread: one canonical session, loaded once. `baseUpdatedAt` is the
  // copy this client saw, so a save from two devices merges instead of
  // overwriting (docs/albatross-thread.md, "Saving").
  const baseUpdatedAtRef = useRef(0);
  const threadSessionId = thread?.sessionId ?? null;
  const threadWorkId = thread?.scope.workId ?? null;
  const threadInitial = thread?.initialMessages;
  useEffect(() => {
    if (!preview || !threadSessionId || !threadInitial) return;
    sessionIdRef.current = threadSessionId;
    setMessages(threadInitial as never);
  }, [preview, threadSessionId, threadInitial, setMessages]);
  // The thread saves only after its stored copy loaded: a save with base 0
  // before then would race the load (docs/albatross-thread.md, "The timeline").
  const [threadReady, setThreadReady] = useState(false);
  useEffect(() => {
    if (!threadSessionId || !threadWorkId || preview) return;
    let cancelled = false;
    sessionIdRef.current = threadSessionId;
    restoredRef.current = true;
    setThreadReady(false);
    const generation = ++sessionLoadGenerationRef.current;
    const settled = () => !cancelled && generation === sessionLoadGenerationRef.current;
    fetch(`/api/chats?workThread=${encodeURIComponent(threadWorkId)}`)
      .then((res) => res.json())
      .then((data) => {
        if (!settled()) return;
        if (data?.ok && data.session && Array.isArray(data.session.messages)) {
          baseUpdatedAtRef.current = Number(data.session.updatedAt) || 0;
          seedHandledToolCalls(handled.current, data.session.messages);
          // A message the user sent while the copy loaded stays: merge, do not replace.
          setMessages((current) => addMergedThreadMessages(data.session.messages, current));
        }
      })
      .catch(() => undefined)
      .finally(() => {
        if (settled()) setThreadReady(true);
      });
    return () => {
      cancelled = true;
    };
  }, [threadSessionId, threadWorkId, preview, setMessages]);

  // Autosave once the stream settles (debounced so multi-step turns save once).
  useEffect(() => {
    if (preview || status === 'streaming' || status === 'submitted') return;
    if (thread && !threadReady) return;
    if (!messages.length || !sessionIdRef.current) return;
    const id = sessionIdRef.current;
    return scheduleChatSave(
      () => {
        void fetch('/api/chats', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            id,
            messages,
            scopeKind: chatScopeKind,
            areaId: chatScopeAreaId || undefined,
            inboxLinkIds: inboxLinkIds ?? undefined,
            workId: chatScopeWorkId || undefined,
            ...(thread ? { baseUpdatedAt: baseUpdatedAtRef.current } : {}),
          }),
        })
          .then(async (res) => {
            const data = await res.json().catch(() => null);
            const at = Number(data?.session?.updatedAt);
            if (thread && Number.isFinite(at) && at > 0) baseUpdatedAtRef.current = at;
            // Messages another device wrote: keep them, or the next save drops them.
            if (thread && Array.isArray(data?.mergedMessages) && data.mergedMessages.length) {
              seedHandledToolCalls(handled.current, data.mergedMessages);
              setMessages((current) =>
                addMergedThreadMessages(current, data.mergedMessages as typeof current),
              );
            }
            return qc.invalidateQueries({ queryKey: ['chat-sessions'] });
          })
          .catch(() => undefined);
      },
      () => !thread && (activeScopeKeyRef.current !== scopeKey || sessionIdRef.current !== id),
    );
  }, [
    scopeKey,
    inboxLinkIds,
    preview,
    thread,
    threadReady,
    chatScopeAreaId,
    chatScopeKind,
    chatScopeWorkId,
    messages,
    status,
    qc,
    setMessages,
  ]);

  // --- Steering (docs/albatross-threads.md, T7–T9; lead decisions 5, 6, 8) ---
  const steer = thread?.steer;
  const steerRun = steer?.run ?? null;
  // The route chip is the one control (Run → Ask → Hold with Tab). A new run puts it back on Run.
  const [runRouteOn, setRunRouteOn] = useState(true);
  const [redirectRunId, setRedirectRunId] = useState<string | null>(null);
  const steerRunId = steerRun?.id ?? null;
  useEffect(() => {
    if (steerRunId) setRunRouteOn(true);
  }, [steerRunId]);
  const composerMode: ThreadComposerMode = threadComposerMode({
    run: steerRun,
    // A run takes words only, so a file goes to the chat.
    askInstead: !runRouteOn || pendingFiles.length > 0,
    redirectRunId,
  });
  const markNote = useCallback(
    (noteId: string, failed: boolean) =>
      setMessages(
        (current) =>
          current.map((item) => (item.id === noteId ? withSteerFailed(item, failed) : item)) as never,
      ),
    [setMessages],
  );
  // A note is a user bubble with the steer mark and no chat turn; the autosave keeps it.
  const steerNote = useCallback(
    async (runId: string, text: string) => {
      if (!steer) return false;
      const message = steerNoteMessage(text, runId);
      setMessages((current) => [...current, message] as never);
      const sent = await steer.send(runId, text, message.id).catch(() => false);
      if (!sent) markNote(message.id, true);
      return true;
    },
    [steer, setMessages, markNote],
  );
  const redirectSend = useCallback(
    async (runId: string, text: string) => {
      if (!steer) return false;
      const message = steerNoteMessage(text, runId, { redirect: true });
      setMessages((current) => [...current, message] as never);
      const ok = await steer.resume(runId, text).catch(() => false);
      if (!ok) markNote(message.id, true);
      setRedirectRunId(null);
      return true;
    },
    [steer, setMessages, markNote],
  );
  const stopAndRedirect = useCallback(async () => {
    if (!steer || !steerRun) return;
    const stopped = await steer.stop(steerRun.id).catch(() => false);
    if (!stopped) return;
    setRedirectRunId(steerRun.id);
    focusThreadComposer();
  }, [steer, steerRun]);
  // The chat Stop also stops the reply on the server (T11).
  const stopReply = useCallback(() => {
    stoppedRef.current = true;
    stop();
    if (threadSessionId && !preview)
      void fetch('/api/agent/stop', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ sessionId: threadSessionId }),
      }).catch(() => undefined);
  }, [stop, threadSessionId, preview]);
  // A reply that kept going (T5): when the row leaves "Reply in progress", the saved reply is on the server.
  const replyInProgress = Boolean(thread?.replyInProgress);
  const replyWasRunningRef = useRef(replyInProgress);
  useEffect(() => {
    const was = replyWasRunningRef.current;
    replyWasRunningRef.current = replyInProgress;
    if (!was || replyInProgress || !threadWorkId || preview) return;
    fetch(`/api/chats?workThread=${encodeURIComponent(threadWorkId)}`)
      .then((res) => res.json())
      .then((data) => {
        if (data?.ok && data.session && Array.isArray(data.session.messages)) {
          baseUpdatedAtRef.current = Number(data.session.updatedAt) || 0;
          setMessages((current) => addMergedThreadMessages(current, data.session.messages as typeof current));
        }
      })
      .catch(() => undefined);
  }, [replyInProgress, threadWorkId, preview, setMessages]);

  // A control that leaves the page gives the focus to the field. On a touch
  // screen that would open the keyboard, so there the focus stays.
  const focusComposer = useCallback(() => {
    if (typeof window === 'undefined' || window.matchMedia?.('(pointer: coarse)').matches) return;
    requestAnimationFrame(() => inputWrapRef.current?.querySelector('textarea')?.focus());
  }, []);

  // The button that changes the size can leave the page with it.
  const moveTo = (frame: ChatFrame) => {
    setPresentation(frame);
    focusComposer();
  };

  const startNewChat = useCallback(() => {
    if (busy) return;
    sessionLoadGenerationRef.current += 1;
    sessionIdRef.current = null;
    useClientStore.getState().clearBriefResponse();
    if (chatScopeKind === 'global') setLastChatId(null);
    setMessages([]);
    clearError();
    focusComposer();
  }, [busy, chatScopeKind, setLastChatId, setMessages, clearError, focusComposer]);

  const { data: sessionsData } = useQuery({
    queryKey: ['chat-sessions', scopeKey],
    queryFn: async () => {
      const params = new URLSearchParams({ scopeKind: chatScopeKind });
      if (chatScopeAreaId) params.set('areaId', chatScopeAreaId);
      if (chatScopeWorkId) params.set('workId', chatScopeWorkId);
      const res = await fetch(`/api/chats?${params.toString()}`);
      const data = await res.json();
      return (data?.sessions || []) as ChatSessionSummary[];
    },
    enabled: aiBarOpen && !preview && !thread,
    staleTime: 30_000,
  });
  const chatSessions = sessionsData || [];

  // Auto-focus the textarea when the sidebar opens.
  useEffect(() => {
    if (aiBarOpen) requestAnimationFrame(() => inputWrapRef.current?.querySelector('textarea')?.focus());
  }, [aiBarOpen]);

  // The capture door. The rail button, the "n" shortcut, a selection, and
  // the empty states all raise `captureOpen`. The bar opens with the chip
  // preset to Hold and the seed text in the field. The takeover is gone.
  const captureOpen = useClientStore((s) => s.captureOpen);
  const captureSeed = useClientStore((s) => s.captureSeed);
  const setCaptureOpen = useClientStore((s) => s.setCaptureOpen);
  const [door, setDoor] = useState<DoorRequest | null>(null);
  useEffect(() => {
    if (!captureOpen) return;
    // On the Work thread the page is the chat: its composer takes the door.
    if (!thread && isWorkThreadOpen(useClientStore.getState())) return;
    setDoor((current) => ({ seed: captureSeed, nonce: (current?.nonce ?? 0) + 1 }));
    if (!thread) setAiBarOpen(true);
    setCaptureOpen(false);
  }, [captureOpen, captureSeed, thread, setAiBarOpen, setCaptureOpen]);

  // Hold from the bar: one capture with the chat conversation as its source.
  // The response carries the parsed cards for the landing. New Work gets its
  // plan kick after the landing, never before the user saw the card.
  const holdFromBar = useCallback(async (text: string): Promise<HoldCard[]> => {
    const result = await holdText({ text, conversationId: sessionIdRef.current || newChatId() });
    return result.cards;
  }, []);
  const [keptReplies, setKeptReplies] = useState<ReadonlySet<string>>(() => new Set());
  const afterHeld = useCallback((cards: HoldCard[]) => {
    void kickAdvance(cards.map((card) => card.id));
  }, []);

  const messageSnapshot = useRef(messages);
  messageSnapshot.current = messages;
  const toolSignature = toolPartSignature(messages);

  const threadRuns = thread?.runs;
  const threadRenderRun = thread?.renderRun;
  const partHandlers = useMemo<ChatPartHandlers>(
    () => ({
      answer: answerHitl,
      respondApproval,
      openDraft: (draft) => {
        showPageBesideChat();
        openComposeNew(draft);
      },
      openThread: (target) => {
        showReaderBesideChat();
        routeEmailPreviewThread(target, { setThreadAccount, setSelectedThread });
      },
      personalDetails: personalDetails.data?.details,
      secure: {
        items: secureDetails.data?.items ?? NO_SECURE_ITEMS,
        enabled: Boolean(secureDetails.data?.enabled),
        openSheet: openSecureSheet,
      },
      stepRun: threadRuns && threadRenderRun ? { runs: threadRuns, render: threadRenderRun } : undefined,
    }),
    [
      answerHitl,
      respondApproval,
      openComposeNew,
      setThreadAccount,
      setSelectedThread,
      personalDetails.data?.details,
      secureDetails.data,
      openSecureSheet,
      threadRuns,
      threadRenderRun,
    ],
  );

  // --- UI tool intercept ---
  useEffect(() => {
    if (!toolSignature || preview) return;
    for (const m of messageSnapshot.current) {
      if (m.role !== 'assistant') continue;
      for (const part of m.parts || []) {
        const type = (part as any).type;
        if (typeof type !== 'string') continue;
        // Tool calls arrive either as static `tool-<name>` parts or, via some
        // providers (OpenRouter), as `dynamic-tool` parts carrying `toolName`.
        // Resolve the name from both so UI actions (compose, focus, …) fire
        // regardless of which shape the model emits.
        const name =
          type === 'dynamic-tool'
            ? (part as any).toolName
            : type.startsWith('tool-')
              ? type.replace(/^tool-/, '')
              : '';
        if (name?.startsWith('document_') && (part as any).state === 'output-available') {
          const result = (part as any).output;
          const id = (part as any).toolCallId;
          if (result?.documentId && id && !handled.current.has(id)) {
            handled.current.add(id);
            void qc.invalidateQueries({ queryKey: ['document', result.documentId] });
          }
        }
        if (name === 'google_document_edit' && (part as any).state === 'output-available') {
          const result = (part as any).output;
          const id = (part as any).toolCallId;
          if (result?.status === 'proposed' && result.fileId && id && !handled.current.has(id)) {
            handled.current.add(id);
            qc.setQueryData(
              ['google-document-suggestions', result.connectionId, result.fileId],
              (current: any[] = []) =>
                current.some((item) => item.suggestionId === result.suggestionId)
                  ? current
                  : [...current, result],
            );
          }
        }
        if (!name?.startsWith('ui_')) continue;
        const state = (part as any).state;
        if (state !== 'input-available' && state !== 'output-available') continue;
        const callId = (part as any).toolCallId;
        if (!callId || handled.current.has(callId)) continue;
        handled.current.add(callId);

        const args = (part as any).input || {};
        try {
          if (name === 'ui_focus_thread' && args.threadId) {
            showReaderBesideChat();
            if (args.account) setThreadAccount(args.account);
            setSelectedThread(args.threadId);
          } else if (name === 'ui_set_query' && args.query) {
            setQuery(args.query);
          } else if (name === 'ui_open_compose') {
            showPageBesideChat();
            openComposeNew({
              to: args.to,
              cc: args.cc,
              bcc: args.bcc,
              subject: args.subject,
              body: args.body,
            });
          } else if (name === 'ui_open_reply') {
            showReaderBesideChat();
            if (args.account) setThreadAccount(args.account);
            if (args.threadId) setSelectedThread(args.threadId);
            setPendingReplyBody(args.body || '');
          } else if (name === 'ui_toast') {
            const kind = args.kind || 'info';
            const fn = (toast as any)[kind] || toast;
            fn(args.message || '');
          } else if (name === 'ui_close_bar') {
            // The bar is now the persistent sidebar; only close on explicit
            // request, with a delay so the user sees the final assistant text.
            setTimeout(() => setAiBarOpen(false), 1200);
          } else if (name === 'ui_switch_account' && args.account) {
            // Unified inbox: route the agent's account choice to the operating
            // (thread) account rather than collapsing the inbox view.
            setThreadAccount(args.account);
          }
        } catch (cause) {
          // The server already told the model this worked. The user reads the
          // failure now, and the model reads it on the next request.
          console.warn('[agent-ui-tool-failed]', { tool: name, error: String(cause) });
          clientToolFailuresRef.current.push(name);
          toast.error(uiToolFailureText(name));
        }
      }
    }
  }, [
    toolSignature,
    preview,
    qc,
    setQuery,
    setSelectedThread,
    openComposeNew,
    setThreadAccount,
    setPendingReplyBody,
    setAiBarOpen,
  ]);

  // A finished reply about one mail, event, or file opens it beside a full
  // chat, where no page shows yet. In the corner and in a split the page is
  // the user's own, so the card in the reply waits for a tap.
  const wasStreamingRef = useRef(false);
  useEffect(() => {
    const ended = wasStreamingRef.current && !streaming;
    wasStreamingRef.current = streaming;
    if (!ended || thread || useClientStore.getState().assistantPresentation !== 'full') return;
    if (!useClientStore.getState().aiBarOpen) return;
    // A stopped or failed reply, and a reply that waits for an answer, keep the chat in view.
    if (stoppedRef.current || status !== 'ready') return;
    const reply = messageSnapshot.current.at(-1);
    if (!hasVisibleContent(reply)) return;
    if (assistantStatus({ messages: messageSnapshot.current, streaming: false }).phase !== 'idle') return;
    const open = conversationSubject(reply);
    if (open) void executeShapeAction(open, buildShapeActionDeps(qc));
  }, [streaming, status, thread, qc]);

  // Refresh server queries when any mutating mail tool finishes.
  useEffect(() => {
    if (!toolSignature || preview) return;
    for (const m of messageSnapshot.current) {
      for (const part of m.parts || []) {
        const type = (part as any).type;
        const state = (part as any).state;
        if (typeof type !== 'string' || state !== 'output-available') continue;
        const callId = (part as any).toolCallId;
        if (!callId || handled.current.has(`refresh:${callId}`)) continue;
        const name =
          type === 'dynamic-tool'
            ? (part as any).toolName || ''
            : type.startsWith('tool-')
              ? type.slice(5)
              : '';
        if (/^(archive|trash|mark_|send_|reply|add_label|remove_label|snooze|unsnooze)/.test(name)) {
          handled.current.add(`refresh:${callId}`);
          qc.invalidateQueries({ queryKey: ['search'] });
          qc.invalidateQueries({ queryKey: ['thread'] });
        }
      }
    }
  }, [toolSignature, preview, qc]);

  // `files` is false for a request that did not come from the composer. The files
  // in the composer then stay there: the user did not send them yet.
  const send = async (text: string, { files: takesFiles = true }: { files?: boolean } = {}) => {
    const trimmed = text.trim();
    const { sent: filesForTurn, kept } = filesOfTurn(pendingFiles, takesFiles);
    if ((!trimmed && !filesForTurn.length) || busy || sendingFilesRef.current) return false;
    const validationError = validateChatFiles(filesForTurn);
    if (validationError) {
      toast.error(validationError);
      return false;
    }
    sendingFilesRef.current = true;
    sessionLoadGenerationRef.current += 1;
    emptyRetryCount.current = 0; // fresh turn — reset empty-completion retries

    let stagedUploads: StagedChatUpload[] = [];
    if (filesForTurn.length) {
      setUploadingFiles(true);
      try {
        stagedUploads = await stageChatFiles(filesForTurn);
      } catch (err: any) {
        toast.error(err?.message || 'Could not upload files for the assistant');
        sendingFilesRef.current = false;
        setUploadingFiles(false);
        return false;
      }
      setUploadingFiles(false);
    }

    // Lazily mint a session id on the first message so autosave has a home
    // and the conversation shows up in history.
    if (!sessionIdRef.current) {
      sessionIdRef.current = newChatId();
      if (chatScopeKind === 'global') setLastChatId(sessionIdRef.current);
    }
    const activeAccount =
      threadAccount && threadAccount !== ALL_ACCOUNTS
        ? threadAccount
        : account && account !== ALL_ACCOUNTS
          ? account
          : '';
    const contextLines = [
      assistantPageContext(
        useClientStore.getState().primaryView,
        useClientStore.getState().assistantDocument,
      ),
      inboxLinkIds
        ? ''
        : activeAccount
          ? `Active account: ${activeAccount}`
          : 'Working across all mailboxes (call list_accounts to enumerate).',
      // A mail that stays selected behind another page is not the current item.
      !inboxLinkIds && selectedThreadId && showsReader(useClientStore.getState().primaryView)
        ? `Currently focused thread id: ${selectedThreadId}`
        : '',
      chatScopeKind === 'area' && chatScopeAreaId
        ? `This conversation is scoped to Albatross Area ${chatScopeAreaId}. Keep context and questions within that Area unless the user explicitly broadens scope.`
        : '',
      attachedItemContext(sessionIdRef.current, trimmed),
    ]
      .filter(Boolean)
      .join('\n');
    const uploadContext = stagedUploads.length
      ? [
          'Files uploaded in this user turn. To attach one of these files to a task card, call tasks_attach_file with the matching chatUploadId:',
          ...stagedUploads.map(
            (file) =>
              `- ${file.name} (${file.contentType || 'application/octet-stream'}, ${file.size} bytes): chatUploadId=${file.uploadId}`,
          ),
        ].join('\n')
      : '';
    const files = stagedUploads.map((file) => ({
      type: 'file' as const,
      filename: file.name,
      mediaType: file.contentType || 'application/octet-stream',
      url: chatUploadPath(file.uploadId),
    }));
    pendingFilesRef.current = kept;
    setPendingFiles(kept);
    void sendMessage(
      {
        text: trimmed || 'Use the attached file(s).',
        ...(files ? { files } : {}),
        // The thread sorts messages and runs by this time (docs/albatross-thread.md).
        metadata: { createdAt: Date.now() },
      } as any,
      {
        body: {
          extraSystem: [contextLines, uploadContext].filter(Boolean).join('\n\n') || undefined,
          // A request body replaces the transport body field by field, so it
          // carries the open document too (docs/albatross-document-handoff.md).
          contextAttachments: workContextAttachments(),
        },
      } as any,
    )
      .catch(() => toast.error('The message could not be sent. Your attachments remain in the conversation.'))
      .finally(() => {
        sendingFilesRef.current = false;
      });
    return true;
  };

  // A request handed over by another surface (the command palette). Send it
  // once, when the conversation is free.
  const sendRef = useRef(send);
  sendRef.current = send;
  // The composer's route: the run, the armed redirect, or the chat.
  const sendFromComposer = async (text: string) => {
    if (composerMode === 'run' && steerRun) return steerNote(steerRun.id, text);
    if (composerMode === 'redirect' && redirectRunId) {
      if (pendingFilesRef.current.length) {
        toast.error(RUN_WORDS_ONLY);
        return false;
      }
      return redirectSend(redirectRunId, text);
    }
    return send(text);
  };
  // "Send again" on a receipt: to the run that works now, else through the chat.
  const sendAgain = async (message: UIMessage) => {
    const text = userTextFromMessage(message);
    if (!text) return;
    if (steer && steerRun) {
      markNote(message.id, false);
      const sent = await steer.send(steerRun.id, text, message.id).catch(() => false);
      if (!sent) markNote(message.id, true);
      return;
    }
    void send(text, { files: false });
  };
  useEffect(() => {
    if (preview || !assistantPrompt || busy) return;
    if (!thread && isWorkThreadOpen(useClientStore.getState())) return;
    const prompt = useClientStore.getState().claimAssistantPrompt();
    if (!prompt) return; // Atomic claim also prevents Strict Mode double submission.
    restoredRef.current = true;
    if (!sessionIdRef.current) {
      sessionIdRef.current = newChatId();
      if (chatScopeKind === 'global') setLastChatId(sessionIdRef.current);
    }
    void sendRef.current(prompt, { files: false });
  }, [preview, thread, assistantPrompt, busy, chatScopeKind, setLastChatId]);

  useEffect(() => {
    if (!pendingBriefResponse || busy || thread) return;
    if (chatScopeKind !== 'global') {
      // Changing scope flushes the settled turn into its original session.
      restoredRef.current = true;
      setChatScope({ kind: 'global' });
      return;
    }
    const request = useClientStore.getState().claimBriefResponse(pendingBriefResponse.id);
    if (!request) return; // Atomic claim also prevents Strict Mode double submission.
    sessionLoadGenerationRef.current += 1;
    emptyRetryCount.current = 0;
    restoredRef.current = true;
    if (!sessionIdRef.current) {
      sessionIdRef.current = newChatId();
      if (chatScopeKind === 'global') setLastChatId(sessionIdRef.current);
    }
    void sendMessage(
      {
        text: `Regarding “${request.title}”:\n${request.response}`,
        metadata: { createdAt: Date.now() },
      } as any,
      {
        body: {
          briefResponse: request.reference,
          contextAttachments: [],
          areaDiscovery: undefined,
          extraSystem: undefined,
        },
      },
    );
  }, [pendingBriefResponse, busy, thread, sendMessage, chatScopeKind, setChatScope, setLastChatId]);

  const last = messages[messages.length - 1];
  // The model ended with no words, also after the retries.
  const noAnswer =
    status === 'ready' &&
    !stoppedRef.current &&
    last?.role === 'assistant' &&
    !hasVisibleContent(last) &&
    emptyRetryCount.current >= EMPTY_REPLY_RETRIES;
  const failure = error ?? (noAnswer ? NO_ANSWER : null);
  const activity = assistantStatus({ messages, streaming, failed: Boolean(failure) });
  const empty = !thread && messages.length === 0 && !error;
  const [draftLength, setDraftLength] = useState(0);
  // A mail that stays selected behind the calendar or the files is not open.
  const openMailSubject = useOpenMailSubject(
    thread || !showsReader(primaryView) ? null : selectedThreadId,
    threadAccount || inboxAccount,
  );
  const contextRows = contextSuggestions({
    scope: chatScopeKind,
    selectedMail: inboxLinkIds?.length,
    mailSubject: openMailSubject,
    documentPhrases:
      primaryView === 'files' && assistantDocument ? assistantPhrases(primaryView, assistantDocument) : null,
  });
  const startCapability = useStartCapability();
  const capabilityRows = useCapabilitySuggestions(aiBarOpen && empty && !contextRows);
  const suggestions: readonly AssistantSuggestion[] = contextRows ?? capabilityRows;
  const firstQuestion = userTextFromMessage(messages.find((message) => message.role === 'user')).trim();
  const savedTitle = chatSessions.find((session) => session._id === sessionIdRef.current)?.title?.trim();
  // The first question already stands at the top of a short chat. The header names a longer one.
  const chatTitle =
    empty || (messages.length <= 2 && (!savedTitle || firstQuestion.startsWith(savedTitle.replace(/…$/, ''))))
      ? null
      : savedTitle || firstQuestion;
  // The launcher shows this work while the panel is closed. A Work thread is a page of its own.
  const inThread = Boolean(thread);
  useEffect(() => {
    if (!inThread)
      useAssistantActivity.getState().publish({ phase: activity.phase, text: activity.text }, aiBarOpen);
  }, [inThread, activity.phase, activity.text, aiBarOpen]);
  useEffect(() => (inThread ? undefined : () => useAssistantActivity.getState().clear()), [inThread]);
  const lastMessageId = last?.id;
  const openCallKey = (last?.parts ?? [])
    .map((part) => (part as { toolCallId?: string }).toolCallId)
    .filter(Boolean)
    .join(' ');
  const openRequests = useMemo(() => new Set(openCallKey.split(' ')), [openCallKey]);
  const holdFor = (message: any, index: number) =>
    message.role === 'assistant' && sessionIdRef.current
      ? {
          conversationId: sessionIdRef.current,
          userText: precedingUserText(messages, index),
          kept: keptReplies.has(String(message.id)),
          onKept: afterHeld,
          onHeld: () => setKeptReplies((ids) => new Set(ids).add(String(message.id))),
        }
      : undefined;
  // The last reply ends at the companion, so its action stands there.
  const lastReplyHold =
    !inThread && last?.role === 'assistant' ? holdFor(last, messages.length - 1) : undefined;
  const lastReplyText = lastReplyHold && !busy ? replyTextFromMessage(last) : '';
  const timeline = thread
    ? mergeThreadTimeline(messages, thread.runs, {
        createdAt: (message) => messageCreatedAt(message as { metadata?: unknown }),
        startedRunIds: (message) => startedRunIds(message as { parts?: unknown[] }),
      })
    : null;
  const earlierCount = timeline
    ? timeline.filter((item) => item.kind === 'message' && item.at === null).length
    : 0;
  const timelineWithExtras = timeline ? interleaveThreadExtras(timeline, thread?.extras ?? []) : null;
  const messageIndex = new Map(messages.map((message, index) => [message.id, index]));
  const tail = (
    <>
      {thread?.replyInProgress && !busy ? <ReplyInProgressBubble onStop={stopReply} /> : null}
      {messages.length || error ? (
        <AssistantTail
          status={activity}
          error={failure}
          runWorks={Boolean(steerRun)}
          // Long conversations can hit a limit mid-turn; let the user pick up
          // where it stopped (the server windows the transcript, so the retry fits).
          continueLabel={noAnswer ? 'Try again' : 'Continue'}
          onContinue={() =>
            noAnswer ? void regenerate() : void sendMessage(undefined, { body: { continuation: true } })
          }
          action={
            lastReplyHold && lastReplyText && last ? (
              <HoldReply key={last.id} messageId={last.id} replyText={lastReplyText} hold={lastReplyHold} />
            ) : null
          }
        />
      ) : null}
    </>
  );

  return (
    <section
      className="assistant-chat"
      data-chat-state={empty ? 'empty' : 'active'}
      data-chat-draft={draftLength > 150 || pendingFiles.length > 0 ? 'long' : undefined}
      data-chat-place={thread ? 'thread' : presentation}
      aria-label="Conversation"
      onDragOver={(event) => {
        if (event.dataTransfer.types.includes('Files')) event.preventDefault();
      }}
      onDrop={(event) => {
        if (event.dataTransfer.files.length) {
          event.preventDefault();
          if (!busy) addFiles(Array.from(event.dataTransfer.files));
        }
      }}
      onPaste={(event) => {
        const files = Array.from(event.clipboardData.files);
        if (files.length) {
          event.preventDefault();
          if (!busy) addFiles(files);
        }
      }}
    >
      {historyPreview ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) {
              sessionLoadGenerationRef.current += 1;
              setHistoryPreview(null);
            }
          }}
        >
          <DialogContent className="max-h-[80dvh] min-w-0 overflow-hidden">
            <DialogHeader>
              <DialogTitle className="truncate pr-6">{historyPreview.chat.title}</DialogTitle>
              <DialogDescription>
                {historyPreview.canReattach
                  ? 'This chat uses a different mail selection. Reopen its original context to continue.'
                  : 'This chat is read-only because its original context is unavailable.'}
              </DialogDescription>
            </DialogHeader>
            <div className="max-h-[48dvh] space-y-3 overflow-y-auto text-sm">
              {historyPreview.chat.messages.map((message) => (
                <div key={message.id}>
                  <div className="text-xs font-medium text-muted-foreground">
                    {message.role === 'user' ? 'You' : 'Albatross'}
                  </div>
                  <p className="whitespace-pre-wrap break-words">
                    {userTextFromMessage(message) || 'Tool activity'}
                  </p>
                </div>
              ))}
            </div>
            {historyPreview.canReattach ? (
              <Button disabled={busy} onClick={() => void loadSession(historyPreview.chat._id, 'reattach')}>
                {historyPreview.chat.scope?.inboxLinkIds
                  ? 'Reattach original mail and continue'
                  : 'Continue in Area'}
              </Button>
            ) : null}
          </DialogContent>
        </Dialog>
      ) : null}
      {thread ? null : (
        <header data-assistant-header className="assistant-header">
          <DropdownMenu>
            <DropdownMenuTrigger asChild>
              <button
                type="button"
                className="assistant-title"
                disabled={busy}
                title={chatTitle || 'Past chats'}
              >
                <span className="truncate">{chatTitle || 'Past chats'}</span>
                <ChevronDown aria-hidden className="size-3.5 shrink-0" />
              </button>
            </DropdownMenuTrigger>
            <DropdownMenuContent align="start" className="max-h-80 w-72 overflow-y-auto">
              {empty ? null : (
                <>
                  <DropdownMenuItem onSelect={startNewChat} disabled={busy}>
                    Start a new chat
                  </DropdownMenuItem>
                  <DropdownMenuSeparator />
                </>
              )}
              <DropdownMenuLabel>Past chats</DropdownMenuLabel>
              {chatSessions.length === 0 ? (
                <DropdownMenuItem disabled>No saved chats yet</DropdownMenuItem>
              ) : (
                chatSessions.map((session) => (
                  <DropdownMenuItem
                    key={session._id}
                    onSelect={() => void loadSession(session._id)}
                    disabled={busy}
                    className="flex items-baseline gap-3"
                  >
                    <span className="min-w-0 flex-1 truncate text-[12.5px] text-[var(--color-text)]">
                      {session.title || 'Untitled chat'}
                    </span>
                    <span className="shrink-0 text-[11px] text-[var(--color-text-muted)]">
                      {formatDate(session.updatedAt)}
                    </span>
                  </DropdownMenuItem>
                ))
              )}
            </DropdownMenuContent>
          </DropdownMenu>
          <div className="assistant-header__actions">
            {empty ? null : (
              <HeaderAction label="New chat" onClick={startNewChat} disabled={busy}>
                <Plus className="size-4" />
              </HeaderAction>
            )}
            {shrink ? (
              <HeaderAction label={shrink.label} onClick={() => moveTo(shrink.to)} desktop>
                <Minimize2 className="size-[15px]" />
              </HeaderAction>
            ) : null}
            {grow ? (
              <HeaderAction label={grow.label} onClick={() => moveTo(grow.to)} desktop>
                <Maximize2 className="size-[15px]" />
              </HeaderAction>
            ) : null}
            <HeaderAction label="Close" title="Close (⌘K)" onClick={() => setAiBarOpen(false)}>
              <X className="size-4" />
            </HeaderAction>
          </div>
        </header>
      )}

      {thread && timelineWithExtras ? (
        <ChatContainer
          className="relative flex-1"
          scrollButton={thread.scrollButton ?? null}
          scrollMemory={thread.memory?.scroll}
        >
          <ChatContainerContent data-thread-column className="gap-5 px-4 py-4">
            <OpenRequestContext.Provider value={openRequests}>
              <ChatPartContext.Provider value={partHandlers}>
                {thread.intro}
                {earlierCount ? <TimelineDivider label={EARLIER_CHAT_DIVIDER} /> : null}
                {timelineWithExtras.map((item, index) => {
                  if (item.kind === 'extra') {
                    return (
                      <ChatContainerMessage
                        key={`extra:${item.extra.id}`}
                        data-timeline-extra={item.extra.id}
                      >
                        {item.extra.node}
                      </ChatContainerMessage>
                    );
                  }
                  if (item.kind === 'run') {
                    return (
                      <ChatContainerMessage key={`run:${item.run.id}`} data-timeline-run={item.run.id}>
                        {thread.renderRun(item.run, item.continues)}
                      </ChatContainerMessage>
                    );
                  }
                  const message = item.message as any;
                  const ownIndex = messageIndex.get(message.id) ?? index;
                  const receipt =
                    message.role === 'user'
                      ? noteReceipt(message, thread.runs, { time: (at) => formatLogTime(at) })
                      : null;
                  return (
                    <ChatContainerMessage key={message.id}>
                      <MessageView
                        message={message}
                        streaming={streaming && message.id === lastMessageId}
                        // A message that started a run is a command, not knowledge to hold.
                        hold={
                          startedRunIds(message as { parts?: unknown[] }).length
                            ? undefined
                            : holdFor(message, ownIndex)
                        }
                      />
                      {receipt ? (
                        <NoteReceiptLine receipt={receipt} onSendAgain={() => void sendAgain(message)} />
                      ) : null}
                    </ChatContainerMessage>
                  );
                })}
                {tail}
                {thread.outro}
              </ChatPartContext.Provider>
            </OpenRequestContext.Provider>
          </ChatContainerContent>
        </ChatContainer>
      ) : null}

      {!thread && (briefContext || pendingBriefResponse) ? (
        <div
          className="assistant-column mb-2 flex items-center justify-between gap-2 text-[12px] text-[var(--color-text-muted)]"
          data-assistant-brief-context
        >
          <span className="truncate">
            {pendingBriefResponse ? 'Up next: ' : 'From your brief: '}
            {(pendingBriefResponse || briefContext)?.title}
          </span>
          <Button
            size="sm"
            variant="ghost"
            disabled={busy && !pendingBriefResponse}
            onClick={() => {
              if (pendingBriefResponse) useClientStore.setState({ assistantBriefRequest: null });
              else useClientStore.getState().clearBriefResponse();
            }}
          >
            {pendingBriefResponse ? 'Cancel' : 'Detach'}
          </Button>
        </div>
      ) : null}
      {thread ? null : empty ? (
        <AssistantEmptyAbove
          pose={draftLength ? 'listen' : 'rest'}
          progress={Math.min(1, draftLength / 90)}
          clerkEnabled={clerkEnabled}
          userName={userName}
          openItem={assistantDocument && primaryView === 'files' ? assistantDocument.title : openMailSubject}
          scopeLabel={chatScopeKind === 'global' ? null : chatScopeLabel}
        />
      ) : (
        <ChatContainer className="relative flex-1">
          <ChatContainerContent className="assistant-column gap-5 pb-8 pt-3">
            <OpenRequestContext.Provider value={openRequests}>
              <ChatPartContext.Provider value={partHandlers}>
                {messages.map((m, i) => {
                  const isLast = i === messages.length - 1;
                  // A reply with no words yet is the companion's line only.
                  if (isLast && !hasVisibleContent(m, streaming)) return null;
                  return (
                    <ChatContainerMessage key={m.id}>
                      <MessageView
                        message={m}
                        streaming={streaming && isLast}
                        hold={isLast ? undefined : holdFor(m, i)}
                      />
                    </ChatContainerMessage>
                  );
                })}
              </ChatPartContext.Provider>
            </OpenRequestContext.Provider>
            {tail}
          </ChatContainerContent>
        </ChatContainer>
      )}

      {/* The composer keeps one place in the tree. Before the first message it
          stands in the middle, under the companion; then it glides down. */}
      <div ref={inputWrapRef} data-thread-composer={thread ? '' : undefined} className="assistant-composer">
        {!thread && !empty && primaryView === 'files' && assistantDocument ? (
          <p
            data-assistant-document-context
            className="mb-2 truncate px-1 text-[12px] text-[var(--color-text-muted)]"
            title={assistantDocument.title}
          >
            {assistantDocument.title}
            {assistantDocument.dirty ? ' has unsaved changes' : ''}
          </p>
        ) : null}
        <ChatComposer
          placeholder={
            (thread?.steer ? threadComposerPlaceholder(composerMode) : null) ??
            thread?.placeholder ??
            (primaryView === 'files' && assistantDocument
              ? 'Describe the changes you have in mind…'
              : undefined)
          }
          busy={busy}
          streaming={streaming}
          hasFiles={pendingFiles.length > 0}
          onSendText={sendFromComposer}
          onDraftLength={thread ? undefined : setDraftLength}
          onStop={stopReply}
          draftMemory={thread?.memory?.draft}
          runRoute={
            thread?.steer && (steerRun || redirectRunId)
              ? {
                  selected: composerMode !== 'ask',
                  locked: composerMode === 'redirect',
                  onSelect: setRunRouteOn,
                }
              : undefined
          }
          onHold={holdFromBar}
          onHeld={afterHeld}
          door={door}
          reduceMotion={reduceMotion}
          secure={{ enabled: Boolean(secureDetails.data?.enabled), openSheet: openSecureSheet }}
          before={
            <>
              {thread?.steer && (steerRun || redirectRunId) ? (
                <ThreadRouteLine
                  mode={composerMode}
                  run={steerRun}
                  busy={busy}
                  onStopAndRedirect={() => void stopAndRedirect()}
                  onCancelRedirect={() => setRedirectRunId(null)}
                />
              ) : null}
              {chatScopeKind !== 'global' && !thread ? (
                <div className="flex px-2 pt-2">
                  <span className="assistant-chip" data-tone="scope">
                    <span className="truncate">
                      {chatScopeKind === 'work' ? 'Work' : 'Area'}: {chatScopeLabel || 'Current context'}
                    </span>
                    <button
                      type="button"
                      onClick={() => setChatScope({ kind: 'global' })}
                      disabled={busy}
                      aria-label={`Detach ${chatScopeKind}`}
                      title={`Detach ${chatScopeKind}`}
                      className="shrink-0 enabled:hover:text-[var(--color-danger)] disabled:cursor-not-allowed disabled:opacity-40"
                    >
                      <X className="size-3" />
                    </button>
                  </span>
                </div>
              ) : null}
              {pendingFiles.length ? (
                <div className="assistant-files">
                  {pendingFiles.map((file, index) => (
                    <span key={`${file.name}-${file.size}-${file.lastModified}`} className="assistant-chip">
                      <span className="truncate">{file.name}</span>
                      <button
                        type="button"
                        disabled={busy}
                        onClick={() => {
                          const next = pendingFilesRef.current.filter((_, i) => i !== index);
                          pendingFilesRef.current = next;
                          setPendingFiles(next);
                        }}
                        aria-label={`Remove ${file.name}`}
                        title={`Remove ${file.name}`}
                        className="hover:text-[var(--color-danger)]"
                      >
                        <X className="size-3" />
                      </button>
                    </span>
                  ))}
                  {uploadingFiles ? (
                    <span
                      role="status"
                      className="self-center px-1 text-[13px] text-[var(--color-text-muted)]"
                    >
                      {pendingFiles.length > 1 ? 'Uploading your files…' : 'Uploading your file…'}
                    </span>
                  ) : null}
                </div>
              ) : null}
            </>
          }
          leading={
            <>
              <Button
                variant="ghost"
                size="icon-sm"
                onClick={() => fileInputRef.current?.click()}
                disabled={busy}
                title="Attach a file"
                className="size-9 rounded-ui text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
              >
                <Paperclip className="size-4" />
                <span className="sr-only">Attach file</span>
              </Button>
              <input
                ref={fileInputRef}
                accept={CHAT_FILE_ACCEPT}
                type="file"
                multiple
                className="hidden"
                onChange={(event) => {
                  const picked = Array.from(event.target.files || []);
                  if (picked.length) addFiles(picked);
                  event.target.value = '';
                }}
              />
            </>
          }
        />
      </div>
      {thread ? null : (
        <AssistantEmptyBelow
          show={empty}
          // A draft or a file is a request of its own, so the rows step back.
          quiet={draftLength > 0 || pendingFiles.length > 0}
          suggestions={suggestions}
          disabled={busy}
          onStart={(suggestion) => {
            focusComposer();
            if (suggestion.prompt) void send(suggestion.prompt, { files: false });
            else if (suggestion.href) startCapability({ kind: 'open', href: suggestion.href });
          }}
          more={<WhatAlbatrossCanDo className="assistant-start" />}
        />
      )}
      <SecureItemSheet
        request={secureSheet?.request ?? null}
        onClose={() => {
          secureSheet?.onClosed?.();
          setSecureSheet(null);
        }}
        onSave={createSecureItem}
        onSaved={(item) => {
          secureSheet?.onSaved(item);
          void qc.invalidateQueries({ queryKey: SECURE_DETAILS_QUERY_KEY });
        }}
        hasDateOfBirth={Boolean(secureDetails.data?.items.some((item) => item.kind === 'date_of_birth'))}
      />
    </section>
  );
}

function HeaderAction({
  label,
  title = label,
  desktop = false,
  children,
  ...props
}: {
  label: string;
  title?: string;
  /** A phone has one size for the chat, so the size controls stay away there. */
  desktop?: boolean;
  disabled?: boolean;
  onClick: () => void;
  children: ReactNode;
}) {
  return (
    <Button
      variant="ghost"
      size="icon-sm"
      title={title}
      aria-label={label}
      className={cn('assistant-header__action', desktop && 'max-md:hidden')}
      {...props}
    >
      {children}
    </Button>
  );
}

/** While a reply runs, its thoughts and its running step are the companion's line, not content. */
/** Which files go with a request. Only the composer sends its files; they stay there for all other requests. */
export function filesOfTurn(pending: File[], fromComposer: boolean): { sent: File[]; kept: File[] } {
  return fromComposer ? { sent: pending, kept: [] } : { sent: [], kept: pending };
}

export function hasVisibleContent(message: any, streaming = false): boolean {
  if (!message) return false;
  if (message.role === 'user') return true;
  const carried = streaming ? runningToolCallId(message.parts) : null;
  for (const part of message.parts || []) {
    const type = part?.type;
    if (carried && part?.toolCallId === carried) continue;
    if (type === 'text' && (part.text || '').trim()) return true;
    const thought = type === 'reasoning' || type === 'thinking';
    if (thought && (part.text || part.reasoning || '').trim() && (!streaming || part.state === 'done'))
      return true;
    if (typeof type === 'string' && (type.startsWith('tool-') || type === 'dynamic-tool')) return true;
  }
  return false;
}

interface HoldReplyContext {
  conversationId: string;
  userText: string;
  kept?: boolean;
  onKept?: (cards: HoldCard[]) => void;
  onHeld?: () => void;
}

function HoldReply({
  messageId,
  replyText,
  hold,
}: {
  messageId: string;
  replyText: string;
  hold: HoldReplyContext;
}) {
  return (
    <HoldThisControl
      messageId={messageId}
      conversationId={hold.conversationId}
      userText={hold.userText}
      replyText={replyText}
      initiallyKept={hold.kept}
      onKept={(result) => {
        hold.onHeld?.();
        hold.onKept?.(result.existing ? [] : result.cards);
      }}
    />
  );
}

export const MessageView = memo(
  function MessageView({
    message,
    streaming = false,
    hold,
  }: {
    message: any;
    streaming?: boolean;
    hold?: HoldReplyContext;
  }) {
    const isUser = message.role === 'user';
    if (isUser) {
      const text = userTextFromMessage(message);
      return (
        <MessageBubble from="user">
          <MessageBubbleContent className="whitespace-pre-wrap">
            {text ? <p>{text}</p> : null}
            {(message.parts || [])
              .filter((part: any) => part.type === 'file' && isChatAttachmentUrl(part.url))
              .map((part: any) => (
                <a
                  key={part.url}
                  href={part.url}
                  download={part.url.startsWith('data:') ? part.filename || 'Attachment' : undefined}
                  target="_blank"
                  rel="noopener noreferrer"
                  className="mt-2 flex items-center gap-2 rounded-ui border border-[var(--color-border)] p-2 text-xs"
                >
                  {part.mediaType?.startsWith('image/') ? (
                    <img
                      src={part.url}
                      alt={part.filename || 'Attached image'}
                      className="size-12 rounded object-cover"
                    />
                  ) : (
                    <Paperclip className="size-4" />
                  )}
                  <span className="break-all">{part.filename || 'Attachment'}</span>
                </a>
              ))}
          </MessageBubbleContent>
        </MessageBubble>
      );
    }
    const replyText = streaming ? '' : replyTextFromMessage(message);
    const segments = groupMessageParts(message.parts || []);
    const lastWords = segments.findLastIndex(
      (segment) => segment.kind === 'part' && segment.part.type === 'text',
    );
    return (
      <MessageBubble from="assistant">
        <MessageBubbleContent className="flex w-full max-w-full flex-col gap-2.5 bg-transparent px-0 py-0">
          <Thought parts={message.parts || []} streaming={streaming} />
          {segments.map((segment, index) =>
            segment.kind === 'work-log' ? (
              <WorkLog
                key={segment.key}
                rows={segment.rows}
                // The steps fold when the words after them start, so a long
                // answer does not move when it ends.
                finished={
                  !streaming || (index < lastWords && segment.rows.every((row) => row.state !== 'running'))
                }
                renderRich={renderRichTool}
              />
            ) : segment.part.type === 'reasoning' || segment.part.type === 'thinking' ? null : (
              <Part
                key={`${message.id}-${segment.index}`}
                part={segment.part}
                shape={segment.shape ?? null}
                streaming={streaming}
              />
            ),
          )}
          {hold && replyText ? (
            <HoldReply messageId={String(message.id)} replyText={replyText} hold={hold} />
          ) : null}
        </MessageBubbleContent>
      </MessageBubble>
    );
  },
  (previous, next) =>
    previous.message === next.message &&
    previous.streaming === next.streaming &&
    previous.hold?.conversationId === next.hold?.conversationId &&
    previous.hold?.userText === next.hold?.userText &&
    previous.hold?.kept === next.hold?.kept &&
    previous.hold?.onKept === next.hold?.onKept,
);

function renderRichTool(toolName: string, output: unknown) {
  return <RichDisplayPart toolName={toolName} output={output} />;
}

function Thought({ parts, streaming }: { parts: any[]; streaming: boolean }) {
  const reasoning = parts.filter((part) => part.type === 'reasoning' || part.type === 'thinking');
  const text = reasoning.map((part) => part.text || part.reasoning || '').join('\n');
  const live = streaming && reasoning.some((part) => part.state !== 'done');
  const start = useRef<number | null>(null);
  const [duration, setDuration] = useState<number>();
  useEffect(() => {
    if (live && start.current == null) start.current = Date.now();
    if (!live && start.current != null && duration == null) setDuration(Date.now() - start.current);
  }, [live, duration]);
  // While it thinks, the companion says so. The text is here when it is done.
  if (live || !text.trim()) return null;
  return (
    <ThoughtChain className="w-full">
      <ThoughtChainStep status="done" defaultOpen={false}>
        <ThoughtChainTrigger>{reasoningLabel(live, duration)}</ThoughtChainTrigger>
        <ThoughtChainContent>
          <Markdown className="text-[12px] text-muted-foreground">{text}</Markdown>
        </ThoughtChainContent>
      </ThoughtChainStep>
    </ThoughtChain>
  );
}

// The composer, with the secret notice (docs/albatross-secure-store.md, V9;
// lead decision 14). A value that looks like a secret shows the notice on
// paste and on the first send. Return while it shows sends without the value:
// the marker stays in the sent text. "Save in Passwords and IDs" opens the
// add sheet with the value and takes it out of the draft.
function ChatComposer({
  onSendText,
  hasFiles,
  secure,
  before,
  draftMemory,
  onDraftLength,
  ...props
}: Omit<AskHoldComposerProps, 'value' | 'onValueChange' | 'canSend' | 'onSend'> & {
  onSendText: (text: string) => Promise<boolean>;
  hasFiles: boolean;
  secure?: { enabled: boolean; openSheet: SecureSheetOpener };
  /** How much text the draft holds. The companion follows it. */
  onDraftLength?: (length: number) => void;
  /** The thread's draft: read on mount, written on every change (T3). */
  draftMemory?: { get: () => string; set: (text: string) => void };
}) {
  const [value, setValue] = useState(() => draftMemory?.get() ?? '');
  // The thread keeps its draft across hops. An effect, not the state updater:
  // the write tells the rail, and a render must not update other components.
  useEffect(() => {
    draftMemory?.set(value);
  }, [draftMemory, value]);
  useEffect(() => onDraftLength?.(value.length), [onDraftLength, value.length]);
  const [noticeShown, setNoticeShown] = useState(false);
  const matches = useMemo(() => detectSecretShapes(value), [value]);
  const match = matches[0] ?? null;
  const noticeOpen = Boolean(match) && noticeShown;
  const send = () => {
    const draft = value;
    if (match) {
      if (!noticeShown) {
        setNoticeShown(true);
        return;
      }
      const sent = redactSecretShapes(draft).text;
      void onSendText(sent).then((accepted) => {
        if (!accepted) return;
        setValue((current) => (current === draft ? '' : current));
        setNoticeShown(false);
      });
      return;
    }
    void onSendText(draft).then((accepted) => {
      if (accepted) setValue((current) => (current === draft ? '' : current));
    });
  };
  const saveSecret = () => {
    if (!match || !secure) return;
    const item = secretToItem(match.kind, value.slice(match.start, match.end));
    if (!item) return;
    const original = value;
    const marked = draftWithMarker(value, match, savedMarker(match.kind));
    let saved = false;
    setValue(marked);
    setNoticeShown(false);
    secure.openSheet(
      { kind: item.kind, values: item.values },
      () => {
        saved = true;
      },
      () => {
        if (saved) return;
        // Nothing was saved: no marker may name an item that does not exist.
        // The draft goes back as it was, and the notice shows again.
        setValue((current) => (current === marked ? original : current));
        setNoticeShown(true);
      },
    );
  };
  return (
    <div
      onPasteCapture={(event) => {
        const text = event.clipboardData?.getData('text') ?? '';
        if (text && detectSecretShapes(text).length) setNoticeShown(true);
      }}
    >
      <AskHoldComposer
        {...props}
        value={value}
        onValueChange={setValue}
        canSend={Boolean(value.trim()) || hasFiles}
        hasFiles={hasFiles}
        onSend={send}
        // "Ask now" on the Hold line: the text goes to chat. When chat cannot
        // take it yet, the composer puts it back without a loss of a newer draft.
        onAsk={onSendText}
        before={
          <>
            {before}
            {noticeOpen && match ? (
              <SecretNotice
                kind={match.kind}
                canSave={secretNoticeCanSave(match.kind, secure?.enabled ?? false)}
                onSave={saveSecret}
                onSendWithout={send}
                disabled={props.busy}
              />
            ) : null}
          </>
        }
      />
    </div>
  );
}

/** The text of an assistant reply: its text parts, joined. Empty for tool-only turns. */
export function replyTextFromMessage(message: any): string {
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  return parts
    .filter((part: any) => part && part.type === 'text')
    .map((part: any) => String(part.text || ''))
    .join('\n')
    .trim();
}

/** The user's message the reply at `index` answers: the nearest one above it. */
export function precedingUserText(messages: any[], index: number): string {
  for (let i = index - 1; i >= 0; i -= 1) {
    if (messages[i]?.role === 'user') return userTextFromMessage(messages[i]);
  }
  return '';
}

function userTextFromMessage(message: any): string {
  // Be defensive: AI SDK 6 normally uses { parts: [{type:'text', text}] }, but
  // older shapes used { content: string } or { text: string }.
  if (typeof message?.content === 'string') return message.content;
  if (typeof message?.text === 'string') return message.text;
  const parts = Array.isArray(message?.parts) ? message.parts : [];
  return parts
    .filter((p: any) => p && p.type === 'text')
    .map((p: any) => p.text || '')
    .join('');
}

// Lets the deeply-nested Part renderer hand human-in-the-loop answers back to
// useChat, and route "open this draft" requests into the real composer.
export interface ChatPartHandlers {
  answer: (tool: string, toolCallId: string, output: Record<string, unknown>) => void;
  respondApproval?: (approvalId: string, approved: boolean) => void;
  openDraft?: (draft: { to?: string; cc?: string; bcc?: string; subject?: string; body?: string }) => void;
  openThread?: (target: { account: string; threadId: string }) => void;
  /** The saved personal details, so an `ask_form` fills its bound fields. */
  personalDetails?: readonly PersonalDetailView[];
  /** Passwords and IDs: the list (no values), the flag, and the one add sheet an `ask_secure_detail` card opens. */
  secure?: {
    items: readonly SecureItemView[];
    enabled: boolean;
    openSheet: (
      request: SecureSheetRequest,
      onSaved: (item: SecureItemView) => void,
      onClosed?: () => void,
    ) => void;
  };
  /** The thread's live runs: a `step_run` shape renders its run block in place. */
  stepRun?: { runs: readonly ThreadRunView[]; render: (run: ThreadRunView, continues: boolean) => ReactNode };
}
const NO_SECURE_ITEMS: readonly SecureItemView[] = [];
/** How many times an empty answer starts again without a word. */
const EMPTY_REPLY_RETRIES = 2;
const NO_ANSWER = new Error('No answer came back.');
type SecureSheetOpener = NonNullable<ChatPartHandlers['secure']>['openSheet'];

export const ChatPartContext = createContext<ChatPartHandlers>({ answer: () => {} });
/**
 * The calls of the last message. Only they can take an answer: the chat gives
 * an answer to its last message. Null outside a conversation, where each is open.
 */
export const OpenRequestContext = createContext<ReadonlySet<string> | null>(null);

function TimelineDivider({ label }: { label: string }) {
  return (
    <div
      data-slot="timeline-divider"
      className="flex items-center gap-3 py-1 text-[11px] text-[var(--color-text-muted)]"
    >
      <span aria-hidden className="h-px flex-1 bg-[var(--color-border)]" />
      <span>{label}</span>
      <span aria-hidden className="h-px flex-1 bg-[var(--color-border)]" />
    </div>
  );
}

// The chat's `ask_form`: one typed form, answered through addToolResult. The
// receipt shows "Saved to your details" from its own save flag before the
// server fills `savedToDetails` (docs/albatross-thread.md).
function AskFormPart({ part }: { part: any }) {
  const { answer, personalDetails } = useContext(ChatPartContext);
  const parsed = useMemo(() => formQuestionSchema.safeParse(part.input), [part.input]);
  if (part.state === 'input-streaming' || !parsed.success) return null;
  const form = parsed.data;
  const answered = part.state === 'output-available';
  const output = (part.output || {}) as Partial<FormAnswer> & { savedToDetails?: string[] };
  let receipt: FormReceipt | null = null;
  if (answered) {
    const values = output.skipped ? null : ((output.values ?? {}) as FormAnswer['values']);
    const boundFields = output.save
      ? form.fields.filter((field) => field.detailKey && values && values[field.id] !== undefined)
      : [];
    const savedLabels = output.savedToDetails ?? boundFields.map((field) => field.label);
    const keys = boundFields.map((field) => String(field.detailKey));
    receipt = {
      values,
      stateLine: output.skipped ? FORM_COPY.skipped : 'Answered',
      savedLabels,
      onUndoSave: keys.length ? () => undoPersonalDetails(keys) : undefined,
    };
  }
  return (
    <div className="max-w-[520px]">
      <FormQuestionCard
        form={form}
        mode="chat"
        details={personalDetails}
        receipt={receipt}
        onSubmit={(result) =>
          answer('ask_form', part.toolCallId, result as unknown as Record<string, unknown>)
        }
        onSkip={() => answer('ask_form', part.toolCallId, { values: {}, save: false, skipped: true })}
      />
    </div>
  );
}

// The chat's `ask_secure_detail` (docs/albatross-secure-store.md, V12): a card
// that opens the add sheet and waits. The answer names the item, never a
// value. "Already saved" comes from this client's own list.
function AskSecureDetailPart({ part }: { part: any }) {
  const { answer, secure } = useContext(ChatPartContext);
  const [opening, setOpening] = useState(false);
  const input = (part.input || {}) as Partial<SecureRequestInput>;
  if (part.state === 'input-streaming' || !input.kind || !input.reason) return null;
  const request: SecureRequestInput = {
    kind: input.kind,
    label: input.label ? String(input.label) : undefined,
    site: input.site ? String(input.site) : undefined,
    reason: String(input.reason),
  };
  const answered = part.state === 'output-available';
  const output = (part.output || null) as SecureRequestAnswer | null;
  const state: SecureRequestState = answered
    ? output && 'saved' in output && output.saved
      ? 'saved'
      : 'skipped'
    : opening
      ? 'opening'
      : 'pending';
  const existing = answered ? null : secureRequestExisting(secure?.items ?? [], request);
  const reply = (result: SecureRequestAnswer) =>
    answer('ask_secure_detail', part.toolCallId, result as unknown as Record<string, unknown>);
  return (
    <SecureRequestCard
      input={request}
      state={state}
      existing={existing}
      onAdd={() => {
        if (!secure) return;
        setOpening(true);
        secure.openSheet(
          {
            kind: request.kind,
            site: request.site ?? null,
            // The model chose this site: the sheet asks the user to check it.
            siteSuggested: Boolean(request.site),
            label: request.label ?? null,
          },
          (item) => {
            setOpening(false);
            reply({ saved: true, itemId: item.id });
          },
          () => setOpening(false),
        );
      }}
      onSkip={() => reply({ skipped: true })}
      onUseExisting={(item) => reply({ saved: true, itemId: item.id })}
      onOpenSettings={() => window.location.assign('/settings?tab=secure')}
    />
  );
}

// `albatross_handle_step`: the run block renders in place inside the thread.
// A steered note shows nothing extra (the run log says "Read your note"). In
// the global chat the compact card opens the Albatross.
function StepRunPart({ part, shape }: { part: any; shape: ToolShape | null }) {
  const { stepRun } = useContext(ChatPartContext);
  const state = part.state || 'input-available';
  if (!shape || shape.kind !== 'step_run') {
    if (state === 'output-available' && part.output?.ok !== false) return null;
    return (
      <ToolActivityRow
        activity={toolActivityLine(toolPartName(part), part.input, state, part.output, part.errorText)}
      />
    );
  }
  if (shape.action === 'steered') return null;
  const run = stepRun?.runs.find((row) => row.id === shape.runId);
  if (run && stepRun)
    return <div data-inline-run={run.id}>{stepRun.render(run, Boolean(run.parentRunId))}</div>;
  return <ShapeCard shape={shape} />;
}

// Renders the agent's questionnaire (the ask_user HITL tool) — up to four
// questions, each choice-based or free-text. Answers go back via addToolResult,
// which auto-continues the agent.
function AskUserPart({ part }: { part: any }) {
  const { answer } = useContext(ChatPartContext);
  const input = part.input || {};
  const questions = Array.isArray(input.questions) ? input.questions : [];
  const state = part.state;
  if (state === 'input-streaming') return null;
  if (!questions.length) return null;
  const answered = state === 'output-available';
  const answers = Array.isArray(part.output?.answers) ? part.output.answers : [];
  return (
    <AskUserForm
      questions={questions}
      answered={answered}
      answers={answers}
      onSubmit={(a: AskAnswer[]) => answer('ask_user', part.toolCallId, { answers: a })}
    />
  );
}

const Part = memo(function Part({
  part,
  shape = null,
  streaming = false,
}: {
  part: any;
  shape?: ToolShape | null;
  streaming?: boolean;
}) {
  const openRequests = useContext(OpenRequestContext);
  const type = part.type;
  if (type === 'text') {
    const text = part.text || '';
    // Skip empty text parts (the model emits these between tool calls).
    if (!text.trim()) return null;
    return (
      <Markdown
        streaming={streaming && part.state !== 'done'}
        className="assistant-prose prose prose-sm max-w-none text-[var(--color-text)] dark:prose-invert [&_a]:text-[var(--color-accent)]"
      >
        {text}
      </Markdown>
    );
  }
  if (type === 'dynamic-tool' || (typeof type === 'string' && type.startsWith('tool-'))) {
    const toolName = toolPartName(part);
    const waits =
      part.state === 'approval-requested' || (isHitlToolName(toolName) && part.state === 'input-available');
    if (waits && openRequests && !openRequests.has(part.toolCallId))
      return <PassedRequest toolName={toolName} part={part} />;
    if (toolName === 'ask_user') return <AskUserPart part={part} />;
    if (toolName === 'ask_form') return <AskFormPart part={part} />;
    if (toolName === 'ask_secure_detail') return <AskSecureDetailPart part={part} />;
    if (toolName === 'albatross_handle_step') return <StepRunPart part={part} shape={shape} />;
    if (isHitlToolName(toolName)) return <HitlToolPart toolName={toolName} part={part} />;
    if (isToolApprovalPart(part)) return <ToolApprovalCardPart toolName={toolName} part={part} />;
    // Successful display tools render their designed tool-ui component; the
    // quiet activity row still covers running/failed states below.
    const state = part.state || 'input-available';
    if (
      TOOL_UI_RENDERED_TOOLS.has(toolName) &&
      toolActivityState(state, part.output) === 'done' &&
      part.output?.ok
    ) {
      return <RichDisplayPart toolName={toolName} output={part.output} />;
    }
    // One consistent tool-activity grammar — the same quiet sentence rows the
    // Teach chat renders (components/ai-elements/tool-activity.tsx).
    return (
      <ToolActivityRow
        activity={toolActivityLine(toolName, part.input, state, part.output, part.errorText)}
      />
    );
  }
  return null;
});

// Non-ask_user human-in-the-loop forms (approval card, sliders, preferences,
// question flow), wired to the same addToolResult continuation.
function HitlToolPart({ toolName, part }: { toolName: string; part: any }) {
  const { answer } = useContext(ChatPartContext);
  return (
    <HitlPart
      toolName={toolName}
      part={part}
      onResult={(output) => answer(toolName, part.toolCallId, output)}
    />
  );
}

// A server-gated call waiting for (or stopped by) the user's approval.
function ToolApprovalCardPart({ toolName, part }: { toolName: string; part: any }) {
  const { respondApproval } = useContext(ChatPartContext);
  return (
    <ToolApprovalPart toolName={toolName} part={part} onRespond={(id, ok) => respondApproval?.(id, ok)} />
  );
}

// A successful show_* tool output, rendered with its tool-ui component. Falls
// back to null (→ activity row) when the payload is not renderable.
function RichDisplayPart({ toolName, output }: { toolName: string; output: any }) {
  const { openDraft, openThread } = useContext(ChatPartContext);
  return (
    <ToolUiDisplayPart
      toolName={toolName}
      output={output}
      onOpenDraft={openDraft}
      onOpenThread={openThread}
    />
  );
}
