import { afterEach, beforeEach, describe, expect, test } from 'bun:test';
import { QueryClient } from '@tanstack/react-query';
import { takeRowsOut } from '../lib/mail/optimistic-move';
import { forgetLastSeen, openLastSeen, readLastSeen, rememberSeen } from '../lib/shell/last-seen';

/* An archive takes the rows off the screen at once. The rows that did not move come back. */

type Row = { _id: string; account: string };
const row = (id: string): Row => ({ _id: id, account: 'acct_1' });
const rowKey = (item: Row) => `${item.account}:${item._id}`;
const LIST = 'mail-list:acct_1:main:';
const SEARCH = ['search', 'acct_1', 'in:inbox'];
const keys = (...ids: string[]) => ids.map((id) => `acct_1:${id}`);

const globals = globalThis as unknown as { window?: unknown };
const windowBefore = globals.window;
let client: QueryClient;
const pages = (key: unknown[] = SEARCH) =>
  client.getQueryData<{ pages: { items: Row[] }[] }>(key)?.pages.map((page) => page.items.map((i) => i._id));
const seen = () => readLastSeen<Row[]>(LIST)?.map((item) => item._id);

beforeEach(() => {
  globals.window = {};
  openLastSeen('user_1');
  client = new QueryClient();
  client.setQueryData(SEARCH, {
    pageParams: [{}, {}],
    pages: [{ items: [row('a'), row('b')] }, { items: [row('c')] }],
  });
});
afterEach(() => {
  forgetLastSeen();
  if (windowBefore === undefined) delete globals.window;
  else globals.window = windowBefore;
});

const take = (rows: Row[], ...ids: string[]) =>
  takeRowsOut<Row>({ client, keys: keys(...ids), rowKey, seen: { key: LIST, rows } });

describe('rows that leave before the server answers', () => {
  test('a failed move gives back only the rows that did not move, in both places', () => {
    const rows = [row('a'), row('b'), row('c')];
    rememberSeen(LIST, rows);
    const putBack = take(rows, 'a', 'c');
    expect(pages()).toEqual([['b'], []]);
    expect(seen()).toEqual(['b']);
    putBack(keys('c'));
    expect(pages()).toEqual([['b'], ['c']]);
    expect(seen()).toEqual(['b', 'c']);
  });

  test('two moves at the same time each give back their own rows', () => {
    const rows = [row('a'), row('b'), row('c')];
    rememberSeen(LIST, rows);
    const first = take(rows, 'a');
    const second = take(readLastSeen<Row[]>(LIST) ?? [], 'b');
    expect(seen()).toEqual(['c']);
    first(keys('a'));
    // The row of the second move is still on its way out.
    expect(seen()).toEqual(['c', 'a']);
    second(keys('b'));
    expect(seen()).toEqual(['c', 'a', 'b']);
    expect(pages()?.flat().sort()).toEqual(['a', 'b', 'c']);
  });

  test('a list that got a new answer in between keeps that answer', () => {
    const rows = [row('a'), row('b')];
    rememberSeen(LIST, rows);
    const putBack = take(rows, 'a');
    const answer = [row('new'), row('b')];
    rememberSeen(LIST, answer);
    client.setQueryData(SEARCH, { pageParams: [{}], pages: [{ items: [row('a'), row('new')] }] });
    putBack(keys('a'));
    expect(readLastSeen<Row[]>(LIST)).toBe(answer);
    // The row is there one time only.
    expect(pages()).toEqual([['a', 'new']]);
  });

  test('without a copy of the last visit only the search pages change', () => {
    client.setQueryData(['search', 'acct_1', 'empty'], undefined);
    const putBack = takeRowsOut<Row>({ client, keys: keys('b'), rowKey });
    expect(pages()).toEqual([['a'], ['c']]);
    expect(seen()).toBeUndefined();
    putBack(keys('b'));
    expect(pages()).toEqual([['a', 'b'], ['c']]);
  });
});
