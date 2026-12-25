import { afterAll, afterEach, beforeAll, describe, expect, mock, test } from 'bun:test';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import type { ReactElement } from 'react';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import {
  type CapabilityStart,
  capabilityConnections,
  capabilitySections,
  firstRows,
  type RankedCapability,
  rankCapabilities,
} from '../lib/capabilities';
import { useClientStore } from '../lib/client-state';

const pushed: string[] = [];
mock.module('next/navigation', () => ({
  useRouter: () => ({ push: (href: string) => pushed.push(href), replace: () => {}, refresh: () => {} }),
  usePathname: () => '/',
  useSearchParams: () => new URLSearchParams(),
  useParams: () => ({}),
}));

const { CapabilityList, CapabilityListView } = await import('../components/capabilities/CapabilityList');
const { postObligationAction } = await import('../components/needs-you/data');
const { WhatAlbatrossCanDo } = await import('../components/capabilities/WhatAlbatrossCanDo');
const { fetchCapabilities, generalCapabilities, startCapability } = await import(
  '../components/capabilities/use-capabilities'
);

const globals = globalThis as unknown as Record<string, unknown>;
const NAMES = ['window', 'document', 'navigator', 'CustomEvent', 'IS_REACT_ACT_ENVIRONMENT'];
const saved: Record<string, unknown> = {};
const realFetch = globalThis.fetch;
beforeAll(() => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', { url: 'http://localhost/settings' });
  for (const name of NAMES) saved[name] = globals[name];
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.navigator = dom.window.navigator;
  globals.CustomEvent = dom.window.CustomEvent;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  for (const name of NAMES) {
    if (saved[name] === undefined) delete globals[name];
    else globals[name] = saved[name];
  }
});
afterEach(() => {
  globalThis.fetch = realFetch;
  pushed.length = 0;
  useClientStore.setState({ assistantPrompt: null, aiBarOpen: false, chatScopeKind: 'global' });
});

const NOW = Date.UTC(2026, 11, 24, 14);
const ranked = (connected: Parameters<typeof rankCapabilities>[0]['connected']) =>
  rankCapabilities({
    now: NOW,
    timezone: 'UTC',
    connected,
    flags: ['needsYou', 'web', 'stepRuns'],
    items: [
      {
        id: 'a',
        kind: 'reply',
        state: 'open',
        source: 'mail',
        title: 'Dates',
        asker: 'Maya Reed',
        due: 'today',
      },
    ],
    events: [],
  });
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('');
const buttons = (renderer: ReactTestRenderer) => renderer.root.findAllByType('button');
const button = (renderer: ReactTestRenderer, name: string) => {
  const found = buttons(renderer).find((node) => (node.props['aria-label'] ?? textOf(node)) === name);
  if (!found) throw new Error(`No button ${name}`);
  return found;
};
async function mount(element: ReactElement, client = new QueryClient()) {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<QueryClientProvider client={client}>{element}</QueryClientProvider>);
  });
  return renderer;
}

describe('sections', () => {
  test('follow what the user wants and hold only ready rows', () => {
    const sections = capabilitySections(ranked(['mailbox', 'calendar']));
    expect(sections.map((section) => section.label)).toEqual([
      'Decide',
      'Find',
      'Write',
      'Plan',
      'Hand over',
    ]);
    expect(sections.flatMap((section) => section.rows).every((row) => row.state === 'ready')).toBe(true);
  });

  test('missing connections become one line for each place', () => {
    const [settings, files, ...rest] = capabilityConnections(ranked(['mailbox', 'calendar', 'granola']));
    expect(rest).toEqual([]);
    expect(settings).toMatchObject({ href: '/settings?tab=connections' });
    expect(settings.names.split(/, (?:and )?/).sort()).toEqual(['GitHub', 'Jira', 'Slack']);
    expect(files).toEqual({
      href: '/?view=files',
      names: 'Google Drive or OneDrive',
      detail: 'Then you can search there from Ask.',
    });
    expect(capabilityConnections(generalCapabilities())).toEqual([]);
  });

  test('without a mailbox, the mailbox is the first line', async () => {
    const rows = ranked([]);
    expect(capabilityConnections(rows)[0]).toMatchObject({
      href: '/settings?tab=mailboxes',
      names: 'a mailbox',
    });
    const renderer = await mount(<CapabilityListView rows={rows} onStart={() => {}} />);
    expect(textOf(renderer.root.findAllByType('h3')[0])).toBe('Connect');
    const calendar = capabilityConnections(
      ranked(['mailbox', 'drive', 'slack', 'atlassian', 'github', 'granola']),
    );
    expect(calendar).toEqual([
      {
        href: '/settings?tab=mailboxes',
        names: 'a calendar',
        detail: 'Then it can find times and prepare meetings.',
      },
    ]);
  });
});

describe('the list', () => {
  test('each row says what happens and its button starts it', async () => {
    const started: CapabilityStart[] = [];
    const renderer = await mount(
      <CapabilityListView rows={ranked(['mailbox'])} onStart={(start) => started.push(start)} />,
    );
    await act(async () => button(renderer, 'Draft: Draft my reply to Maya Reed').props.onClick());
    expect(started[0]).toMatchObject({ kind: 'ask' });
    await act(async () => button(renderer, 'Connect Google Drive or OneDrive').props.onClick());
    expect(started[1]).toEqual({ kind: 'open', href: '/?view=files' });
  });

  test('a long section starts short and opens in place', async () => {
    const renderer = await mount(
      <CapabilityListView
        rows={ranked(['mailbox', 'calendar', 'slack', 'github', 'granola'])}
        onStart={() => {}}
      />,
    );
    const before = buttons(renderer).length;
    await act(async () => button(renderer, 'Show 2 more under Find').props.onClick());
    // The "Show" button leaves and the two hidden rows arrive.
    expect(buttons(renderer)).toHaveLength(before + 1);
    expect(renderer.root.findAllByType('h3').map(textOf)).toContain('Hand over');
  });

  test('one row is never hidden behind a button', () => {
    expect([0, 3, 4, 5, 6].map(firstRows)).toEqual([0, 3, 4, 3, 3]);
  });

  test('live data replaces the general list, and a failure keeps it', async () => {
    const rows: RankedCapability[] = ranked(['mailbox']);
    globalThis.fetch = (async () =>
      Response.json({ ok: true, capabilities: rows })) as unknown as typeof fetch;
    let closed = 0;
    const renderer = await mount(<CapabilityList onStarted={() => (closed += 1)} />);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 5));
    });
    await act(async () => button(renderer, 'Draft: Draft my reply to Maya Reed').props.onClick());
    expect(closed).toBe(1);
    expect(useClientStore.getState().assistantPrompt).toContain('Maya Reed');
    expect(pushed).toEqual(['/?view=chat']);

    globalThis.fetch = (async () => Response.json({ ok: false }, { status: 500 })) as unknown as typeof fetch;
    const failed = await mount(
      <CapabilityList />,
      new QueryClient({ defaultOptions: { queries: { retryDelay: 1 } } }),
    );
    expect(textOf(failed.root)).toContain('Draft a reply that sounds like you');
  });

  test('an offer goes away when its item is finished, here or before the next open', async () => {
    const real = [ranked(['mailbox']), ranked([])];
    let finished = false;
    globalThis.fetch = mock(async (url: unknown) => {
      if (String(url).startsWith('/api/obligations/')) return Response.json({ obligation: {} });
      return Response.json({ capabilities: real[finished ? 1 : 0] });
    }) as unknown as typeof fetch;
    const client = new QueryClient();
    const reads = () => client.getQueryState(['capabilities'])?.dataUpdateCount;
    const settle = () => act(async () => void (await new Promise((resolve) => setTimeout(resolve, 0))));
    const first = await mount(<CapabilityList />, client);
    await settle();
    expect(reads()).toBe(1);
    expect(textOf(first.root)).toContain('Maya Reed');
    // The user finishes the item on Home, beside the list.
    finished = true;
    await act(async () => void (await postObligationAction('a', { action: 'done' })));
    await settle();
    expect(reads()).toBe(2);
    expect(textOf(first.root)).not.toContain('Draft my reply to Maya Reed');
    // The list reads again on each open, because another device can finish an item too.
    await act(async () => first.unmount());
    await mount(<CapabilityList />, client);
    await settle();
    expect(reads()).toBe(3);
  });

  test('the Ask mount is one text button that reads the list early', async () => {
    let reads = 0;
    globalThis.fetch = (async () => {
      reads += 1;
      return Response.json({ ok: true, capabilities: [] });
    }) as unknown as typeof fetch;
    const renderer = await mount(<WhatAlbatrossCanDo />);
    const trigger = button(renderer, 'What Albatross can do');
    await act(async () => trigger.props.onFocus());
    await act(async () => trigger.props.onPointerEnter());
    expect(reads).toBe(1);
  });
});

describe('starting', () => {
  test('a request leaves an Area chat and stays on the page that shows', () => {
    useClientStore.setState({ chatScopeKind: 'area', chatScopeAreaId: 'area-1' });
    const push: string[] = [];
    startCapability(
      { kind: 'ask', prompt: 'What needs me first today?' },
      { pathname: '/', push: (href) => push.push(href), openInShell: () => {} },
    );
    expect(useClientStore.getState()).toMatchObject({
      chatScopeKind: 'global',
      assistantPrompt: 'What needs me first today?',
      aiBarOpen: true,
    });
    expect(push).toEqual([]);
  });

  test('a place opens in the shell when the shell shows, else as a page', () => {
    const push: string[] = [];
    const shell: string[] = [];
    const deps = (pathname: string) => ({
      pathname,
      push: (href: string) => push.push(href),
      openInShell: (href: string) => shell.push(href),
    });
    startCapability({ kind: 'open', href: '/?view=agents' }, deps('/'));
    startCapability({ kind: 'open', href: '/settings?tab=connections' }, deps('/'));
    startCapability({ kind: 'open', href: '/?view=agents' }, deps('/settings'));
    expect(shell).toEqual(['/?view=agents']);
    expect(push).toEqual(['/settings?tab=connections', '/?view=agents']);
  });

  test('a bad answer is an error, not an empty list', async () => {
    const answer = (body: unknown, status = 200) =>
      (async () => Response.json(body, { status })) as unknown as typeof fetch;
    await expect(fetchCapabilities(answer({ ok: false }, 500))).rejects.toThrow('Could not load');
    await expect(fetchCapabilities(answer({ ok: true }))).rejects.toThrow('Could not load');
    expect(await fetchCapabilities(answer({ ok: true, capabilities: [] }))).toEqual([]);
  });
});
