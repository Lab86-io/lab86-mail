// The live work log: pure helpers that
// group an assistant message's parts into work log blocks, read the block
// state for its header, and label the reasoning line. The React block lives in
// components/ai-elements/work-log.tsx.

import { isToolApprovalPart } from '../ai/approval';
import type { ToolShape } from '../ai/tool-shapes';
import {
  isHitlToolName,
  type ToolActivityState,
  toolActivityLine,
  toolActivityState,
  toolPartName,
} from '../albatross/teach-ui';

export interface WorkLogRow {
  toolCallId: string;
  toolName: string;
  /** The AI SDK tool part (`tool-<name>` or `dynamic-tool`). */
  part: any;
  /** The `data-tool-shape` payload for this call, when the server sent one. */
  shape: ToolShape | null;
  state: ToolActivityState;
}

export type MessageSegment =
  | { kind: 'part'; index: number; part: any; shape?: ToolShape | null }
  | { kind: 'work-log'; key: string; rows: WorkLogRow[] };

/**
 * Tools whose result is a block of its own in the thread: the run block of
 * `albatross_handle_step` renders in place, never inside a collapsed
 * work log (docs/albatross-thread.md, "The timeline").
 */
export const STANDALONE_TOOL_NAMES: ReadonlySet<string> = new Set(['albatross_handle_step']);

export function isStandaloneToolName(name: string): boolean {
  return STANDALONE_TOOL_NAMES.has(name);
}

function isToolPart(part: any): boolean {
  const type = part?.type;
  return type === 'dynamic-tool' || (typeof type === 'string' && type.startsWith('tool-'));
}

function isBlankText(part: any): boolean {
  return part?.type === 'text' && !String(part.text || '').trim();
}

/**
 * Group parts into segments. Consecutive non-HITL tool parts form one work
 * log; a `data-tool-shape` part attaches to the row whose toolCallId matches
 * its id. Blank text parts and step markers do not break a run. HITL tools
 * (ask_*) stay standalone parts and render in place, as before. A call that
 * waits at the approval gate (for example calendar_rsvp_event) is also
 * standalone: the chat must show its approval card, because a log row cannot
 * take the answer. When the call has its result, it joins a log again.
 */
export function groupMessageParts(parts: any[]): MessageSegment[] {
  const segments: MessageSegment[] = [];
  let run: WorkLogRow[] | null = null;
  const rowsById = new Map<string, WorkLogRow>();
  const standaloneById = new Map<string, Extract<MessageSegment, { kind: 'part' }>>();

  const closeRun = () => {
    if (run?.length) segments.push({ kind: 'work-log', key: run[0].toolCallId, rows: run });
    run = null;
  };

  (parts || []).forEach((part, index) => {
    if (!part || typeof part.type !== 'string') return;
    if (part.type === 'data-tool-shape') {
      const id = String(part.id ?? '');
      const shape = part.data && typeof part.data === 'object' ? (part.data as ToolShape) : null;
      const row = rowsById.get(id);
      if (row && shape) row.shape = shape;
      const standalone = standaloneById.get(id);
      if (standalone && shape) standalone.shape = shape;
      return;
    }
    if (part.type === 'step-start' || isBlankText(part)) return;
    if (isToolPart(part)) {
      const toolName = toolPartName(part);
      if (isHitlToolName(toolName) || isStandaloneToolName(toolName) || isToolApprovalPart(part)) {
        closeRun();
        const segment: Extract<MessageSegment, { kind: 'part' }> = { kind: 'part', index, part };
        if (isStandaloneToolName(toolName)) standaloneById.set(String(part.toolCallId || ''), segment);
        segments.push(segment);
        return;
      }
      const row: WorkLogRow = {
        toolCallId: String(part.toolCallId || `${toolName}-${index}`),
        toolName,
        part,
        shape: null,
        state: toolActivityState(part.state || 'input-available', part.output),
      };
      rowsById.set(row.toolCallId, row);
      if (!run) run = [];
      run.push(row);
      return;
    }
    closeRun();
    segments.push({ kind: 'part', index, part });
  });
  closeRun();
  return segments;
}

export interface WorkLogHeader {
  text: string;
  /** A tool still runs: the header shows the leading indicator. */
  running: boolean;
  failed: number;
}

/** A stopped or disconnected turn cannot leave its unfinished tools spinning. */
export function settleWorkLogRows(rows: WorkLogRow[], finished: boolean): WorkLogRow[] {
  if (!finished) return rows;
  return rows.map((row) =>
    row.state === 'running'
      ? {
          ...row,
          state: 'failed',
          part: {
            ...row.part,
            state: 'output-error',
            errorText: row.part.errorText || 'This step ended before a result was received.',
          },
        }
      : row,
  );
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

export function formatDuration(ms: number): string {
  const seconds = Math.max(1, Math.round(ms / 1000));
  if (seconds < 60) return `${seconds}s`;
  const minutes = Math.floor(seconds / 60);
  const rest = seconds % 60;
  return rest ? `${minutes}m ${rest}s` : `${minutes}m`;
}

/** The header text for a block, per the state table in the contract. */
export function workLogHeader(rows: WorkLogRow[]): WorkLogHeader {
  const failed = rows.filter((row) => row.state === 'failed').length;
  const running = rows.some((row) => row.state === 'running');
  if (failed) return { text: plural(failed, 'step failed', 'steps failed'), running: false, failed };
  if (running) return { text: 'Working', running: true, failed: 0 };
  return { text: workSentence(rows.map(rowSentence)), running: false, failed: 0 };
}

/** What one row says about itself. */
export function rowSentence(row: WorkLogRow): string {
  const { part } = row;
  return (
    row.shape?.activity?.[row.state] ??
    toolActivityLine(row.toolName, part.input, part.state || 'input-available', part.output, part.errorText)
      .text
  );
}

/**
 * One sentence for what Albatross did, in the order of the work: "Searched your
 * mail, read the thread, and 2 more steps". The native app composes the same
 * sentence (AssistantWorkLine.swift). A repeated sentence counts one time, and
 * the detail after a dash stays in the row.
 */
export function workSentence(sentences: readonly string[]): string {
  const [first = '', ...rest] = [...new Set(sentences.map((sentence) => sentence.split(' — ')[0]))];
  const next = rest.map((sentence) => sentence.charAt(0).toLowerCase() + sentence.slice(1));
  if (!next.length) return first;
  if (next.length === 1) return `${first} and ${next[0]}`;
  if (next.length === 2) return `${first}, ${next[0]}, and ${next[1]}`;
  return `${first}, ${next[0]}, and ${next.length - 1} more steps`;
}

/** Fewer rows than this need no line of their own to fold them. */
export const WORK_LOG_FOLD_MIN = 3;

/** Collapse to the header: turn finished, three or more rows, none failed. */
export function shouldCollapseWorkLog(rows: WorkLogRow[], finished: boolean): boolean {
  if (!finished || rows.length < WORK_LOG_FOLD_MIN) return false;
  return rows.every((row) => row.state === 'done');
}

/** `Thought` while streaming, `Thought for 3s` once done and timed. */
export function reasoningLabel(live: boolean, durationMs?: number): string {
  if (live) return 'Thought';
  if (durationMs != null && durationMs > 0) return `Thought for ${formatDuration(durationMs)}`;
  return 'Thought';
}

/**
 * A cheap signature of the transcript's tool activity. Text deltas change the
 * messages identity on every chunk; effects that only care about tool calls
 * key on this string instead so typing and streaming text do no extra work.
 */
export function toolPartSignature(messages: Array<{ id?: string; parts?: any[] }>): string {
  const last = messages[messages.length - 1];
  const parts = Array.isArray(last?.parts) ? last.parts : [];
  const states: string[] = [];
  for (const part of parts) {
    if (!isToolPart(part)) continue;
    states.push(`${part.toolCallId || ''}=${part.state || ''}`);
  }
  return `${messages.length}|${last?.id || ''}|${parts.length}|${states.join(',')}`;
}
