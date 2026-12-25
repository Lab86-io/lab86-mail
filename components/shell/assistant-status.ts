import { create } from 'zustand';
import { APPROVAL_GATED_TOOLS, isToolApprovalPart, toolNeedsApproval } from '@/lib/ai/approval';
import { isHitlToolName, toolActivityLine, toolActivityState, toolPartName } from '@/lib/albatross/teach-ui';

// What Albatross does now, read from the conversation and never guessed. The
// companion shows the pose, the line beside it shows the words, and the
// launcher shows both when the chat is closed.

export type AssistantPhase = 'idle' | 'thinking' | 'tool' | 'writing' | 'asking' | 'error';

export interface AssistantStatus {
  phase: AssistantPhase;
  /** The words beside the companion. Empty when the page already shows what happens. */
  text: string;
}

interface StatusPart {
  type?: unknown;
  state?: string;
  input?: unknown;
  output?: unknown;
  errorText?: string;
  text?: string;
}
interface StatusMessage {
  role?: string;
  parts?: unknown[];
}

const isToolPart = (part: StatusPart) =>
  part.type === 'dynamic-tool' || (typeof part.type === 'string' && part.type.startsWith('tool-'));

/** The part that waits for an answer from the user, in the last reply. */
function asksUser(part: StatusPart): boolean {
  if (!isToolPart(part)) return false;
  if (part.state === 'approval-requested' && isToolApprovalPart(part)) return true;
  return isHitlToolName(toolPartName(part)) && part.state === 'input-available';
}

/** The tool call that runs now. It is the companion's line, so the work log leaves it out. */
export function runningToolCallId(parts: readonly unknown[] | undefined): string | null {
  const running = (parts ?? []).filter((value) => {
    const part = value as StatusPart;
    return (
      isToolPart(part) &&
      !isHitlToolName(toolPartName(part)) &&
      !isToolApprovalPart(part) &&
      toolActivityState(part.state || 'input-available', part.output) === 'running'
    );
  });
  const last = running[running.length - 1] as { toolCallId?: string } | undefined;
  return last?.toolCallId ?? null;
}

export function assistantStatus({
  messages,
  streaming,
  failed = false,
}: {
  messages: readonly StatusMessage[];
  streaming: boolean;
  failed?: boolean;
}): AssistantStatus {
  const last = messages[messages.length - 1];
  const parts = (last?.role === 'assistant' ? (last.parts ?? []) : []) as StatusPart[];
  if (!streaming) {
    if (failed) return { phase: 'error', text: '' };
    return parts.some(asksUser) ? { phase: 'asking', text: '' } : { phase: 'idle', text: '' };
  }
  const runningId = runningToolCallId(parts);
  if (runningId) {
    const part = parts.find((row) => (row as { toolCallId?: string }).toolCallId === runningId) as StatusPart;
    // This call asks first, and the request comes after its input. Nothing runs before the answer.
    const name = toolPartName(part);
    if (
      part.state === 'input-streaming' ? APPROVAL_GATED_TOOLS.has(name) : toolNeedsApproval(name, part.input)
    )
      return { phase: 'thinking', text: 'Preparing this for you to check…' };
    return {
      phase: 'tool',
      text: toolActivityLine(
        toolPartName(part),
        part.input,
        part.state || 'input-available',
        part.output,
        part.errorText,
      ).text,
    };
  }
  // Words that just ended are still the last thing on the page. A new step
  // starts with its own part, and then Albatross thinks again.
  const tail = parts.filter((part) => !String(part.type).startsWith('data-')).at(-1);
  if (tail?.type === 'text' && tail.text?.trim()) return { phase: 'writing', text: '' };
  return { phase: 'thinking', text: 'Thinking…' };
}

/** The words on the closed launcher. */
export function launcherLine(status: AssistantStatus, unread: boolean): string {
  switch (status.phase) {
    case 'thinking':
    case 'tool':
      return status.text;
    case 'writing':
      return 'Writing…';
    case 'asking':
      return 'Needs your answer';
    case 'error':
      return unread ? 'Stopped early' : '';
    default:
      return unread ? 'Answer ready' : '';
  }
}

interface AssistantActivityState {
  status: AssistantStatus;
  /** A reply ended while the chat was closed, and nobody opened it yet. */
  unread: boolean;
  publish: (status: AssistantStatus, open: boolean) => void;
  seen: () => void;
  /** The conversation left the page, so nothing works and nothing waits. */
  clear: () => void;
}

const IDLE: AssistantStatus = { phase: 'idle', text: '' };
const works = (phase: AssistantPhase) => phase === 'thinking' || phase === 'tool' || phase === 'writing';

/** The conversation publishes its status here. The launcher reads it. */
export const useAssistantActivity = create<AssistantActivityState>()((set) => ({
  status: IDLE,
  unread: false,
  publish: (status, open) =>
    set((state) => {
      const ended = works(state.status.phase) && !works(status.phase);
      const unread = open ? false : ended || (state.unread && !works(status.phase));
      if (state.status.phase === status.phase && state.status.text === status.text && state.unread === unread)
        return state;
      return { status, unread };
    }),
  seen: () => set((state) => (state.unread ? { unread: false } : state)),
  clear: () => set({ status: IDLE, unread: false }),
}));

export function assistantWorks(status: AssistantStatus) {
  return works(status.phase);
}
