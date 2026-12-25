import { afterEach, describe, expect, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { ConvexProvider, type ConvexReactClient } from 'convex/react';
import type { ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestRenderer } from 'react-test-renderer';
import { generalCapabilities } from '../components/capabilities/use-capabilities';
import { filesOfTurn, hasVisibleContent, MessageView, OpenRequestContext } from '../components/shell/AIBar';
import { AssistantEmptyAbove, AssistantEmptyBelow } from '../components/shell/AssistantEmpty';
import { AssistantTail, stoppedReason } from '../components/shell/AssistantTail';
import { frameMoves } from '../components/shell/assistant-frame';
import { ASSISTANT_SPLIT_MIN_WIDTH_PX } from '../components/shell/assistant-geometry';
import {
  type AssistantStatus,
  assistantStatus,
  assistantWorks,
  launcherLine,
  runningToolCallId,
  useAssistantActivity,
} from '../components/shell/assistant-status';
import { HoldThisControl } from '../components/shell/HoldThisControl';
import {
  besideLayout,
  conversationSubject,
  showPageBesideChat,
  showReaderBesideChat,
} from '../components/shell/page-beside';
import {
  contextSuggestions,
  SUGGESTION_LIMIT,
  suggestionOf,
  useCapabilitySuggestions,
  useOpenMailSubject,
} from '../components/shell/use-assistant-suggestions';
import { toolSentences } from '../lib/albatross/teach-ui';
import { suggestCapabilities } from '../lib/capabilities';
import { useClientStore } from '../lib/client-state';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

const GENERAL = suggestCapabilities(generalCapabilities(), SUGGESTION_LIMIT).map(suggestionOf);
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

  test('a call that asks first never says that it runs', () => {
    const at = (state: string, name = 'schedule_send', input: unknown = {}) =>
      assistantStatus({ messages: reply(tool('a', state, name, { input })), streaming: true });
    const preparing = { phase: 'thinking', text: 'Preparing this for you to check…' } as const;
    expect(at('input-streaming')).toEqual(preparing);
    expect(at('input-available')).toEqual(preparing);
    // An event with nobody to invite needs no answer, so it runs.
    expect(at('input-available', 'calendar_create_event', { title: 'Gym' }).phase).toBe('tool');
    expect(
      at('input-available', 'calendar_create_event', { attendees: [{ email: 'a@example.test' }] }),
    ).toEqual(preparing);
  });

  test('words that arrive or just ended need no line, and a new step thinks again', () => {
    const writing = reply({ type: 'step-start' }, { type: 'text', text: 'Maya needs', state: 'streaming' });
    expect(assistantStatus({ messages: writing, streaming: true })).toEqual({ phase: 'writing', text: '' });
    const words = { type: 'text', text: 'Maya needs two answers.', state: 'done' };
    expect(assistantStatus({ messages: reply(words), streaming: true }).phase).toBe('writing');
    const between = reply(words, { type: 'step-start' });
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
    // A conversation that leaves the page leaves no work behind on the launcher.
    publish(at('writing'), false);
    useAssistantActivity.getState().clear();
    expect(launcherLine(useAssistantActivity.getState().status, unread())).toBe('');
  });

  test('the steps fold when the words after them start, and not at the end', () => {
    const done = (id: string) =>
      tool(id, 'output-available', 'search_threads', { output: { ok: true, items: [] } });
    const steps = [done('a'), done('b'), done('c')];
    const log = (...parts: unknown[]) =>
      renderToStaticMarkup(<MessageView streaming message={{ id: 'r', role: 'assistant', parts }} />).match(
        /data-work-state="(\w+)"/,
      )?.[1];
    const words = { type: 'text', text: 'Maya needs', state: 'streaming' };
    expect(log(...steps)).toBe('done');
    expect(log(...steps, words)).toBe('finished');
    // A step that still runs keeps the log open, and it is not a failure.
    expect(log(...steps, tool('d', 'input-available'), words)).toBe('working');
  });

  test('a request in an earlier message says that it closed, and has no buttons', () => {
    const show = (part: unknown, open: readonly string[] | null) =>
      renderToStaticMarkup(
        <OpenRequestContext.Provider value={open && new Set(open)}>
          <MessageView message={{ id: 'r', role: 'assistant', parts: [part] }} />
        </OpenRequestContext.Provider>,
      );
    const send = tool('a', 'approval-requested', 'schedule_send', {
      input: { to: 'maya@example.test', body: 'Thursday works.' },
      approval: { id: 'x' },
    });
    for (const open of [['a'], null]) {
      const html = show(send, open);
      expect(html).toContain('data-tool-approval="schedule_send"');
      expect(html).not.toContain('This did not go ahead.');
    }
    const passed = show(send, ['later']);
    expect(passed).toContain('Schedule this email to maya@example.test');
    expect(passed).toContain('This did not go ahead.');
    expect(passed).not.toContain('<button');
    const question = tool('q', 'input-available', 'ask_user', {
      input: { questions: [{ question: 'Which day?' }] },
    });
    expect(show(question, ['q'])).not.toContain('This question closed.');
    expect(show(question, [])).toContain('Which day?');
    expect(show(question, [])).toContain('This question closed.');
    // An answer that is already given keeps its own card.
    const answered = { ...send, state: 'approval-responded', approval: { id: 'x', approved: true } };
    expect(show(answered, [])).not.toContain('This did not go ahead.');
  });

  test('a reply that only thinks or runs one step has nothing to show yet', () => {
    const only = (...parts: unknown[]) => ({ role: 'assistant', parts });
    const running = tool('a', 'input-available', 'search_threads');
    expect(hasVisibleContent(only(running), true)).toBe(false);
    expect(hasVisibleContent(only(running))).toBe(true);
    expect(hasVisibleContent(only({ type: 'reasoning', text: 'First', state: 'streaming' }), true)).toBe(
      false,
    );
    expect(hasVisibleContent(only({ type: 'reasoning', text: 'First', state: 'done' }), true)).toBe(true);
    const done = tool('b', 'output-available', 'search_threads', { output: { ok: true } });
    expect(hasVisibleContent(only(done, running), true)).toBe(true);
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
    const silent = renderToStaticMarkup(
      <AssistantTail
        status={{ phase: 'error', text: '' }}
        error={new Error('No answer came back.')}
        continueLabel="Try again"
        onContinue={() => {}}
      />,
    );
    expect(silent).toContain('No answer came back.');
    expect(silent).toContain('>Try again<');
  });
});

describe('a kept reply', () => {
  test('a save that ends after the control moved still reads Kept', async () => {
    const control = (kept: boolean) => (
      <HoldThisControl
        messageId="m1"
        conversationId="c1"
        userText="Find the dates"
        replyText="Thursday"
        initiallyKept={kept}
      />
    );
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(control(false));
    });
    expect(view.root.findByType('button').props['data-state']).toBe('idle');
    await act(async () => view.update(control(true)));
    expect(view.root.findByType('button').props['data-state']).toBe('kept');
    await act(async () => view.unmount());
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
        <QueryClientProvider client={new QueryClient()}>
          <AssistantEmptyBelow show suggestions={GENERAL} onStart={(row) => started.push(row.id)} />
        </QueryClientProvider>,
      );
    });
    const rows = view.root.findAllByType('button');
    // Three things to start now, and the way to the full list.
    expect(rows.map((row) => row.props['data-suggestion'])).toEqual([
      ...GENERAL.map((row) => row.id),
      undefined,
    ]);
    await act(async () => rows[1].props.onClick());
    expect(started).toEqual([GENERAL[1].id]);
    // A draft is a request of its own: the rows cannot take the focus or a click.
    await act(async () =>
      view.update(
        <QueryClientProvider client={new QueryClient()}>
          <AssistantEmptyBelow show quiet suggestions={GENERAL} onStart={() => {}} />
        </QueryClientProvider>,
      ),
    );
    expect(view.root.findByType('ul').props.inert).toBe(true);
    await act(async () =>
      view.update(
        <QueryClientProvider client={new QueryClient()}>
          <AssistantEmptyBelow show={false} suggestions={GENERAL} onStart={() => {}} />
        </QueryClientProvider>,
      ),
    );
    expect(view.root.findAllByType('button')).toHaveLength(0);
    await act(async () => view.unmount());
  });

  test('a row starts a request or opens a place', () => {
    const [ask] = generalCapabilities().filter((row) => row.start.kind === 'ask');
    const [open] = generalCapabilities().filter((row) => row.start.kind === 'open');
    expect(suggestionOf(ask)).toEqual({ id: ask.id, label: ask.label, prompt: expect.any(String) });
    expect(suggestionOf(open)).toEqual({
      id: open.id,
      label: open.label,
      href: expect.stringMatching(/^\//),
    });
    expect(GENERAL).toHaveLength(SUGGESTION_LIMIT);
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

  async function read(response: Response, live?: unknown) {
    const convex = {
      watchQuery: () => ({
        localQueryResult: () => live,
        onUpdate: () => () => {},
        journal: () => undefined,
      }),
    } as unknown as ConvexReactClient;
    globalThis.fetch = (async () => response) as unknown as typeof fetch;
    const client = new QueryClient();
    client.setQueryData(['thread', 'account', 't1'], { subject: ' Photography dates ' });
    const seen: { rows?: readonly { id: string }[]; subject?: string | null; none?: string | null } = {};
    function Probe() {
      seen.rows = useCapabilitySuggestions(true);
      seen.subject = useOpenMailSubject('t1', 'account');
      seen.none = useOpenMailSubject(null, 'account');
      return null;
    }
    let view!: ReactTestRenderer;
    await act(async () => {
      view = create(
        <ConvexProvider client={convex}>
          <QueryClientProvider client={client}>
            <Probe />
          </QueryClientProvider>
        </ConvexProvider>,
      );
    });
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 10));
    });
    await act(async () => view.unmount());
    client.clear();
    return seen;
  }

  test('the open mail has the subject of its live copy, or of the fetched one', async () => {
    const empty = () => Response.json({ ok: true, capabilities: [] });
    expect((await read(empty(), { subject: 'New dates' })).subject).toBe('New dates');
    const waiting = await read(empty());
    expect(waiting.subject).toBe('Photography dates');
    expect(waiting.none).toBeNull();
  });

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
    expect(missing.rows).toEqual(GENERAL);
  });
});

describe('an item beside the conversation', () => {
  const start = useClientStore.getState();
  afterEach(() => {
    useClientStore.setState({
      aiBarOpen: start.aiBarOpen,
      assistantPresentation: start.assistantPresentation,
      primaryView: start.primaryView,
    });
  });

  test('a mail opens on a page that can show it', () => {
    const after = (primaryView: typeof start.primaryView) => {
      useClientStore.setState({ aiBarOpen: true, assistantPresentation: 'full', primaryView });
      showReaderBesideChat({ mobile: false });
      const state = useClientStore.getState();
      return [state.assistantPresentation, state.primaryView];
    };
    expect(after('calendar')).toEqual(['split', 'mail']);
    expect(after('files')).toEqual(['split', 'mail']);
    expect(after('today')).toEqual(['split', 'today']);
  });

  test('the header offers only the places that fit', () => {
    const labels = (now: 'corner' | 'split' | 'full', splitFits: boolean) => {
      const { shrink, grow } = frameMoves({ now, splitFits });
      return [shrink?.to ?? null, grow?.to ?? null];
    };
    expect(labels('corner', true)).toEqual([null, 'split']);
    expect(labels('corner', false)).toEqual([null, 'full']);
    expect(labels('split', true)).toEqual(['corner', 'full']);
    expect(labels('full', true)).toEqual(['split', null]);
    expect(labels('full', false)).toEqual(['corner', null]);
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
    const file = (id: string) => ({ fileId: id, actions: [{ kind: 'open_document', documentId: id }] });
    const files = (...items: unknown[]) => ({ type: 'data-tool-shape', data: { kind: 'files', items } });
    expect(about(files(file('f1')))).toEqual({ kind: 'open_document', documentId: 'f1' } as never);
    expect(about(files(file('f1'), file('f2')))).toBeNull();
    // The words about a failed step stay in view.
    expect(about(thread('t1'), tool('a', 'output-error'))).toBeNull();
    expect(
      about(thread('t1'), tool('a', 'output-available', undefined, { output: { ok: false } })),
    ).toBeNull();
    expect(about(thread('t1'), tool('a', 'output-available', undefined, { output: { ok: true } }))).toEqual(
      open('t1') as never,
    );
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
      'Checked your calendar — no events in that time',
    );
    expect(toolSentences('calendar_list_events', {}, { events: [], truncated: true }).done).toBe(
      'Checked part of your calendar',
    );
    expect(toolSentences('tasks_rename_board', {}).done).toBe('Renamed tasks board');
    expect(toolSentences('search', {}).running).toBe('Running search');
  });
});

test('a request from an item or an offer leaves the files of the composer where they are', () => {
  const files = [new File(['x'], 'lease.pdf')];
  expect(filesOfTurn(files, true)).toEqual({ sent: files, kept: [] });
  expect(filesOfTurn(files, false)).toEqual({ sent: [], kept: files });
});
