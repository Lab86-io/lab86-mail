import { afterAll, afterEach, beforeEach, describe, expect, mock, test } from 'bun:test';
import { getFunctionName } from 'convex/server';
import { JSDOM } from 'jsdom';
import type { ReactNode } from 'react';
import type { Root } from 'react-dom/client';

/**
 * The mail list, the reader, and the mail of an Area, with a real menu, a real
 * dialog, and a server that answers late or says no. All data is invented.
 * Runs in a child process: react-dom must see a window before it loads, and the
 * live queries are stand-ins that no other test may see.
 */
if (process.env.ALBATROSS_MAIL_SURFACE_DOM_TEST !== '1') {
  test('mail surface DOM suite runs isolated from server-first React import order', async () => {
    const child = Bun.spawn([process.execPath, 'test', import.meta.path], {
      cwd: process.cwd(),
      env: { ...process.env, ALBATROSS_MAIL_SURFACE_DOM_TEST: '1' },
      stdout: 'pipe',
      stderr: 'pipe',
    });
    const [output, error, exit] = await Promise.all([
      new Response(child.stdout).text(),
      new Response(child.stderr).text(),
      child.exited,
    ]);
    if (exit !== 0) throw new Error(`Isolated mail surface suite failed:\n${output}\n${error}`);
    expect(exit).toBe(0);
    expect(error).toMatch(/\d+ pass/);
  }, 90_000);
} else {
  const dom = new JSDOM('<!doctype html><html><body></body></html>', {
    url: 'http://localhost/',
    pretendToBeVisual: true,
  });
  const page = dom.window;
  class ObserverStub {
    observe() {}
    unobserve() {}
    disconnect() {}
    takeRecords() {
      return [];
    }
  }
  let touch = false;
  page.matchMedia = ((query: string) => ({
    matches: touch && query.includes('coarse'),
    media: query,
    addEventListener() {},
    removeEventListener() {},
    addListener() {},
    removeListener() {},
  })) as any;
  const copied = [
    'document',
    'HTMLElement',
    'HTMLInputElement',
    'HTMLTextAreaElement',
    'HTMLIFrameElement',
    'SVGElement',
    'Element',
    'Node',
    'NodeFilter',
    'KeyboardEvent',
    'MouseEvent',
    'Event',
    'CustomEvent',
    'FocusEvent',
    'MutationObserver',
    'DocumentFragment',
    'DOMParser',
    'localStorage',
    'navigator',
  ] as const;
  for (const name of copied)
    Object.defineProperty(globalThis, name, {
      configurable: true,
      writable: true,
      value: (page as any)[name],
    });
  Object.assign(globalThis, {
    window: page,
    ResizeObserver: ObserverStub,
    IntersectionObserver: ObserverStub,
    IS_REACT_ACT_ENVIRONMENT: true,
    requestAnimationFrame: page.requestAnimationFrame.bind(page),
    cancelAnimationFrame: page.cancelAnimationFrame.bind(page),
    getComputedStyle: page.getComputedStyle.bind(page),
  });
  Object.assign(page, { ResizeObserver: ObserverStub, IntersectionObserver: ObserverStub });
  page.HTMLElement.prototype.scrollIntoView = () => {};
  page.HTMLElement.prototype.scrollTo = (() => {}) as any;
  // jsdom's selector engine recurses without end on these two, and nothing in
  // jsdom is ever in the top layer.
  const nativeMatches = page.Element.prototype.matches;
  Object.defineProperty(page.Element.prototype, 'matches', {
    configurable: true,
    value(this: Element, selector: string) {
      if (selector === ':modal' || selector === ':popover-open') return false;
      return nativeMatches.call(this, selector);
    },
  });

  // --- The live queries ------------------------------------------------------
  type Live = { status: 'pending' | 'success' | 'error'; data?: any };
  const live = new Map<string, Live>();
  const PENDING: Live = { status: 'pending' };
  const liveOf = (query: any, args: any) =>
    args === 'skip' ? PENDING : (live.get(getFunctionName(query)) ?? PENDING);
  const actualConvex = await import('convex/react');
  mock.module('convex/react', () => ({
    ...actualConvex,
    useConvex: () => ({}),
    useConvexAuth: () => ({ isAuthenticated: true, isLoading: false }),
    useMutation: () => async () => ({}),
    useAction: () => async () => ({}),
    useQuery: (query: any, args: any) => liveOf(query, args).data,
    useQuery_experimental: ({ query, args }: any) => liveOf(query, args),
    usePaginatedQuery: (query: any, args: any) => ({
      results: liveOf(query, args).data ?? NO_ROWS,
      status: 'Exhausted',
      loadMore: () => undefined,
    }),
  }));
  const NO_ROWS: any[] = [];
  // The send check asks the sign-in service again. Nothing is sent here.
  const { allowSendWithoutCheck } = await import('../components/thread/use-allow-send');
  mock.module('../components/thread/use-allow-send', () => ({
    allowSendWithoutCheck,
    useAllowSend: () => allowSendWithoutCheck,
  }));

  // --- The server --------------------------------------------------------------
  type Answer = (args: any) => unknown;
  const tools = new Map<string, Answer>();
  const calls: Array<{ name: string; args: any }> = [];
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input);
    const path = url.split('?')[0];
    const name = path.replace('/api/tools/', '');
    const args = init?.body ? JSON.parse(String(init.body)) : {};
    calls.push({ name, args });
    try {
      const answer = (await tools.get(name)?.(args)) ?? { ok: true };
      return Response.json(path === name ? answer : { ok: true, result: answer });
    } catch (error) {
      return Response.json({ ok: false, error: (error as Error).message }, { status: 500 });
    }
  }) as any;

  const { act } = await import('react');
  const { createRoot } = await import('react-dom/client');
  const { QueryClient, QueryClientProvider } = await import('@tanstack/react-query');
  const { toast, Toaster } = await import('sonner');
  const { useClientStore } = await import('../lib/client-state');
  const { forgetLastSeen, openLastSeen, rememberSeen } = await import('../lib/shell/last-seen');
  const { Inbox } = await import('../components/inbox/Inbox');
  const { SmartLabelsSettings } = await import('../components/inbox/SmartLabelsSettings');
  const { AreaHome } = await import('../components/albatross/AreaHome');
  const { ThreadView } = await import('../components/thread/ThreadView');
  const { ProofOffer } = await import('../components/thread/ProofOffer');
  const { PendingSendProvider, usePendingSend } = await import('../components/compose/PendingSendProvider');
  const { Dialog, DialogContent, DialogDescription, DialogTitle } = await import('../components/ui/dialog');

  const roots: Root[] = [];
  let client: InstanceType<typeof QueryClient>;
  const started = useClientStore.getState();
  beforeEach(() => {
    touch = false;
    live.clear();
    tools.clear();
    calls.length = 0;
    tools.set('list_accounts', () => ({
      ok: true,
      accounts: [{ accountId: 'acct_1', email: 'alex@example.test', authed: true, alias: 'Alex' }],
    }));
    tools.set('resolve_photos', () => ({ ok: true, photos: {} }));
    client = new QueryClient({ defaultOptions: { queries: { retry: false }, mutations: { retry: false } } });
    useClientStore.setState({ ...started, account: 'acct_1', threadAccount: '' } as any, true);
    openLastSeen('user_1');
  });
  afterEach(async () => {
    for (const root of roots.splice(0)) await act(async () => root.unmount());
    toast.dismiss();
    client.clear();
    forgetLastSeen();
    document.body.innerHTML = '';
    document.body.removeAttribute('style');
  });
  afterAll(() => {
    mock.restore();
    page.close();
  });

  const wait = (ms = 30) => act(() => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  async function mount(element: ReactNode) {
    const host = document.createElement('div');
    document.body.appendChild(host);
    const root = createRoot(host);
    roots.push(root);
    await act(async () =>
      root.render(
        <QueryClientProvider client={client}>
          <PendingSendProvider>{element}</PendingSendProvider>
          <Toaster />
        </QueryClientProvider>,
      ),
    );
    await wait();
    return host;
  }
  const text = () => document.body.textContent ?? '';
  const named = (label: string, within: ParentNode = document) => {
    const found = [...within.querySelectorAll<HTMLElement>('button, [role="menuitem"]')].find(
      (node) =>
        node.textContent?.trim() === label ||
        node.getAttribute('aria-label') === label ||
        node.title === label,
    );
    if (!found) throw new Error(`Missing ${label} in: ${text().slice(0, 600)}`);
    return found;
  };
  const press = async (label: string, within?: ParentNode) => {
    await act(async () => named(label, within).click());
    await wait();
  };
  const openMenu = async (within: ParentNode) => {
    const trigger = named('More actions', within);
    await act(async () => {
      trigger.focus();
      trigger.dispatchEvent(new page.KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
    });
    await wait();
    expect(document.querySelector('[role="menu"]')).not.toBeNull();
  };
  const menuWords = () =>
    [...document.querySelectorAll('[role="menuitem"]')].map((node) => node.textContent?.trim());
  const pressEscape = async () => {
    await act(async () => {
      (document.activeElement ?? document.body).dispatchEvent(
        new page.KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true }),
      );
    });
    await wait();
  };
  const rowOf = (words: string) => {
    const row = [...document.querySelectorAll<HTMLElement>('[data-mail-thread-row]')].find((node) =>
      node.textContent?.includes(words),
    );
    if (!row) throw new Error(`Missing row ${words} in: ${text().slice(0, 600)}`);
    return row;
  };
  const rowWords = () =>
    [...document.querySelectorAll('[data-mail-thread-row]')].map((node) => node.textContent ?? '');

  const now = Date.now();
  const mailRow = (id: string, subject: string) => ({
    _id: id,
    account: 'acct_1',
    from: 'Dana Whitfield <dana@example.test>',
    fromAddress: 'dana@example.test',
    subject,
    snippet: 'See you there',
    date: now,
    lastDate: now,
    unread: false,
    labels: ['INBOX'],
  });

  describe('the mail list', () => {
    test('a search that failed says so while the live answer is still on its way', async () => {
      tools.set('search_threads', () => {
        throw new Error('The mailbox did not answer.');
      });
      tools.set('list_smart_category', () => {
        throw new Error('The mailbox did not answer.');
      });
      await mount(<Inbox />);
      expect(text()).toContain('The mailbox did not answer.');
      expect(document.querySelector('[data-waiting]')).toBeNull();
      // The live answer brings mail. The list shows it, and still offers another try.
      live.set('liveMail:listThreads', {
        status: 'success',
        data: { items: [mailRow('t1', 'The garden plan')] },
      });
      await press('Retry');
      expect(rowWords().join()).toContain('The garden plan');
      expect(text()).toContain('Some mail did not load.');
    });

    test('an archive that failed puts the row back in the list of the last visit', async () => {
      const state = useClientStore.getState();
      const list = `mail-list:acct_1:${state.smartCategory || 'inbox'}:`;
      rememberSeen(list, [mailRow('t1', 'The garden plan'), mailRow('t2', 'Lunch on Friday')]);
      tools.set('search_threads', () => new Promise(() => undefined));
      tools.set('list_smart_category', () => new Promise(() => undefined));
      let answer: (error: Error) => void = () => undefined;
      tools.set('bulk_move_threads', () => new Promise((_, reject) => (answer = reject)));
      await mount(<Inbox />);
      expect(rowWords()).toHaveLength(2);
      await press('Archive', rowOf('The garden plan'));
      expect(rowWords().join()).not.toContain('The garden plan');
      answer(new Error('No connection'));
      await wait();
      expect(rowWords()).toHaveLength(2);
      expect(rowWords().join()).toContain('The garden plan');
    });

    test('a finger starts a selection from the menu of the row', async () => {
      live.set('liveMail:listThreads', {
        status: 'success',
        data: { items: [mailRow('t1', 'The garden plan'), mailRow('t2', 'Lunch on Friday')] },
      });
      tools.set('search_threads', () => ({ ok: true, items: [] }));
      tools.set('list_smart_category', () => ({ ok: true, items: [] }));
      await mount(<Inbox />);
      await openMenu(rowOf('The garden plan'));
      // With a pointer the row has its own select button.
      expect(menuWords()).not.toContain('Select');
      await pressEscape();
      touch = true;
      await openMenu(rowOf('The garden plan'));
      await press('Select', document.querySelector('[role="menu"]') as Element);
      expect(text()).toContain('1 selected');
      // Then a tap on another row adds it, and does not open it.
      await act(async () => rowOf('Lunch on Friday').click());
      expect(text()).toContain('2 selected');
      expect(useClientStore.getState().selectedThreadId).toBeNull();
    });
  });

  describe('the mail of an Area', () => {
    const areaRow = (id: string, subject: string) => ({
      providerThreadId: id,
      latestMessageId: `${id}_m1`,
      accountId: 'acct_1',
      subject,
      fromAddress: 'Dana Whitfield <dana@example.test>',
      lastDate: now,
      snippet: 'See you there',
      unread: false,
      messageCount: 1,
      labels: ['INBOX'],
      linkStatus: 'verified',
    });
    const openArea = async () => {
      touch = true;
      live.set('albatross:listAreasOverview', {
        status: 'success',
        data: [{ _id: 'area_1', name: 'Home', kind: 'home', status: 'active', factCounts: {} }],
      });
      live.set('albatross:areaInbox', {
        status: 'success',
        data: [areaRow('t1', 'The garden plan'), areaRow('t2', 'Lunch on Friday')],
      });
      useClientStore.setState({ selectedAreaId: 'area_1' } as any);
      await mount(<AreaHome />);
      expect(rowWords()).toHaveLength(2);
    };

    test('Archive in the menu takes the row away, and Undo brings it back', async () => {
      tools.set('archive_thread', () => ({ ok: true, operationId: 'op_1' }));
      await openArea();
      await openMenu(rowOf('The garden plan'));
      await press('Archive', document.querySelector('[role="menu"]') as Element);
      expect(calls.some((call) => call.name === 'archive_thread' && call.args.threadId === 't1')).toBe(true);
      expect(rowWords()).toHaveLength(1);
      expect(rowWords().join()).not.toContain('The garden plan');
      await press('Undo');
      expect(calls.some((call) => call.name === 'undo_operation')).toBe(true);
      expect(rowWords()).toHaveLength(2);
    });

    test('a failed archive keeps the row, and Select starts a selection', async () => {
      tools.set('archive_thread', () => {
        throw new Error('No connection');
      });
      await openArea();
      await openMenu(rowOf('The garden plan'));
      await press('Archive', document.querySelector('[role="menu"]') as Element);
      expect(rowWords()).toHaveLength(2);
      await openMenu(rowOf('The garden plan'));
      await press('Select', document.querySelector('[role="menu"]') as Element);
      expect(text()).toContain('1 selected');
    });
  });

  describe('the reader', () => {
    const thread = (id: string, subject: string) => ({
      threadId: id,
      subject,
      messages: [
        {
          _id: `${id}_m1`,
          from: 'Dana Whitfield <dana@example.test>',
          to: 'alex@example.test',
          subject,
          date: now,
          text: 'See you there',
          htmlBody: '',
          labels: ['INBOX'],
        },
      ],
    });
    const show = (id: string) =>
      act(async () => useClientStore.setState({ selectedThreadId: id, threadAccount: 'acct_1' } as any));

    test('a late answer for one thread does not close the thread that is open now', async () => {
      let answer: (result: unknown) => void = () => undefined;
      tools.set('archive_thread', () => new Promise((resolve) => (answer = resolve)));
      live.set('liveMail:getThread', { status: 'success', data: thread('t1', 'The garden plan') });
      await show('t1');
      await mount(<ThreadView />);
      await press('Archive (e)');
      await show('t2');
      answer({ ok: true, operationId: 'op_1' });
      await wait();
      expect(calls.find((call) => call.name === 'archive_thread')?.args.threadId).toBe('t1');
      expect(useClientStore.getState().selectedThreadId).toBe('t2');
      // The thread that is still open closes, as before.
      await press('Archive (e)');
      answer({ ok: true, operationId: 'op_2' });
      await wait();
      expect(useClientStore.getState().selectedThreadId).toBeNull();
    });

    test('Escape closes the dialog on top first, and then the full screen', async () => {
      live.set('liveMail:getThread', { status: 'success', data: thread('t1', 'The garden plan') });
      await show('t1');
      await act(async () => useClientStore.setState({ threadFullscreen: true } as any));
      const changes: boolean[] = [];
      const Top = () => (
        <Dialog defaultOpen onOpenChange={(value) => void changes.push(value)}>
          <DialogContent>
            <DialogTitle>Unsubscribe</DialogTitle>
            <DialogDescription>Stop mail from this sender.</DialogDescription>
          </DialogContent>
        </Dialog>
      );
      await mount(
        <>
          <ThreadView />
          <Top />
        </>,
      );
      expect(document.querySelector('[role="dialog"][data-state="open"]')).not.toBeNull();
      await pressEscape();
      expect(changes).toEqual([false]);
      expect(useClientStore.getState().threadFullscreen).toBe(true);
      await pressEscape();
      expect(useClientStore.getState().threadFullscreen).toBe(false);
    });

    test('Escape in an open menu of the reader closes only the menu', async () => {
      live.set('liveMail:getThread', { status: 'success', data: thread('t1', 'The garden plan') });
      await show('t1');
      await act(async () => useClientStore.setState({ threadFullscreen: true } as any));
      await mount(<ThreadView />);
      await openMenu(document);
      await pressEscape();
      expect(document.querySelector('[role="menu"][data-state="open"]')).toBeNull();
      expect(useClientStore.getState().threadFullscreen).toBe(true);
    });

    test('a failed read keeps the text of an earlier visit, and an empty mailbox answer removes it', async () => {
      const read = () => ({ status: 'success', data: null }) as Live;
      rememberSeen('thread:acct_1:t1', thread('t1', 'The garden plan'));
      live.set('liveMail:getThread', read());
      tools.set('get_thread', () => {
        throw new Error('No connection');
      });
      await show('t1');
      await mount(<ThreadView />);
      expect(text()).toContain('The garden plan');
      tools.set('get_thread', () => ({ ok: true, threadId: 't1', subject: '', messages: [] }));
      await act(() => client.refetchQueries({ queryKey: ['thread', 'acct_1', 't1'] }));
      await wait();
      expect(text()).not.toContain('See you there');
      expect(text()).toContain('This mailbox has no messages for this thread.');
    });
  });

  describe('a send that stopped before the server got it', () => {
    test('the draft comes back only after the server cancelled the send', async () => {
      tools.set('/api/compose/status', () => ({ ok: true, status: 'unknown', held: false }));
      tools.set('/api/compose/undo', () => ({ ok: true, undone: false }));
      let sends: ReturnType<typeof usePendingSend> | undefined;
      function Composer() {
        sends = usePendingSend();
        return null;
      }
      await mount(<Composer />);
      const draft = {
        mode: 'new' as const,
        account: 'acct_1',
        to: 'dana@example.test',
        cc: '',
        bcc: '',
        subject: 'Offer for Northwind',
        body: 'Hello Dana',
        files: [],
      };
      const receipt = { id: 'outbox:1', fireAt: Date.now() - 1_000, undoSeconds: 10 };
      await act(async () => void (await sends?.registerPendingSend(receipt, draft)));
      await wait(1_100);
      expect(text()).toContain('Not sent. The server did not get this message.');
      // A late request won: the server has the send, so no second copy can start.
      const before = useClientStore.getState().compose;
      await press('Restore draft');
      expect(useClientStore.getState().compose).toBe(before);
      tools.set('/api/compose/undo', () => ({ ok: true, undone: true }));
      await press('Restore draft');
      expect(useClientStore.getState().compose.prefill).toMatchObject({ subject: 'Offer for Northwind' });
      expect(calls.filter((call) => call.name === '/api/compose/undo')).toHaveLength(2);
    });
  });

  describe('small choices', () => {
    test('one open proof without a suggestion can still be chosen by name', async () => {
      const candidate = {
        workId: 'work_1',
        workTitle: 'Renew passport',
        proofId: null as string | null,
        proofWhat: null,
        gate: 'confirmed',
        outstanding: [{ id: 'confirmation', what: 'The application confirmation arrived' }],
      };
      tools.set('/api/albatross/proof-matches', () => ({ ok: true, candidates: [candidate] }));
      await mount(<ProofOffer threadId="t1" accountId="acct_1" subject="Application received" />);
      await press('Choose another');
      await press('The application confirmation arrived');
      const sent = calls.find((call) => call.name === '/api/albatross/work/work_1/proof');
      expect(sent?.args.proofId).toBe('confirmation');
    });

    test('two rules with one name and one match say what each looks at', async () => {
      const rule = { name: 'Invoices', match: 'northwind.example', primary: 'finance_admin' };
      tools.set('list_smart_rules', () => ({
        ok: true,
        rules: [
          { ...rule, _id: 'r1', scope: 'domain' },
          { ...rule, _id: 'r2', scope: 'subject_pattern' },
        ],
        corrections: [],
      }));
      await mount(
        <SmartLabelsSettings open onOpenChange={() => undefined} labels={[]} onChanged={() => undefined} />,
      );
      expect(text()).toContain('Domain: northwind.example');
      expect(text()).toContain('Subject: northwind.example');
    });
  });
}
