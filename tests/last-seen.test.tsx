import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { act, create } from 'react-test-renderer';
import { useLastSeen } from '../hooks/use-last-seen';
import { clearAppStorage, isAppStorageKey } from '../lib/auth/sign-out-storage';
import { BRIEF_EDITION_CACHE_KEY, writeBriefEditionCache } from '../lib/brief/edition-cache';
import type { NeedsYouSnapshot, ObligationView } from '../lib/obligations/contract';
import { preloadChat, readChat } from '../lib/shell/chat-preload';
import {
  editSeen,
  forgetLastSeen,
  lastSeenOwner,
  mayKeepOnDisk,
  openLastSeen,
  readLastSeen,
  rememberSeen,
  saveLastSeen,
} from '../lib/shell/last-seen';
import {
  accountsForDisk,
  eventsForDisk,
  mailRowsForDisk,
  mayHoldSecret,
  needsYouForDisk,
  someForDisk,
} from '../lib/shell/last-seen-rules';
import { dropLastVisit, restoreLastVisit } from '../lib/shell/last-visit';

class MemoryStorage {
  values = new Map<string, string>();
  reads = 0;
  get length() {
    return this.values.size;
  }
  key(index: number) {
    return [...this.values.keys()][index] ?? null;
  }
  getItem(key: string) {
    this.reads += 1;
    return this.values.get(key) ?? null;
  }
  setItem(key: string, value: string) {
    this.values.set(key, value);
  }
  removeItem(key: string) {
    this.values.delete(key);
  }
}

const keep = <T,>(value: T) => value;
const originalWindow = globalThis.window;
let disk: MemoryStorage;

/** The copies on the disk, without the mark that names the signed-in user. */
const copies = () => [...disk.values].filter(([key]) => key.startsWith('lab86-seen-v1:'));

/** A page load: the memory is empty, and the disk stays. */
function reload() {
  const saved = new Map(disk.values);
  forgetLastSeen();
  disk.values = saved;
}

beforeEach(() => {
  disk = new MemoryStorage();
  (globalThis as any).window = { localStorage: disk, sessionStorage: new MemoryStorage() };
});
afterEach(() => {
  forgetLastSeen();
  (globalThis as any).window = originalWindow;
});

describe('the last content of a surface', () => {
  test('survives a reload for the same user', () => {
    openLastSeen('user_a');
    rememberSeen('list', ['one'], keep);
    saveLastSeen();
    reload();
    openLastSeen('user_a');
    expect(readLastSeen<string[]>('list')).toEqual(['one']);
  });

  test('never shows to another user, and that user removes it from the disk', () => {
    openLastSeen('user_a');
    rememberSeen('list', ['one'], keep);
    saveLastSeen();
    openLastSeen('user_b');
    expect(readLastSeen('list')).toBeUndefined();
    expect(copies()).toHaveLength(0);
  });

  test('is unreadable before a user is known', () => {
    openLastSeen('user_a');
    rememberSeen('list', ['one'], keep);
    saveLastSeen();
    reload();
    expect(lastSeenOwner()).toBeNull();
    expect(readLastSeen('list')).toBeUndefined();
    rememberSeen('list', ['two'], keep);
    saveLastSeen();
    expect([...disk.values.values()].join()).not.toContain('two');
  });

  test('a server never keeps the content of a request', () => {
    (globalThis as any).window = undefined;
    openLastSeen('user_a');
    expect(lastSeenOwner()).toBeNull();
    rememberSeen('list', ['one'], keep);
    expect(readLastSeen('list')).toBeUndefined();
  });

  test('stays in memory only when the caller gives no disk copy', () => {
    openLastSeen('user_a');
    rememberSeen('thread', 'a message');
    saveLastSeen();
    expect(readLastSeen<string>('thread')).toBe('a message');
    expect(copies()).toHaveLength(0);
  });

  test('goes away after seven days, and so does a damaged copy', () => {
    openLastSeen('user_a');
    rememberSeen('list', ['one'], keep);
    saveLastSeen();
    const [key, raw] = copies()[0];
    disk.values.set(key, JSON.stringify({ ...JSON.parse(raw), savedAt: Date.now() - 8 * 86_400_000 }));
    disk.values.set('lab86-seen-v1:bad', '{');
    disk.values.set('someone-else', '{');
    reload();
    openLastSeen('user_a');
    expect(readLastSeen('list')).toBeUndefined();
    expect(copies()).toHaveLength(0);
    expect(disk.values.has('someone-else')).toBe(true);
  });

  test('a value that is too large or refused removes the old copy', () => {
    openLastSeen('user_a');
    rememberSeen('list', ['one'], keep);
    saveLastSeen();
    rememberSeen('list', ['x'.repeat(300_000)], keep);
    saveLastSeen();
    expect(copies()).toHaveLength(0);
    rememberSeen('list', ['one'], keep);
    saveLastSeen();
    rememberSeen('list', ['two'], () => null);
    saveLastSeen();
    expect(copies()).toHaveLength(0);
  });

  test('a full or blocked disk does not stop the page', () => {
    disk.setItem = () => {
      throw new Error('full');
    };
    openLastSeen('user_a');
    rememberSeen('list', ['one'], keep);
    expect(() => saveLastSeen()).not.toThrow();
    (globalThis as any).window = {
      get localStorage() {
        throw new Error('blocked');
      },
    };
    expect(readLastSeen('other')).toBeUndefined();
  });

  test('reads the disk once for a key with nothing under it', () => {
    openLastSeen('user_a');
    disk.reads = 0;
    readLastSeen('empty');
    readLastSeen('empty');
    expect(disk.reads).toBe(1);
  });

  test('sign-out removes it, and a waiting write does not bring it back', async () => {
    openLastSeen('user_a');
    rememberSeen('list', ['one'], keep);
    clearAppStorage();
    await new Promise((resolve) => setTimeout(resolve, 900));
    expect(copies()).toHaveLength(0);
    expect(readLastSeen('list')).toBeUndefined();
    rememberSeen('list', ['two'], keep);
    saveLastSeen();
    expect(copies()).toHaveLength(0);
  });
});

describe('sign-out in another tab', () => {
  test('a write that waits here does not bring the copy back', () => {
    openLastSeen('user_1');
    rememberSeen('list', ['one'], keep);
    // The other tab clears the storage that both tabs share.
    for (const key of [...disk.values.keys()]) if (isAppStorageKey(key)) disk.values.delete(key);
    expect(mayKeepOnDisk()).toBe(false);
    saveLastSeen();
    expect(disk.values.size).toBe(0);
    // The next sign-in keeps copies again.
    forgetLastSeen();
    openLastSeen('user_1');
    rememberSeen('list', ['two'], keep);
    saveLastSeen();
    expect([...disk.values.keys()].some((key) => key.endsWith('list'))).toBe(true);
  });
});

describe('a conversation that Ask read early', () => {
  test('is not for the next user', async () => {
    const read: string[] = [];
    const answer = (value: string) =>
      (async () => {
        read.push(value);
        return { ok: true, json: async () => value };
      }) as unknown as typeof fetch;
    openLastSeen('user_a');
    preloadChat('one', answer('words of user a'));
    openLastSeen('user_b');
    expect(await readChat('one', answer('words of user b'))).toBe('words of user b');
    expect(read).toHaveLength(2);
  });
});

describe('what the disk may hold', () => {
  const item = (patch: Partial<ObligationView>): ObligationView => ({
    id: 'one',
    kind: 'action',
    state: 'open',
    source: 'mail',
    sourceKey: 'mail:a:b',
    title: 'Confirm the planting date',
    asker: 'Studio North',
    due: 'soon',
    pushLevel: 'none',
    probability: 0.9,
    createdAt: 1,
    updatedAt: 1,
    ...patch,
  });
  const snapshot = (items: ObligationView[], enabled = true): NeedsYouSnapshot => ({
    enabled,
    timezone: 'UTC',
    items,
  });

  test('no one-time code, and no excerpt of a message', () => {
    const copy = needsYouForDisk(
      snapshot([
        item({ excerpt: 'The plan is ready.' }),
        item({ id: 'code', kind: 'code', code: { value: '482910' } }),
        item({ id: 'text', title: 'Your verification code is 482910' }),
        item({ id: 'why', why: 'The passcode 5531 opens the door.' }),
        item({ id: 'hidden', excerpt: 'Sign in with 482910' }),
        item({ id: 'label', sourceLabel: 'Room x7k9qp' }),
        item({ id: 'call', url: 'https://meet.example.test/j/88?pwd=abc', newField: 'later' } as any),
      ]),
    );
    expect(copy?.items.map((entry) => entry.id)).toEqual(['one', 'call']);
    // A link and a field that the server adds later stay out.
    expect(JSON.stringify(copy)).not.toMatch(/482910|5531|excerpt|x7k9qp|https|newField/);
  });

  test('a recommendation keeps its lines and its button, and loses the quotes of the source', () => {
    const fact = { kind: 'quote', text: 'Send the plan by Friday.', source: 'mail', sourceKey: 'm1' };
    const recommendation = {
      what: 'Send the plan',
      why: 'Maya needs it by Friday.',
      fact,
      due: { at: 1, wholeDay: true, fact },
      confidence: 0.9,
      place: 'home',
      rank: 1,
      step: { kind: 'reply', label: 'Reply', prepared: false, url: 'https://chat.example.test/c/88' },
      related: [],
    };
    const copy = needsYouForDisk(
      snapshot([
        item({ recommendation } as any),
        item({
          id: 'secret',
          recommendation: { ...recommendation, fact: { ...fact, text: 'The PIN is 5531' } },
        } as any),
      ]),
    );
    expect(copy?.items.map((entry) => entry.id)).toEqual(['one']);
    expect(copy?.items[0].recommendation).toMatchObject({
      why: 'Maya needs it by Friday.',
      step: { label: 'Reply' },
    });
    // The quote of the source and the link of the step stay out.
    expect(JSON.stringify(copy)).not.toMatch(/Send the plan by Friday|https/);
  });

  test('the call link of an event stays off the disk', () => {
    const now = Date.now();
    const link = 'https://meet.example.com/pilot?pwd=5531';
    const copy = eventsForDisk([{ title: 'Pilot', startAt: now, endAt: now + 1, joinUrl: link }], now);
    expect(copy).toEqual([{ title: 'Pilot', startAt: now, endAt: now + 1, readOnly: true }] as any);
  });

  test('no empty list that would say nothing waits', () => {
    expect(needsYouForDisk(snapshot([item({ kind: 'code' })]))).toBeNull();
    expect(needsYouForDisk(snapshot([], false))).toEqual(snapshot([], false));
    expect(someForDisk([])).toBeNull();
    expect(someForDisk(['Garden'])).toEqual(['Garden']);
  });

  test('mail rows without codes, at most forty', () => {
    const rows = Array.from({ length: 60 }, (_, index) => ({ subject: `Plan ${index}`, snippet: 'Notes' }));
    expect(mailRowsForDisk(rows)).toHaveLength(40);
    // The row keeps its place. Only the preview that can carry the code goes.
    const hello = {
      _id: 'a',
      subject: 'Hello',
      snippet: 'Your code: 482910',
      body: '482910',
      smartCategory: { primary: 'main', reason: 'It says 482910', signals: ['482910'] },
    };
    expect(mailRowsForDisk([hello])).toEqual([
      {
        _id: 'a',
        subject: 'Hello',
        snippet: '',
        smartCategory: { primary: 'main', reason: '', signals: [] },
      },
    ] as any);
    const subjects = (rows: Array<{ subject: string }>) => mailRowsForDisk(rows)?.map((row) => row.subject);
    expect(subjects([{ subject: 'Reset your password' }, { subject: 'Plan' }])).toEqual(['Plan']);
    expect(mailRowsForDisk([{ subject: '482910 confirms your identity' }])).toBeNull();
    expect(mailRowsForDisk([])).toBeNull();
  });

  test('mailboxes without their sync state, and never an empty set', () => {
    const accounts = [{ accountId: 'a', authed: true, sync: { status: 'syncing' } }];
    expect(accountsForDisk({ accounts })?.accounts).toEqual([{ accountId: 'a', authed: true }] as any);
    expect(accountsForDisk({ accounts: [] })).toBeNull();
    expect(accountsForDisk({ accounts: [{ authed: false }] })).toBeNull();
  });

  test('events near today without call links, guests, or notes', () => {
    const now = Date.UTC(2026, 11, 25);
    const day = 86_400_000;
    const event = (title: string, offset: number) => ({
      title,
      startAt: now + offset * day,
      endAt: now + offset * day + 3_600_000,
      description: 'Dial in with 5531',
      conferencing: { url: 'https://call.example.test/5531' },
      location: 'Room 2',
      participants: [{ email: 'alex@example.test' }],
      // The server builds this from all the fields above.
      searchText: 'Planning Dial in with 5531 https://call.example.test/5531 alex@example.test',
    });
    const copy = eventsForDisk(
      [event('Old', -40), event('Planning', 1), event('Reset the login', 2), event('Far', 90)],
      now,
    );
    // Read only: an edit of a copy without its guests would invite a new list.
    expect(copy).toEqual([
      { title: 'Planning', startAt: now + day, endAt: now + day + 3_600_000, readOnly: true },
    ] as any);
    expect(eventsForDisk([event('Far', 90)], now)).toBeNull();
  });

  test('the secret check is wide', () => {
    for (const text of ['Your code', 'OTP 123', 'one-time link', '2FA', 'Sign in now', 'Your PIN'])
      expect(mayHoldSecret(text)).toBe(true);
    for (const text of [
      'Enter 482910 to confirm your identity',
      'G-482910',
      'Use 482 910',
      'It is X7K9QP.',
      'It is x7k9qp.',
      'Give x7k9-qp3d at the desk',
      'WDJB-MJHT',
      'Enter wxkqpl to continue',
      'Confirm it’s you',
      'Call: https://meet.example.test/j/88?pwd=abc',
      'https://app.example.test/#abcdef',
    ])
      expect([text, mayHoldSecret(text)]).toEqual([text, true]);
    for (const text of [
      'The garden plan',
      'Plan for 2027',
      '#48291',
      'It costs $1200',
      'At 10:30, room 12',
      'Lunch at 10am',
      'Asks you to confirm the start date',
      'Can you use Friday to plan the wall?',
      'https://example.test/plan',
    ])
      expect([text, mayHoldSecret(text)]).toEqual([text, false]);
    expect(mayHoldSecret(undefined, null, '')).toBe(false);
  });

  test('a code that is written with HTML entities or empty characters is a code too', () => {
    for (const text of ['482&nbsp;910', '482&#160;910', '482\u00a0910', '4829\u200b10', 'Pass&#119;ord'])
      expect([text, mayHoldSecret(text)]).toEqual([text, true]);
    const rows = [{ _id: 't1', subject: 'Hello', from: 'Sam Ode', snippet: 'Here it is: 482&nbsp;910' }];
    expect(mailRowsForDisk(rows)?.[0].snippet).toBe('');
  });
});

describe('useLastSeen', () => {
  function render(steps: Array<string | undefined>) {
    const shown: Array<string | undefined> = [];
    const Probe = ({ live }: { live?: string }) => {
      shown.push(useLastSeen<string>('probe', live, keep));
      return null;
    };
    let view: ReturnType<typeof create>;
    act(() => {
      view = create(<Probe live={steps[0]} />);
    });
    for (const live of steps.slice(1)) act(() => view.update(<Probe live={live} />));
    act(() => view.unmount());
    return shown;
  }

  test('shows the last content, then the live answer, and keeps it when the answer goes away', () => {
    openLastSeen('user_a');
    rememberSeen('probe', 'old');
    expect(render([undefined, 'new', undefined])).toEqual(['old', 'new', 'new']);
  });

  test('a new mount starts with what the last mount showed', () => {
    openLastSeen('user_a');
    render(['first']);
    expect(render([undefined])).toEqual(['first']);
  });

  test('content on the screen goes away when the user changes', () => {
    openLastSeen('user_a');
    rememberSeen('probe', 'words of user a');
    const Probe = () => <i>{useLastSeen<string>('probe', undefined) ?? 'none'}</i>;
    let view: ReturnType<typeof create>;
    act(() => {
      view = create(<Probe />);
    });
    const text = () => JSON.stringify(view!.toJSON());
    expect(text()).toContain('words of user a');
    // A row that the reader moved away leaves at once, before the live answer.
    act(() => editSeen('probe', 'one row less'));
    expect(text()).toContain('one row less');
    act(() => openLastSeen('user_b'));
    expect(text()).toContain('none');
    act(() => {
      rememberSeen('probe', 'words of user b');
    });
    act(() => forgetLastSeen());
    expect(text()).toContain('none');
    act(() => view.unmount());
  });

  test('without a key it only passes the live value', () => {
    openLastSeen('user_a');
    const Probe = () => <i>{useLastSeen<string>(null, 'live') ?? 'none'}</i>;
    let view: ReturnType<typeof create>;
    act(() => {
      view = create(<Probe />);
    });
    expect(JSON.stringify(view!.toJSON())).toContain('live');
  });
});

describe('the content of the last visit', () => {
  const edition = { _id: 'edition', sections: {}, generatedAt: 1 } as any;
  const latest = (client: QueryClient) => client.getQueryData<any>(['daily-report', 'latest']);

  test('is there before the first render, for the user that the server named', () => {
    writeBriefEditionCache('user_a', { report: edition, revision: '1', pending: null }, disk as any);
    const client = new QueryClient();
    restoreLastVisit(client, 'user_a');
    expect(lastSeenOwner()).toBe('user_a');
    expect(latest(client)?.report?._id).toBe('edition');
    client.clear();
  });

  test('does nothing without a user, and leaves the page of the same user alone', () => {
    const client = new QueryClient();
    restoreLastVisit(client, null);
    expect(lastSeenOwner()).toBeNull();
    restoreLastVisit(client, 'user_a');
    client.setQueryData(['daily-report', 'latest'], { report: edition });
    restoreLastVisit(client, 'user_a');
    expect(latest(client)).toBeDefined();
    restoreLastVisit(client, 'user_b');
    expect(latest(client)).toBeUndefined();
    client.clear();
  });

  test('leaves the disk when the session ended while the browser was closed', () => {
    const client = new QueryClient();
    restoreLastVisit(client, 'user_a');
    rememberSeen('list', ['one'], keep);
    saveLastSeen();
    const kept = new Map(disk.values);
    dropLastVisit(client);
    // A new page: the copies are on the disk again, and no user is in memory.
    for (const [key, value] of kept) disk.values.set(key, value);
    expect([...disk.values.keys()].some((key) => key.startsWith('lab86-seen'))).toBe(true);
    dropLastVisit(client);
    expect([...disk.values.keys()].filter((key) => key.startsWith('lab86-seen'))).toEqual([]);
    client.clear();
  });

  test('goes away when the session ended after the server answered', () => {
    writeBriefEditionCache('user_a', { report: edition, revision: '1', pending: null }, disk as any);
    const client = new QueryClient();
    dropLastVisit(client);
    expect(disk.values.has(BRIEF_EDITION_CACHE_KEY)).toBe(true);
    restoreLastVisit(client, 'user_a');
    rememberSeen('list', ['one'], keep);
    saveLastSeen();
    dropLastVisit(client);
    expect(latest(client)).toBeUndefined();
    expect(readLastSeen('list')).toBeUndefined();
    client.clear();
  });
});
