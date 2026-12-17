import {
  convertToModelMessages,
  createUIMessageStream,
  createUIMessageStreamResponse,
  type UIMessage,
} from 'ai';
import { after, type NextRequest } from 'next/server';
import { hydrateChatAttachments } from '@/lib/ai/chat-upload-content';
import { agentChatId, readPriorRunContext, readRecoveryContext, resolveAgentRunId } from '@/lib/ai/execution';
import { describeModelError } from '@/lib/ai/log-error';
import { normalizeClientCapabilities, runAgent } from '@/lib/ai/loop';
import { sanitizeToolPairs } from '@/lib/ai/message-sanitize';
import { normalizeClientPlatform } from '@/lib/ai/system-prompt';
import { initialToolGroups, pageContextToolGroups, requestToolGroups } from '@/lib/ai/tool-groups';
import { boundToolResults } from '@/lib/ai/tool-result-cap';
import { clientToolFailureNote } from '@/lib/ai/ui-tool-calls';
import { readAreaDiscoveryContext } from '@/lib/albatross/area-discovery';
import {
  type DocumentContextAttachment,
  documentAttachmentContext,
  normalizeDocumentAttachment,
} from '@/lib/albatross/document-handoff';
import { applyFormAnswers } from '@/lib/albatross/form-answers';
import { InboxContextError, inboxContext } from '@/lib/albatross/inbox-context';
import {
  beginThreadReply,
  finishThreadReply,
  stopThreadReply,
  type ThreadReplyContext,
  threadReplyWorkId,
} from '@/lib/albatross/thread-replies';
import { readWorkChatContext, WorkContextNotFoundError } from '@/lib/albatross/work-chat-context';
import { reconcileWorkTurn } from '@/lib/albatross/work-turn-reconcile';
import { AuthRequiredError, requireCurrentUser } from '@/lib/auth/current-user';
import { type BriefResponseRef, briefResponseRefSchema } from '@/lib/brief/response';
import { BriefResponseContextError, readBriefResponseContext } from '@/lib/brief/response-context';
import { captureNarrativeTurn, narrativeEnabled } from '@/lib/narrative/service';
import { asksForAgenda, readAgenda } from '@/lib/obligations/agenda';
import { needsYouFlagFor } from '@/lib/obligations/contract';
import { enforceUserRateLimit, RateLimitError, rateLimitResponse } from '@/lib/rate-limit';
import { redactUserMessages } from '@/lib/secure/redact';
import { serverErrorMessage } from '@/lib/security/error-answer';
import { withDeadline } from '@/lib/shared/deadline';
import { compactMessage } from '@/lib/store/chat-sessions';

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
export const maxDuration = 300;

const MAX_AGENT_MESSAGES = 72;
const FULL_RECENT_MESSAGES = 28;
const MAX_MODEL_MESSAGE_BYTES = 180_000;
const MAX_COMPACT_TEXT_CHARS = 12_000;

interface AgentRequestBody {
  messages: UIMessage[];
  continuation?: boolean;
  extraSystem?: string;
  briefResponse?: BriefResponseRef;
  timezone?: string;
  areaDiscovery?:
    | { mode: 'teach' | 'area'; areaId?: string }
    | { mode: 'inbox'; areaId: string; linkIds: string[] };
  /** The Work of a thread, and the document open in its document mode (docs/albatross-document-handoff.md). */
  contextAttachments?: Array<{ kind: 'work'; id: string } | DocumentContextAttachment>;
  /** The client that renders the chat. Native clients get no web-only UI tools. Default web. */
  clientPlatform?: 'web' | 'ios' | 'macos';
  /** What the client renders beyond the base set, for example 'ask_form'. Unknown names are ignored. */
  clientCapabilities?: string[];
  /** The chat session id. A Work thread ("work-<id>") reply runs to its end on the server. */
  sessionId?: string;
  /** The `updatedAt` of the thread copy the client loaded, so the server save merges correctly. */
  threadBaseUpdatedAt?: number;
  /** UI tools (`ui_*`) that the client could not run since its last request. */
  clientToolFailures?: unknown;
}

export class InvalidContextAttachmentError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'InvalidContextAttachmentError';
  }
}

export type ContextAttachment = { kind: 'work'; id: string } | DocumentContextAttachment;

export function normalizeContextAttachments(value: unknown): ContextAttachment[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) throw new InvalidContextAttachmentError('contextAttachments must be an array.');
  if (value.length > 3) throw new InvalidContextAttachmentError('At most 3 context attachments are allowed.');
  const seen = new Set<string>();
  return value.map((entry): ContextAttachment => {
    if (!entry || typeof entry !== 'object')
      throw new InvalidContextAttachmentError('Invalid context attachment.');
    if ((entry as any).kind === 'document') {
      const document = normalizeDocumentAttachment(entry);
      if (!document) throw new InvalidContextAttachmentError('Invalid document context attachment.');
      if (seen.has('document')) throw new InvalidContextAttachmentError('Duplicate context attachment.');
      seen.add('document');
      return document;
    }
    const kind = (entry as any).kind;
    const id = typeof (entry as any).id === 'string' ? (entry as any).id.trim() : '';
    if (kind !== 'work' || !id || id.length > 180) {
      throw new InvalidContextAttachmentError('Invalid Work context attachment.');
    }
    const key = `${kind}:${id}`;
    if (seen.has(key)) throw new InvalidContextAttachmentError('Duplicate context attachment.');
    seen.add(key);
    return { kind, id };
  });
}

function messageText(message: UIMessage): string {
  const raw = message as any;
  if (typeof raw.content === 'string') return raw.content;
  if (!Array.isArray(raw.parts)) return '';
  return raw.parts
    .map((part: any) => {
      if (typeof part?.text === 'string') return part.text;
      if (part?.type === 'reasoning' && typeof part.reasoning === 'string') return part.reasoning;
      return '';
    })
    .filter(Boolean)
    .join('\n\n');
}

function compactOldMessage(message: UIMessage): UIMessage {
  const raw = message as any;
  const text = messageText(message).trim();
  const compactText = text
    ? text.slice(0, MAX_COMPACT_TEXT_CHARS)
    : `[Earlier ${raw.role || 'conversation'} message omitted because it contained only tool/UI payloads.]`;
  return {
    ...raw,
    parts: [{ type: 'text', text: compactText }],
  } as UIMessage;
}

function prepareAgentMessages(input: UIMessage[]): {
  messages: UIMessage[];
  omitted: number;
  compacted: number;
} {
  let omitted = Math.max(0, input.length - MAX_AGENT_MESSAGES);
  let compacted = 0;
  const kept = input.slice(-MAX_AGENT_MESSAGES);
  let prepared = kept.map((message, index) => {
    const shouldCompact = index < kept.length - FULL_RECENT_MESSAGES;
    if (!shouldCompact) return message;
    compacted += 1;
    return compactOldMessage(message);
  });

  // Size each message once; drop from the front until the transcript fits.
  let totalBytes = JSON.stringify(prepared).length;
  while (totalBytes > MAX_MODEL_MESSAGE_BYTES && prepared.length > FULL_RECENT_MESSAGES) {
    totalBytes -= JSON.stringify(prepared[0]).length + 1;
    prepared = prepared.slice(1);
    omitted += 1;
  }

  return { messages: prepared, omitted, compacted };
}

// A 5xx answer never carries the message of the error (CASA finding S7).
const AGENT_FAILED_MESSAGE = 'The assistant could not answer. Try again.';

function agentErrorStreamResponse(message: string) {
  return createUIMessageStreamResponse({
    stream: createUIMessageStream({
      execute: ({ writer }) => {
        writer.write({ type: 'start' });
        writer.write({ type: 'error', errorText: message });
        writer.write({ type: 'finish', finishReason: 'error' });
      },
    }),
  });
}

export async function POST(req: NextRequest) {
  let body: AgentRequestBody;
  try {
    body = (await req.json()) as AgentRequestBody;
  } catch (err: any) {
    console.warn('[agent-route] invalid request json', {
      message: err?.message,
      contentType: req.headers.get('content-type'),
      contentLength: req.headers.get('content-length'),
    });
    return new Response(JSON.stringify({ ok: false, error: 'invalid json' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }
  if (!Array.isArray(body.messages)) {
    return new Response(JSON.stringify({ ok: false, error: 'messages required' }), {
      status: 400,
      headers: { 'content-type': 'application/json' },
    });
  }
  // A Work thread reply runs to its end on the server (docs/albatross-threads.md, T5).
  let threadReply: ThreadReplyContext | null = null;
  try {
    const user = await requireCurrentUser();
    await enforceUserRateLimit({
      userId: user.userId,
      key: 'agent',
      limit: 60,
      windowMs: 60_000,
    });
    // A secret the user wrote (an SSN, a card, a key) never reaches the model:
    // the composer warns first, and this is the backstop (docs/albatross-secure-store.md).
    const userMessages = redactUserMessages(body.messages);
    const reference =
      body.briefResponse === undefined ? undefined : briefResponseRefSchema.safeParse(body.briefResponse);
    if (reference && !reference.success)
      throw new InvalidContextAttachmentError('Invalid brief response reference.');
    const briefContext = reference?.success
      ? await readBriefResponseContext(user.userId, reference.data, req.signal)
      : null;
    const allAttachments: ContextAttachment[] = briefContext
      ? briefContext.workId
        ? [{ kind: 'work' as const, id: briefContext.workId }]
        : []
      : normalizeContextAttachments(body.contextAttachments);
    const contextAttachments = allAttachments.filter(
      (attachment): attachment is { kind: 'work'; id: string } => attachment.kind === 'work',
    );
    const documentAttachment =
      allAttachments.find(
        (attachment): attachment is DocumentContextAttachment => attachment.kind === 'document',
      ) ?? null;
    const inbox = !briefContext && body.areaDiscovery?.mode === 'inbox' ? body.areaDiscovery : null;
    // Validate mail before any form can persist personal details. Reuse the
    // exact verified selection for this turn, including approval continuations.
    const verifiedInbox = inbox ? await inboxContext(user.userId, inbox) : null;
    // A form answer with "Save to my details" saves before the model reads it.
    const answered = await applyFormAnswers(user, userMessages).catch(() => userMessages);
    const prepared = prepareAgentMessages(
      body.continuation === true ? answered.map(compactMessage) : answered,
    );
    const compactionNote =
      prepared.omitted || prepared.compacted
        ? `Conversation continuity note: ${prepared.omitted} older UI message(s) were omitted and ${prepared.compacted} older message(s) were compacted to text-only form to keep this long conversation stable. Treat the remaining recent transcript as authoritative.`
        : '';
    const narrativeTopics = [
      ...(inbox ? [`area:${inbox.areaId}`] : []),
      ...contextAttachments.map((item) => `work:${item.id}`),
      ...(body.areaDiscovery?.mode === 'area' && body.areaDiscovery.areaId
        ? [`area:${body.areaDiscovery.areaId}`]
        : []),
    ];
    const latestUser = [...prepared.messages].reverse().find((message) => message.role === 'user');
    const runId = resolveAgentRunId(latestUser?.id, body.continuation === true);
    if (!runId)
      return Response.json({ error: 'Continuation requires the original user message ID.' }, { status: 400 });
    // Every pre-flight read is independent of the others, so they run together:
    // the model call waits for the slowest one, not for the sum.
    const chatId = agentChatId(body.sessionId);
    const readPriorRuns = () =>
      readPriorRunContext({
        userId: user.userId,
        runId,
        chatId,
        transcript: answered,
        skipCurrentRun: body.continuation === true,
      }).catch((error) => {
        console.warn('[agent-route] prior run read failed', describeModelError(error));
        return '';
      });
    const wantsAgenda =
      !briefContext &&
      !body.areaDiscovery &&
      !allAttachments.length &&
      !body.extraSystem?.includes('Currently focused thread id:') &&
      !pageContextToolGroups(body.extraSystem).includes('documents') &&
      latestUser &&
      asksForAgenda(messageText(latestUser));
    const [areaContext, attachedContexts, modelMessages, recovery, priorRuns, agenda] = await Promise.all([
      verifiedInbox
        ? verifiedInbox
        : !briefContext && body.areaDiscovery
          ? readAreaDiscoveryContext({
              userId: user.userId,
              areaId: body.areaDiscovery.mode === 'area' ? body.areaDiscovery.areaId : undefined,
            })
              .then((result) => result.systemContext)
              .catch((error) => {
                console.warn('[agent-route] area discovery context failed', describeModelError(error));
                return '';
              })
          : '',
      Promise.all(
        contextAttachments.map((attachment) =>
          readWorkChatContext({ userId: user.userId, workId: attachment.id }).then(
            (result) => result.systemContext,
          ),
        ),
      ),
      hydrateChatAttachments(user.userId, prepared.messages, req.signal)
        .then(convertToModelMessages)
        .then(sanitizeToolPairs)
        // The trim above keeps the recent messages whole, however large their tool results are.
        .then((messages) => boundToolResults(messages)),
      body.continuation === true ? readRecoveryContext(user.userId, runId) : '',
      // Each turn reads what the earlier runs of this chat wrote. A reload loses
      // the reply and a new message starts a new run, so the model cannot see them.
      readPriorRuns(),
      wantsAgenda ? readAgenda(user.userId, needsYouFlagFor(user.userId)).catch(() => '') : '',
    ]);
    const threadWorkId = threadReplyWorkId(
      body.sessionId,
      contextAttachments
        .filter((attachment) => attachment.kind === 'work')
        .map((attachment) => attachment.id),
    );
    if (threadWorkId)
      threadReply = {
        userId: user.userId,
        userEmail: user.email,
        userName: user.name,
        sessionId: String(body.sessionId),
        workId: threadWorkId,
        turn: runId,
        baseUpdatedAt: Number.isFinite(Number(body.threadBaseUpdatedAt))
          ? Number(body.threadBaseUpdatedAt)
          : 0,
      };
    // The browser leaving no longer stops a thread reply; the chat Stop button does (T11).
    const replyAbort = threadReply ? await beginThreadReply(threadReply) : null;
    // The reply that this one stops can write until it stops, so read again after it.
    const priorRunsNow = threadReply ? await readPriorRuns() : priorRuns;
    const stream = await runAgent({
      runId,
      chatId,
      messages: modelMessages,
      presentationSession: presentationSessionFromMessages(body.messages),
      extraSystem:
        [
          body.extraSystem,
          briefContext?.systemContext,
          typeof areaContext === 'string' ? areaContext : areaContext.systemContext,
          ...attachedContexts,
          documentAttachment ? documentAttachmentContext(documentAttachment) : '',
          compactionNote,
          recovery,
          priorRunsNow,
          agenda,
          clientToolFailureNote(body.clientToolFailures),
        ]
          .filter(Boolean)
          .join('\n\n') || undefined,
      userId: user.userId,
      userEmail: user.email,
      userName: user.name,
      userTimezone: typeof body.timezone === 'string' ? body.timezone : undefined,
      narrativeTopics,
      inboxFocus: typeof areaContext === 'string' ? undefined : areaContext.focus,
      clientPlatform: normalizeClientPlatform(body.clientPlatform),
      clientCapabilities: normalizeClientCapabilities(body.clientCapabilities),
      toolGroups: [
        ...(inbox ? (['mail_follow_up'] as const) : []),
        ...initialToolGroups({
          hasWorkContext: contextAttachments.some((attachment) => attachment.kind === 'work'),
          hasAreaContext: Boolean(body.areaDiscovery),
          narrativeEnabled: narrativeEnabled(user.userId),
        }),
      ],
      preloadGroups: [
        ...requestToolGroups(latestUser ? messageText(latestUser) : '', {
          needsYou: needsYouFlagFor(user.userId),
        }),
        ...pageContextToolGroups(body.extraSystem),
        ...(wantsAgenda ? (['mail_follow_up', 'work_progress'] as const) : []),
        ...(documentAttachment ? (['documents'] as const) : []),
      ],
      signal: replyAbort ? replyAbort.signal : req.signal,
    });
    after(async () => {
      if (!latestUser) return;
      await withDeadline(
        captureNarrativeTurn(user.userId, latestUser.id, messageText(latestUser), narrativeTopics),
        3000,
        'Narrative turn capture',
      ).catch(() => null);
    });
    // The loop that always closes: after every Work-scoped turn, the server
    // reconciles the turn back into the Work document — chat-created artifacts,
    // answered questions, and a replan — independent of what the model chose
    // to call. Runs after the response so the chat never waits on it.
    // Only an unambiguous turn reconciles: with several Works attached, the
    // turn's artifacts and answers cannot be attributed to one of them, and
    // fanning out would cross-pollinate evidence between Works.
    const workAttachments = contextAttachments.filter((attachment) => attachment.kind === 'work');
    if (workAttachments.length === 1) {
      const workId = workAttachments[0].id;
      after(async () => {
        const steps = await stream.steps;
        await reconcileWorkTurn({
          userId: user.userId,
          userEmail: user.email,
          userName: user.name,
          workId,
          timezone: typeof body.timezone === 'string' ? body.timezone : undefined,
          steps: Array.isArray(steps) ? steps : [],
          uiMessages: prepared.messages,
        });
      });
    }
    const reply = threadReply;
    return stream.toUIMessageStreamResponse(
      reply
        ? {
            originalMessages: answered as UIMessage[],
            keepAlive: true,
            onFinish: (event) => finishThreadReply(reply, event),
          }
        : undefined,
    );
  } catch (err: any) {
    // A reply that never started streaming must not stay "Answering".
    if (threadReply)
      await stopThreadReply({
        userId: threadReply.userId,
        sessionId: threadReply.sessionId,
        workId: threadReply.workId,
      }).catch(() => undefined);
    if (err instanceof RateLimitError) return rateLimitResponse(err);
    const status =
      err instanceof BriefResponseContextError
        ? err.status
        : err instanceof AuthRequiredError
          ? 401
          : err instanceof InvalidContextAttachmentError || err instanceof InboxContextError
            ? 400
            : err instanceof WorkContextNotFoundError
              ? 404
              : 500;
    if (status === 500) {
      return agentErrorStreamResponse(serverErrorMessage('[agent-route]', err, AGENT_FAILED_MESSAGE));
    }
    return new Response(JSON.stringify({ ok: false, error: err?.message || 'agent failed' }), {
      status,
      headers: { 'content-type': 'application/json' },
    });
  }
}

import { presentationSessionFromMessages } from '@/lib/documents/presentation-choices';
