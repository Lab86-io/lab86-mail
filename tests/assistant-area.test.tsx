import { afterEach, describe, expect, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { AssistantEmptyAbove, AssistantEmptyBelow } from '../components/shell/AssistantEmpty';
import { AssistantTail, stoppedReason } from '../components/shell/AssistantTail';
import { ASSISTANT_SPLIT_MIN_WIDTH_PX } from '../components/shell/assistant-geometry';
import {
  type AssistantStatus,
  assistantStatus,
  assistantWorks,
  launcherLine,
  runningToolCallId,
  useAssistantActivity,
} from '../components/shell/assistant-status';
import { besideLayout, conversationSubject, showPageBesideChat } from '../components/shell/page-beside';
import {
  contextSuggestions,
  GENERAL_SUGGESTIONS,
  suggestionsFromCapabilities,
  useCapabilitySuggestions,
  useOpenMailSubject,
} from '../components/shell/use-assistant-suggestions';
import { toolSentences } from '../lib/albatross/teach-ui';
import { useClientStore } from '../lib/client-state';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const user = { role: 'user', parts: [{ type: 'text', text: 'Find the dates' }] };
const reply = (...parts: unknown[]) => [user, { role: 'assistant', parts }];
const tool = (id: string, state: string, name = 'search_threads', extra = {}) => ({
  type: `tool-${name}`,
  toolCallId: id,
  state,
  input: { query: 'dates' },
  ...extra,
});

describe('what Albatross does now', () => {
  test('a sent message with no reply yet is thinking', () => {
    expect(assistantStatus({ messages: [user], streaming: true })).toEqual({
      phase: 'thinking',
      text: 'Thinking…',
    });
  });

  test('the tool that runs now gives the words, and the last of two wins', () => {
    const messages = reply(
      tool('a', 'output-available', 'search_threads', { output: { ok: true } }),
      tool('b', 'input-available', 'calendar_list_events'),
    );
    const status = assistantStatus({ messages, streaming: true });
    expect(status.phase).toBe('tool');
    expect(status.text).toBe('Checking your calendar…');
    expect(runningToolCallId(messages[1].parts)).toBe('b');
    expect(
      runningToolCallId([tool('a', 'output-available', 'search_threads', { output: { ok: true } })]),
    ).toBeNull();
    expect(runningToolCallId(undefined)).toBeNull();
  });

  test('words that arrive need no line, and between two steps it thinks again', () => {
    const writing = reply({ type: 'step-start' }, { type: 'text', text: 'Maya needs', state: 'streaming' });
    expect(assistantStatus({ messages: writing, streaming: true })).toEqual({ phase: 'writing', text: '' });
    const between = reply({ type: 'text', text: 'Maya needs two answers.', state: 'done' });
    expect(assistantStatus({ messages: between, streaming: true }).phase).toBe('thinking');
  });

  test('a finished turn waits, fails, or rests', () => {
    const approval = reply(tool('a', 'approval-requested', 'schedule_send', { approval: { id: 'x' } }));
    expect(assistantStatus({ messages: approval, streaming: false }).phase).toBe('asking');
    const question = reply(tool('q', 'input-available', 'ask_user'));
    expect(assistantStatus({ messages: question, streaming: false }).phase).toBe('asking');
    expect(assistantStatus({ messages: [user], streaming: false, failed: true }).phase).toBe('error');
    expect(assistantStatus({ messages: [user], streaming: false }).phase).toBe('idle');
    expect(assistantStatus({ messages: [], streaming: false }).phase).toBe('idle');
  });

  test('the closed launcher says the same, and keeps an answer until somebody opens it', () => {
    const at = (phase: AssistantStatus['phase'], text = '') => ({ phase, text });
    expect(launcherLine(at('tool', 'Searching your mail…'), false)).toBe('Searching your mail…');
    expect(launcherLine(at('writing'), false)).toBe('Writing…');
    expect(launcherLine(at('asking'), false)).toBe('Needs your answer');
    expect(launcherLine(at('error'), true)).toBe('Stopped early');
    expect(launcherLine(at('error'), false)).toBe('');
    expect(launcherLine(at('idle'), true)).toBe('Answer ready');
    expect(launcherLine(at('idle'), false)).toBe('');

    const { publish, seen } = useAssistantActivity.getState();
    const unread = () => useAssistantActivity.getState().unread;
    publish(at('thinking', 'Thinking…'), false);
    expect(assistantWorks(useAssistantActivity.getState().status)).toBe(true);
    expect(unread()).toBe(false);
    publish(at('idle'), false);
    expect(unread()).toBe(true);
    const same = useAssistantActivity.getState();
    publish(at('idle'), false);
    expect(useAssistantActivity.getState()).toBe(same);
    seen();
    expect(unread()).toBe(false);
    // A reply that ends in front of the user is not unread.
    publish(at('writing'), true);
    publish(at('idle'), true);
    expect(unread()).toBe(false);
  });
});

describe('the end of the conversation', () => {
  const tail = (status: AssistantStatus, extra: { error?: Error; action?: ReactNode } = {}) =>
    renderToStaticMarkup(<AssistantTail status={status} onContinue={() => {}} {...extra} />);

  test('the companion glides beside the line while Albatross works', () => {
    const html = tail({ phase: 'tool', text: 'Checking your calendar…' }, { action: <i>Hold this</i> });
    expect(html).toContain('data-pose="think"');
    expect(html).toContain('role="status"');
    expect(html).toContain('Checking your calendar…');
    expect(html).not.toContain('Hold this');
  });

  test('the companion glides while a run works in the thread', () => {
    const at = (runWorks: boolean) =>
      renderToStaticMarkup(
        <AssistantTail status={{ phase: 'idle', text: '' }} runWorks={runWorks} onContinue={() => {}} />,
      );
    expect(at(true)).toContain('data-pose="think"');
    expect(at(false)).toContain('data-pose="rest"');
  });

  test('a question from Albatross hides the action of the reply', () => {
    const html = tail({ phase: 'asking', text: '' }, { action: <i>Hold this</i> });
    expect(html).toContain('data-pose="listen"');
    expect(html).toContain('Albatross waits for your answer');
    expect(html).not.toContain('Hold this');
    expect(tail({ phase: 'idle', text: '' }, { action: <i>Hold this</i> })).toContain('Hold this');
  });

  test('a stopped reply gives the reason and one way to go on', () => {
    const html = tail({ phase: 'error', text: '' }, { error: new Error('Failed to fetch') });
    expect(html).toContain('role="alert"');
    expect(html).toContain('The connection stopped. Continue checks the saved work first.');
    expect(html).toContain('>Continue<');
    expect(stoppedReason('The daily limit is reached.')).toBe('The daily limit is reached.');
  });
});

describe('a chat with no message', () => {
  test('the companion follows the text, and each row starts one thing', async () => {
    const above = renderToStaticMarkup(
      <AssistantEmptyAbove pose="listen" progress={0.5} openItem="Guest list" />,
    );
    expect(above).toContain('data-pose="listen"');
    expect(above).toContain('You have “Guest list” open.');

    const started: string[] = [];
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <AssistantEmptyBelow
          show
          suggestions={GENERAL_SUGGESTIONS}
          onStart={(row) => started.push(row.id)}
        />,
      );
    });
    const rows = view.root.findAllByType('button');
    expect(rows).toHaveLength(3);
    await act(async () => rows[1].props.onClick());
    expect(started).toEqual(['draft-reply']);
    await act(async () =>
      view.update(<AssistantEmptyBelow show={false} suggestions={GENERAL_SUGGESTIONS} onStart={() => {}} />),
    );
    expect(view.root.findAllByType('button')).toHaveLength(0);
    await act(async () => view.unmount());
  });

  test('the rows are ready, named, and from different groups, with the items of the user first', () => {
    const row = (id: string, group: string, extra = {}) => ({
      id,
      group,
      label: `Label ${id}`,
      state: 'ready',
      personal: false,
      start: { kind: 'ask', prompt: `Prompt ${id}` },
      ...extra,
    });
    const rows = suggestionsFromCapabilities([
      row('a', 'mail'),
      row('b', 'mail', { personal: true }),
      row('c', 'calendar', { personal: true }),
      row('d', 'files', { start: { kind: 'open', href: '/files' } }),
      row('e', 'work', { state: 'connect' }),
      row('f', 'work', { start: { kind: 'open', href: 'https://example.test' } }),
      row('g', 'work', { label: ' ' }),
    ]);
    expect(rows.map((entry) => entry.id)).toEqual(['b', 'c', 'd']);
    expect(rows[2]).toEqual({ id: 'd', label: 'Label d', prompt: undefined, href: '/files' });
    expect(suggestionsFromCapabilities({ nope: true })).toEqual([]);
  });

  test('the page under the chat decides the rows', () => {
    const labels = (context: Parameters<typeof contextSuggestions>[0]) =>
      contextSuggestions(context)?.map((row) => row.label);
    expect(labels({ scope: 'global' })).toBeUndefined();
    expect(labels({ scope: 'global', mailSubject: 'Photography dates' })?.[0]).toBe(
      'Say what they need from me',
    );
    expect(labels({ scope: 'work', mailSubject: 'Photography dates' })?.[0]).toBe(
      'Name the next concrete step',
    );
    expect(labels({ scope: 'global', documentPhrases: ['Tighten the second paragraph'] })).toEqual([
      'Tighten the second paragraph',
    ]);
    expect(labels({ scope: 'area', selectedMail: 2 })?.[1]).toBe('Draft replies where I owe an answer');
    expect(labels({ scope: 'area', selectedMail: 0 })?.[0]).toBe('Show the messages that need my reply');
  });
});

describe('the data for the empty chat', () => {
  const realFetch = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = realFetch;
  });

  async function read(response: Response) {
    globalThis.fetch = (async () => response) as unknown as typeof fetch;
    const client = new QueryClient();
    client.setQueryData(['thread', 'account', 't1'], { subject: ' Photography dates ' });
    const seen: { rows?: readonly { id: string }[]; subject?: string | null; none?: string | null } = {};
    function Probe() {
      seen.rows = useCapabilitySuggestions(true);
      seen.subject = useOpenMailSubject('t1');
      seen.none = useOpenMailSubject(null);
      return null;
    }
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <QueryClientProvider client={client}>
          <Probe />
        </QueryClientProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await act(async () => view.unmount());
    client.clear();
    return seen;
  }

  test('it shows the rows of the endpoint, and the general rows without an answer', async () => {
    const capability = {
      id: 'reply',
      group: 'mail',
      label: 'Answer Maya',
      state: 'ready',
      personal: true,
      start: { kind: 'ask', prompt: 'Draft it' },
    };
    const found = await read(Response.json({ ok: true, capabilities: [capability] }));
    expect(found.rows?.map((row) => row.id)).toEqual(['reply']);
    expect(found.subject).toBe('Photography dates');
    expect(found.none).toBeNull();
    const missing = await read(new Response('', { status: 404 }));
    expect(missing.rows).toBe(GENERAL_SUGGESTIONS);
  });
});

describe('an item beside the conversation', () => {
  const start = useClientStore.getState();
  afterEach(() => {
    useClientStore.setState({
      aiBarOpen: start.aiBarOpen,
      assistantPresentation: start.assistantPresentation,
    });
  });

  test('a wide window splits, and a narrow one shows the page', () => {
    expect(besideLayout({ mobile: false })).toBe('split');
    expect(besideLayout({ mobile: false, width: ASSISTANT_SPLIT_MIN_WIDTH_PX })).toBe('split');
    expect(besideLayout({ mobile: false, width: ASSISTANT_SPLIT_MIN_WIDTH_PX - 1 })).toBe('page');
    expect(besideLayout({ mobile: true, width: 2000 })).toBe('page');
  });

  test('the chat moves aside for the item, and a closed chat stays closed', () => {
    const at = () => {
      const { aiBarOpen, assistantPresentation } = useClientStore.getState();
      return [aiBarOpen, assistantPresentation];
    };
    useClientStore.setState({ aiBarOpen: false, assistantPresentation: 'corner' });
    showPageBesideChat({ mobile: false });
    expect(at()).toEqual([false, 'corner']);
    useClientStore.setState({ aiBarOpen: true, assistantPresentation: 'full' });
    showPageBesideChat();
    expect(at()).toEqual([true, 'split']);
    showPageBesideChat({ mobile: true });
    expect(at()).toEqual([false, 'split']);
  });

  test('only a reply about one item has a subject', () => {
    const open = (threadId: string) => ({ kind: 'open_thread', threadId, account: 'fixture' });
    const thread = (id: string) => ({
      type: 'data-tool-shape',
      data: { kind: 'thread', item: { id, actions: [open(id)] } },
    });
    const event = {
      type: 'data-tool-shape',
      data: { kind: 'event', item: { id: 'e1' }, actions: [{ kind: 'open_event', eventId: 'e1' }] },
    };
    const about = (...parts: unknown[]) => conversationSubject({ role: 'assistant', parts });
    expect(about(thread('t1'), thread('t1'))).toEqual(open('t1') as never);
    expect(about(event)).toEqual({ kind: 'open_event', eventId: 'e1' } as never);
    expect(about(thread('t1'), thread('t2'))).toBeNull();
    expect(
      about({ type: 'data-tool-shape', data: { kind: 'thread_list', items: [] } }, { type: 'text' }),
    ).toBeNull();
    expect(conversationSubject({ role: 'user', parts: [thread('t1')] })).toBeNull();
    expect(conversationSubject(undefined)).toBeNull();
  });
});

describe('a tool without its own sentence', () => {
  test('its name still reads as a sentence', () => {
    expect(toolSentences('calendar_search_events', {}, { events: [1, 2] })).toEqual({
      running: 'Searching calendar events',
      done: 'Searched calendar events — 2 results',
      failed: 'Searching calendar events failed',
    });
    expect(toolSentences('calendar_list_events', {}, { events: [] }).done).toBe(
      'Found nothing on your calendar',
    );
    expect(toolSentences('tasks_rename_board', {}).done).toBe('Renamed tasks board');
    expect(toolSentences('search', {}).running).toBe('Running search');
  });
});
