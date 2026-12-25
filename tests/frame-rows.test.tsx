import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create } from 'react-test-renderer';
import { leftLiveList, liveReach, mailFrameRows, mailListRows } from '../components/inbox/Inbox';
import { ShellFrame } from '../components/loading-ui/shell-frame';
import { MailRowsWaiting } from '../components/loading-ui/waiting';
import { useFrameRows } from '../hooks/use-frame-rows';
import { isAppStorageKey } from '../lib/auth/sign-out-storage';
import { formatDate, inboxRowTime } from '../lib/shared/format';
import {
  type FrameRow,
  fillFrameRows,
  frameRowsForDisk,
  frameRowsKey,
  frameRowsScript,
  mailFrameList,
  onFrameOpen,
} from '../lib/shell/frame-rows';
import { forgetLastSeen, openLastSeen, rememberSeen, saveLastSeen } from '../lib/shell/last-seen';

const rows: FrameRow[] = [
  {
    lead: 'Dana Whitfield',
    text: 'The plan for the garden <b>wall</b>',
    more: 'Two sizes of stone fit.',
    side: '9:12 AM',
    head: 'Today',
    unread: true,
    account: 'acct_1',
    threadId: 'thread_1',
  },
  { lead: 'Sam Ode', text: 'Lunch on Friday', side: '8:00 AM', account: 'acct_1', threadId: 'thread_2' },
];

// Another test file can leave one of these read-only, so they are defined and not assigned.
const PAGE_GLOBALS = ['window', 'document', 'localStorage'] as const;
const original = PAGE_GLOBALS.map((name) => Object.getOwnPropertyDescriptor(globalThis, name));
let dom: JSDOM;

/** A page load for `userId`, with the frame and then the script, as the server sends them. */
function loadPage(userId: string | null, saved = new Map<string, string>()) {
  const html = renderToStaticMarkup(<ShellFrame />);
  dom = new JSDOM(`<!doctype html><body>${html}</body>`, {
    url: 'https://mail.example.test/',
    runScripts: 'outside-only',
  });
  for (const [key, value] of saved) dom.window.localStorage.setItem(key, value);
  const page = { window: dom.window, document: dom.window.document, localStorage: dom.window.localStorage };
  for (const name of PAGE_GLOBALS)
    Object.defineProperty(globalThis, name, { configurable: true, writable: true, value: page[name] });
  dom.window.eval(frameRowsScript(userId));
}
const disk = () => new Map(Object.entries({ ...dom.window.localStorage }) as Array<[string, string]>);
const list = (view: string) =>
  dom.window.document.querySelector(`[data-frame-rows="${view}"]`) as HTMLElement;
const words = (root: Element, name: string) =>
  [...root.querySelectorAll(`[data-word="${name}"]`)].map((node) => node.textContent).filter(Boolean);

/** The list that the app shows, as the app saves it. */
const main = { account: 'all', smartCategory: 'main', query: 'in:inbox' };
const mailKey = frameRowsKey('mail', mailFrameList(main));

/** The rows as the app of `userId` saves them. */
function savedBy(userId: string, value = rows) {
  forgetLastSeen();
  loadPage(null);
  openLastSeen(userId);
  rememberSeen(mailKey, value, frameRowsForDisk);
  saveLastSeen();
  const saved = disk().set('lab86-mail-ui', JSON.stringify({ state: main, version: 5 }));
  forgetLastSeen();
  return saved;
}

beforeAll(() => {
  (globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;
});
beforeEach(() => loadPage(null));
afterEach(() => forgetLastSeen());
afterAll(() => {
  PAGE_GLOBALS.forEach((name, index) => {
    const before = original[index];
    if (before) Object.defineProperty(globalThis, name, before);
    else delete (globalThis as Record<string, unknown>)[name];
  });
});

describe('the words of the last visit in the first paint', () => {
  test('stand in the list before the code of the app', () => {
    loadPage('user_1', savedBy('user_1'));
    const mail = list('mail');
    expect(mail.hasAttribute('data-filled')).toBe(true);
    expect(words(mail, 'lead')).toEqual(['Dana Whitfield', 'Sam Ode']);
    // Words are text. A subject cannot add an element.
    expect(words(mail, 'text')[0]).toBe('The plan for the garden <b>wall</b>');
    expect(mail.querySelector('b')).toBeNull();
    expect(words(mail, 'side')).toEqual(['9:12 AM', '8:00 AM']);
    expect(words(mail, 'head')).toEqual(['Today']);
    expect(mail.querySelectorAll('[data-frame-row][data-filled]')).toHaveLength(2);
    expect(mail.querySelectorAll('[data-unread]')).toHaveLength(1);
    // Home has no copy, so its shape stays a shape.
    expect(list('today').hasAttribute('data-filled')).toBe(false);
  });

  test('another user, no user, an old copy, or a damaged copy shows only the shape', () => {
    const saved = savedBy('user_1');
    const key = `lab86-seen-v1:${mailKey}`;
    const record = JSON.parse(saved.get(key) as string);
    for (const [userId, raw] of [
      ['user_2', saved.get(key)],
      [null, saved.get(key)],
      ['user_1', JSON.stringify({ ...record, savedAt: Date.now() - 8 * 86_400_000 })],
      ['user_1', JSON.stringify({ ...record, value: [] })],
      ['user_1', '{"owner":"user_1"'],
      ['user_1', undefined],
    ] as const) {
      loadPage(userId, new Map(raw ? [...saved, [key, raw]] : []));
      expect(list('mail').hasAttribute('data-filled')).toBe(false);
      expect(words(list('mail'), 'text')).toEqual([]);
    }
    expect(isAppStorageKey(key)).toBe(true);
  });

  test('a search, a category, or another mailbox does not show the rows of this list', () => {
    const saved = savedBy('user_1');
    for (const other of [
      { ...main, query: 'garden', smartCategory: null },
      { ...main, smartCategory: 'newsletters' },
      { ...main, account: 'acct_2' },
      {},
    ]) {
      loadPage('user_1', new Map([...saved, ['lab86-mail-ui', JSON.stringify({ state: other })]]));
      expect(list('mail').hasAttribute('data-filled')).toBe(false);
    }
    loadPage('user_1', new Map([...saved, ['lab86-mail-ui', 'not json']]));
    expect(list('mail').hasAttribute('data-filled')).toBe(false);
  });

  test('a sign-out in another tab takes the words and a kept tap away at once', () => {
    const elsewhere = (key: string | null, newValue: string | null) =>
      dom.window.dispatchEvent(new dom.window.StorageEvent('storage', { key, newValue }));
    for (const [key, value] of [
      ['lab86-seen-owner-v1', null],
      ['lab86-seen-owner-v1', 'user_2'],
      [null, null],
    ] as const) {
      loadPage('user_1', savedBy('user_1'));
      (list('mail').querySelector('.waiting__row') as HTMLElement).click();
      // Another tab of the same user changes nothing here.
      elsewhere('lab86-seen-owner-v1', 'user_1');
      elsewhere('lab86-mail-ui', '{}');
      expect(words(list('mail'), 'lead')).toHaveLength(2);
      elsewhere(key, value);
      expect(words(list('mail'), 'lead')).toEqual([]);
      expect(list('mail').hasAttribute('data-filled')).toBe(false);
      expect(list('mail').querySelectorAll('[data-open],[data-filled],[data-pressed]')).toHaveLength(0);
      const opened: string[] = [];
      onFrameOpen((account) => void opened.push(account))();
      expect(opened).toEqual([]);
    }
  });

  test('yesterday’s copy has no time and no day, because both can be false now', () => {
    const saved = savedBy('user_1');
    const key = `lab86-seen-v1:${mailKey}`;
    const record = JSON.parse(saved.get(key) as string);
    loadPage(
      'user_1',
      new Map([...saved, [key, JSON.stringify({ ...record, savedAt: Date.now() - 86_400_000 })]]),
    );
    expect(words(list('mail'), 'lead')).toHaveLength(2);
    expect(words(list('mail'), 'side')).toEqual([]);
    expect(words(list('mail'), 'head')).toEqual([]);
    // The place of the day heading stays, so the rows do not move.
    expect(list('mail').querySelectorAll('[data-headed]')).toHaveLength(1);
  });

  test('a user id cannot end the script', () => {
    expect(frameRowsScript('</script><script>alert(1)')).not.toContain('</script>');
    expect(frameRowsScript(null)).toBe('');
  });

  test('come back when React draws the shape again', () => {
    loadPage('user_1', savedBy('user_1'));
    const again = dom.window.document.createElement('div');
    again.innerHTML = renderToStaticMarkup(<MailRowsWaiting last="mail" />);
    fillFrameRows(again.firstElementChild);
    expect(words(again, 'lead')).toEqual(['Dana Whitfield', 'Sam Ode']);
    expect(() => fillFrameRows(null)).not.toThrow();
    // A list that waits inside the app has no such words: they belong to another list.
    expect(renderToStaticMarkup(<MailRowsWaiting />)).not.toContain('data-frame-row');
  });
});

describe('React takes over the frame of the server', () => {
  test('without a repair, and the words stay', async () => {
    loadPage('user_1', savedBy('user_1'));
    const problems: unknown[] = [];
    const report = console.error;
    console.error = (...args) => void problems.push(args);
    const { hydrateRoot } = await import('react-dom/client');
    const row = list('mail').querySelector('[data-frame-row]');
    const App = ({ size }: { size: number }) => (
      <div data-size={size}>
        <ShellFrame />
      </div>
    );
    const page = dom.window.document.createElement('div');
    page.dataset.size = '1';
    page.append(...dom.window.document.body.childNodes);
    dom.window.document.body.append(page);
    let root!: ReturnType<typeof hydrateRoot>;
    await act(async () => {
      root = hydrateRoot(dom.window.document.body, <App size={1} />, {
        onRecoverableError: (error) => void problems.push(error),
      });
    });
    // The same elements, not new ones.
    expect(list('mail').querySelector('[data-frame-row]')).toBe(row);
    expect(words(list('mail'), 'lead')).toEqual(['Dana Whitfield', 'Sam Ode']);
    // A later render does not take the words away.
    await act(async () => root.render(<App size={2} />));
    expect(words(list('mail'), 'text')).toHaveLength(2);
    await act(async () => root.unmount());
    console.error = report;
    expect(problems).toEqual([]);
  });
});

describe('a tap on a row before the app runs', () => {
  const tap = (index: number) =>
    (list('mail').querySelectorAll('.waiting__row')[index] as HTMLElement).dispatchEvent(
      new dom.window.MouseEvent('click', { bubbles: true }),
    );

  test('is kept, shows on the row, and opens the thread once', () => {
    loadPage('user_1', savedBy('user_1'));
    tap(0);
    tap(1);
    expect(list('mail').querySelectorAll('[data-pressed]')).toHaveLength(1);
    const opened: string[][] = [];
    const stop = onFrameOpen((account, threadId) => void opened.push([account, threadId]));
    expect(opened).toEqual([['acct_1', 'thread_2']]);
    // The shell is here, and the list still waits for its code.
    tap(0);
    expect(opened).toEqual([
      ['acct_1', 'thread_2'],
      ['acct_1', 'thread_1'],
    ]);
    stop();
    tap(1);
    expect(opened).toHaveLength(2);
  });

  test('a row without words opens nothing', () => {
    loadPage('user_1', savedBy('user_1'));
    tap(5);
    const opened: string[] = [];
    onFrameOpen((account) => void opened.push(account))();
    expect(opened).toEqual([]);
  });
});

describe('the rows of one mail list', () => {
  const row = (id: string, more = {}) => ({ _id: id, account: 'acct_1', ...more }) as any;
  const page = (list: string, ...items: any[]) => ({ list, items, nextPageTokens: {} });
  const keyOf = (item: any) => `${item.account}:${item._id}`;
  const ids = (result: ReturnType<typeof mailListRows>) => result.rows?.map((item) => item._id);

  test('live rows come first, and the pages of this list add the rest', () => {
    const made = mailListRows([row('a')], [page('main', row('a'), row('b'))], 'main', keyOf, false);
    expect(ids(made)).toEqual(['a', 'b']);
    expect(made.own).toBe(true);
    expect(mailListRows(undefined, undefined, 'main', keyOf, false)).toEqual({ rows: undefined, own: false });
    // The rank of a search result wins over the live copy of the row.
    const ranked = mailListRows([row('a')], [page('q', row('a', { searchRank: 2 }))], 'q', keyOf, true);
    expect(ranked.rows?.[0]).toMatchObject({ searchRank: 2 });
  });

  test('a row that left the live list does not come back from a page', () => {
    const pages = [page('main', row('a'), row('older'))];
    const left = (item: any) => item._id === 'a';
    expect(ids(mailListRows([], pages, 'main', keyOf, false, left))).toEqual(['older']);
    // Without a live answer, the page is all that there is.
    expect(ids(mailListRows(undefined, pages, 'main', keyOf, false, left))).toEqual(['a', 'older']);
  });

  test('a live answer covers all dates, or the dates down to its last row when there is more', () => {
    const live = [row('a', { lastDate: 9 }), row('b', { lastDate: 5 })];
    expect(liveReach(undefined)).toBe(0);
    expect(liveReach([], true)).toBe(0);
    expect(liveReach(live)).toBe(0);
    expect(liveReach(live, true)).toBe(5);
    expect(liveReach(Array.from({ length: 150 }, (_, index) => row(`${index}`, { date: 200 - index })))).toBe(
      51,
    );
  });

  test('two rows with the date where the live list ends both stay on the screen', () => {
    // A new mail came, and the limit cut the second row of the last date.
    const live = [row('new', { lastDate: 9 }), row('a', { lastDate: 5 })];
    const pages = [page('main', row('moved', { lastDate: 7 }), row('cut', { lastDate: 5 }))];
    const reaches = liveReach(live, true);
    const made = mailListRows(live, pages, 'main', keyOf, false, (item) => leftLiveList(item, reaches));
    expect(ids(made)).toEqual(['new', 'a', 'cut']);
    // A live list with all of its rows has no such edge.
    expect(leftLiveList(row('cut', { lastDate: 5 }), liveReach(live))).toBe(true);
  });

  test('the rows of another list stay readable, but they never mix or become this list', () => {
    const before = [page('search', row('old'))];
    const alone = mailListRows(undefined, before, 'main', keyOf, false);
    expect([ids(alone), alone.own]).toEqual([['old'], false]);
    const withLive = mailListRows([row('new')], before, 'main', keyOf, false);
    expect([ids(withLive), withLive.own]).toEqual([['new'], true]);
  });
});

describe('what the copy may hold', () => {
  test('no code, twelve rows, short texts', () => {
    const kept = frameRowsForDisk([
      { lead: 'Bank', text: 'Your code is 482 910' },
      { lead: 'Bank', text: 'Enter 650318 to confirm' },
      { lead: 'Dana Whitfield', text: 'Hello', more: 'Use passcode 771204' },
      ...Array.from({ length: 20 }, () => ({ lead: 'Sam Ode', text: 'Lunch '.repeat(60) })),
    ]);
    expect(kept).toHaveLength(12);
    expect(kept?.[0]).toEqual({ lead: 'Dana Whitfield', text: 'Hello' });
    expect(kept?.[1].text).toHaveLength(160);
    expect(JSON.stringify(kept)).not.toMatch(/482|650318|771204/);
    expect(frameRowsForDisk([])).toBeNull();
  });

  test('a mail row says what the list says', () => {
    const now = Date.now();
    const made = mailFrameRows(
      [
        {
          _id: 't1',
          subject: 'A &amp; B',
          from: 'Dana Whitfield <dana@example.test>',
          unread: true,
          date: now,
        },
        { _id: 't2', subject: '', senderName: 'Sam Ode', account: 'acct_2', date: now },
        { _id: 't3', subject: 'Old', from: 'x@example.test', date: now - 40 * 86_400_000 },
      ] as any,
      'acct_1',
      true,
    );
    expect(made[0]).toMatchObject({
      lead: 'Dana Whitfield',
      text: 'A & B',
      head: 'Today',
      unread: true,
      account: 'acct_1',
      threadId: 't1',
    });
    expect(made[1]).toMatchObject({ lead: 'Sam Ode', text: '(no subject)', account: 'acct_2' });
    // One heading for one day.
    expect(made[1]).not.toHaveProperty('head');
    expect(made[2].head).toBeTruthy();
    expect(mailFrameRows([{ _id: 't1', date: now }] as any, 'acct_1', false)[0]).not.toHaveProperty('head');
  });

  test('a thread with a new reply shows the date of the reply, as the list does', () => {
    const now = Date.now();
    const [made] = mailFrameRows(
      [{ _id: 't1', date: now - 40 * 86_400_000, lastDate: now }] as any,
      'acct_1',
      true,
    );
    expect(made).toMatchObject({ head: 'Today', side: inboxRowTime(now) });
    const [plain] = mailFrameRows([{ _id: 't1', date: 1, lastDate: now }] as any, 'acct_1', false);
    expect(plain.side).toBe(formatDate(now));
  });

  test('the surface writes only live rows, and an empty list removes the copy', () => {
    openLastSeen('user_1');
    function Surface({ value }: { value?: FrameRow[] }) {
      useFrameRows('today', value);
      return null;
    }
    const stored = () => dom.window.localStorage.getItem(`lab86-seen-v1:${frameRowsKey('today')}`);
    let tree!: ReturnType<typeof create>;
    act(() => {
      tree = create(<Surface />);
    });
    saveLastSeen();
    expect(stored()).toBeNull();
    act(() => tree.update(<Surface value={rows} />));
    saveLastSeen();
    expect(stored()).toContain('Lunch on Friday');
    act(() => tree.update(<Surface value={[]} />));
    saveLastSeen();
    expect(stored()).toBeNull();
    act(() => tree.unmount());
  });
});
