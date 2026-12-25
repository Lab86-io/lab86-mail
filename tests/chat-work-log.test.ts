import { describe, expect, test } from 'bun:test';
import {
  groupMessageParts,
  reasoningLabel,
  settleWorkLogRows,
  shouldCollapseWorkLog,
  toolPartSignature,
  workLogHeader,
  workSentence,
} from '../lib/chat/work-log';

const tool = (id: string, state = 'output-available') => ({
  type: 'tool-search_threads',
  toolCallId: id,
  state,
  input: { query: 'invoice' },
  output: { ok: true },
});

describe('chat work log', () => {
  test('groups calls across step markers and attaches shapes by call ID', () => {
    const shape = { kind: 'count', title: 'Matches', value: 2, label: 'threads', actions: [] };
    const parts = [
      tool('a'),
      { type: 'step-start' },
      { type: 'text', text: '' },
      tool('b'),
      { type: 'text', text: 'Reply' },
      { type: 'data-tool-shape', id: 'a', data: shape },
    ];
    const segments = groupMessageParts(parts);
    expect(segments).toHaveLength(2);
    const first = segments[0];
    if (first.kind !== 'work-log') throw new Error('Expected work log');
    expect(first.rows.map((row) => row.toolCallId)).toEqual(['a', 'b']);
    expect(first.rows[0].shape).toEqual<unknown>(shape);
    expect(segments[1].kind).toBe('part');
    expect(parts[0]).not.toHaveProperty('shape');
  });

  test('keeps human input outside each log and supports dynamic calls', () => {
    const parts = [
      tool('a'),
      { type: 'tool-ask_user', toolCallId: 'ask', input: { questions: [] } },
      { type: 'dynamic-tool', toolName: 'read_thread', toolCallId: 'b', state: 'input-streaming' },
    ];
    expect(groupMessageParts(parts).map((segment) => segment.kind)).toEqual(['work-log', 'part', 'work-log']);
  });

  test('a step run stays a block of its own and keeps its shape', () => {
    const shape = {
      kind: 'step_run',
      title: 'Started',
      activity: { running: '', done: '', failed: '' },
      actions: [],
      runId: 'r1',
      workId: 'w1',
      action: 'started',
    };
    const parts = [
      tool('a'),
      {
        type: 'tool-albatross_handle_step',
        toolCallId: 'h',
        state: 'output-available',
        input: {},
        output: { ok: true },
      },
      { type: 'data-tool-shape', id: 'h', data: shape },
      tool('b'),
    ];
    const segments = groupMessageParts(parts);
    expect(segments.map((segment) => segment.kind)).toEqual(['work-log', 'part', 'work-log']);
    const standalone = segments[1];
    if (standalone.kind !== 'part') throw new Error('Expected a standalone part');
    expect(standalone.shape).toEqual<unknown>(shape);
  });

  test('collapses only completed groups without failures', () => {
    const segment = groupMessageParts([tool('a'), tool('b'), tool('c')])[0];
    if (segment.kind !== 'work-log') throw new Error('Expected work log');
    expect(shouldCollapseWorkLog(segment.rows, false)).toBe(false);
    expect(shouldCollapseWorkLog(segment.rows, true)).toBe(true);
    expect(workLogHeader(segment.rows).text).toBe('Searched your mail for “invoice”');
    segment.rows[0].state = 'running';
    expect(workLogHeader(segment.rows).text).toBe('Working');
    segment.rows[0].state = 'failed';
    expect(shouldCollapseWorkLog(segment.rows, true)).toBe(false);
    expect(workLogHeader(segment.rows).text).toBe('1 step failed');
  });

  test('a finished log says what was done, in one sentence', () => {
    expect(workSentence(['Read the thread'])).toBe('Read the thread');
    expect(workSentence(['Read the thread', 'Read the thread', 'Checked your calendar'])).toBe(
      'Read the thread and checked your calendar',
    );
    expect(workSentence(['Searched your mail — 2 results', 'Read the thread', 'Checked your calendar'])).toBe(
      'Searched your mail, read the thread, and checked your calendar',
    );
    expect(workSentence(['Searched your mail', 'Read the thread', 'B', 'C'])).toBe(
      'Searched your mail, read the thread, and 2 more steps',
    );
    expect(workSentence([])).toBe('');
  });

  test('text deltas do not retrigger tool effects', () => {
    const messages = [{ id: 'a', parts: [tool('a'), { type: 'text', text: 'one' }] }];
    const before = toolPartSignature(messages);
    messages[0].parts[1] = { type: 'text', text: 'one two three' };
    expect(toolPartSignature(messages)).toBe(before);
    messages[0].parts[0] = tool('a', 'output-error');
    expect(toolPartSignature(messages)).not.toBe(before);
    expect(reasoningLabel(true, 2500)).toBe('Thought');
    expect(reasoningLabel(false, 3100)).toBe('Thought for 3s');
    expect(reasoningLabel(false)).toBe('Thought');
  });

  test('interrupted turns stop their indicators and retain the unfinished step detail', () => {
    const segment = groupMessageParts([tool('a'), tool('b'), tool('c', 'input-available')])[0];
    if (segment.kind !== 'work-log') throw new Error('Expected work log');
    expect(settleWorkLogRows(segment.rows, false)).toBe(segment.rows);
    const settled = settleWorkLogRows(segment.rows, true);
    expect(settled[0]).toBe(segment.rows[0]);
    expect(settled[2].part).toMatchObject({ state: 'output-error', errorText: expect.any(String) });
    expect(workLogHeader(settled)).toMatchObject({ text: '1 step failed', running: false });
    expect(shouldCollapseWorkLog(settled, true)).toBe(false);
    expect(segment.rows[2].state).toBe('running');
  });
});
