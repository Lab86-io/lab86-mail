import { expect, spyOn, test } from 'bun:test';
import { NextRequest } from 'next/server';
import { GET, POST } from '../app/api/chats/route';
import { chatScopeKey, historyAction, scheduleChatSave } from '../lib/albatross/chat-history';
import * as auth from '../lib/auth/current-user';
import * as convex from '../lib/hosted/convex';
import * as rate from '../lib/rate-limit';

const area = { kind: 'area', areaId: 'studio' } as const;
const selection = { ...area, inboxLinkIds: ['a', 'b'] };
const inbox = { ...area, inboxLinkIds: [] };
const current = chatScopeKey(selection);

test('only the verified original focus can continue a saved inbox chat', () => {
  const other = { ...area, inboxLinkIds: ['c'] };
  expect(historyAction(current, { ...area, inboxLinkIds: ['b', 'a'] }, 'Studio', false)).toBe('resume');
  expect(historyAction(current, other, 'Studio', false)).toBe('reattach');
  expect(historyAction(current, selection, null, false)).toBe('read-only');
  expect(historyAction(current, inbox, 'Studio', false)).toBe('reattach');
  expect(historyAction(current, area, undefined, false)).toBe('reattach');
  expect(historyAction(chatScopeKey(inbox), inbox, 'Studio', false)).toBe('resume');
  expect(historyAction(chatScopeKey(area), inbox, 'Studio', false)).toBe('reattach');
  expect(historyAction(current, undefined, undefined, false)).toBe('read-only');
  expect(selection.inboxLinkIds).toEqual(['a', 'b']);
});

test('automatic restore rejects scoped pointers and accepts legacy and current global sessions', () => {
  const global = chatScopeKey();
  expect(historyAction(global, { kind: 'global' }, undefined, true)).toBe('resume');
  expect(historyAction(global, undefined, undefined, true)).toBe('resume');
  expect(historyAction(global, selection, 'Studio', true)).toBe('ignore');
  expect(historyAction(global, area, undefined, true)).toBe('ignore');
  expect(historyAction(global, { kind: 'work', workId: 'work' }, undefined, true)).toBe('ignore');
  expect(historyAction(current, undefined, undefined, true)).toBe('ignore');
});

test('a scope swap flushes only the pending settled turn once with the old id and filings', async () => {
  const saved: unknown[] = [];
  let active = current;
  const first = { id: 'old-chat', scope: selection, messages: ['answer'] };
  const schedule = (delay: number) =>
    scheduleChatSave(
      () => saved.push(first),
      () => active !== current,
      delay,
    );
  const superseded = schedule(0);
  superseded();
  const switched = schedule(600);
  active = chatScopeKey(inbox);
  switched();
  switched();
  expect(saved).toEqual([first]);
  const finished = schedule(0);
  await Bun.sleep(15);
  finished();
  expect(saved).toEqual([first, first]);
});

test('chat history stores bounded filing IDs, verifies them as the owner, and keeps moved mail readable', async () => {
  const user = spyOn(auth, 'requireCurrentUser').mockResolvedValue({
    userId: 'history-owner',
    email: 'me@example.test',
    name: 'Me',
  } as never);
  const limit = spyOn(rate, 'enforceUserRateLimit').mockResolvedValue(undefined as never);
  const read = spyOn(convex, 'convexQuery')
    .mockResolvedValueOnce({
      areaId: 'studio',
      name: 'Studio',
      threads: [
        { account: 'acct', threadId: 'first' },
        { account: 'acct', threadId: 'second' },
      ],
    })
    .mockResolvedValueOnce(null);
  const url = 'https://example.test/api/chats';
  const id = 'chat-inbox-1';
  const messages = [{ id: 'msg', role: 'user', parts: [{ type: 'text', text: 'Deadlines?' }] }];
  const save = (scope: object) =>
    POST(new NextRequest(url, { method: 'POST', body: JSON.stringify({ id, messages, ...scope }) }));
  const load = async () => (await GET(new NextRequest(`${url}?id=${id}&validateInbox=1`))).json();
  try {
    for (const inboxLinkIds of [
      ['a', 'a'],
      [''],
      Array.from({ length: 13 }, (_, i) => String(i)),
      'invalid',
    ]) {
      expect((await save({ scope: { ...area, inboxLinkIds } })).status).toBe(400);
    }
    expect((await save({ scopeKind: 'global', inboxLinkIds: [] })).status).toBe(400);
    // A native save may race a Clerk session change. Reject it before it
    // counts against the new owner's rate limit or writes any history.
    expect((await save({ expectedOwnerId: 'previous-owner', scope: inbox })).status).toBe(409);
    expect(limit).not.toHaveBeenCalled();
    expect(
      (await (await save({ expectedOwnerId: 'history-owner', scope: inbox })).json()).session.scope,
    ).toEqual(inbox);
    expect(
      (await save({ scopeKind: 'area', areaId: 'studio', inboxLinkIds: selection.inboxLinkIds })).status,
    ).toBe(200);
    const restored = await load();
    expect(restored.session.scope).toEqual(selection);
    expect(restored.inboxName).toBe('Studio');
    expect(read.mock.calls[0][1]).toEqual({ userId: 'history-owner', areaId: 'studio', linkIds: ['a', 'b'] });
    const moved = await load();
    expect(moved.inboxName).toBeNull();
    expect(moved.session.messages).toEqual(messages);
    const history = await (await GET(new NextRequest(`${url}?scopeKind=area&areaId=studio`))).json();
    expect(history.sessions[0].scope).toEqual(selection);
    expect(read).toHaveBeenCalledTimes(2);
  } finally {
    read.mockRestore();
    limit.mockRestore();
    user.mockRestore();
  }
});
