import { expect, spyOn, test } from 'bun:test';
import { getFunctionName } from 'convex/server';
import { runWithAiRequestContext } from '../lib/ai/context';
import { liftToolsForAgent } from '../lib/ai/loop';
import * as hosted from '../lib/hosted/convex';
import { areaInbox, mailFollowUps, stopMailFollowUp, watchMailReply } from '../lib/tools/mail-follow-up';

const userId = 'inbox-owner';
const areaId = 'studio';
const accountId = 'personal';
const threadId = 'proofs';
const requirement = 'Confirm the paper stock';
const ctx = { agent: 'user', userId } as const;

test('Area mail keeps the cursor across empty pages and returns bounded thread previews', async () => {
  const signal = new AbortController().signal;
  const query = spyOn(hosted, 'convexQuery')
    .mockResolvedValueOnce({ page: [], isDone: false, continueCursor: 'more' })
    .mockResolvedValueOnce({
      isDone: true,
      continueCursor: 'end',
      page: [
        {
          accountId,
          providerThreadId: threadId,
          linkId: 'filing',
          subject: 'S'.repeat(250),
          fromAddress: 'F'.repeat(190),
          snippet: 'P'.repeat(340),
          lastDate: 123,
          unread: true,
          starred: false,
          needsReply: true,
          linkStatus: 'verified',
          body: 'Never include the body in an inbox preview',
        },
      ],
    });
  try {
    const args = { areaId, query: 'proof', filter: 'needsReply' } as const;
    const first = await areaInbox.handler(args, { ...ctx, abortSignal: signal });
    expect(first).toEqual({ items: [], nextCursor: 'more' });
    const last = await areaInbox.handler(
      { ...args, cursor: first.nextCursor! },
      { ...ctx, abortSignal: signal },
    );
    expect(last).toEqual({
      nextCursor: null,
      items: [
        {
          accountId,
          threadId,
          linkId: 'filing',
          subject: 'S'.repeat(240),
          fromAddress: 'F'.repeat(180),
          snippet: 'P'.repeat(320),
          lastDate: 123,
          unread: true,
          starred: false,
          needsReply: true,
          linkStatus: 'verified',
        },
      ],
    });
    expect(
      query.mock.calls.map(([fn, input, abort]) => [getFunctionName(fn), input, abort === signal]),
    ).toEqual(
      [null, 'more'].map((cursor) => [
        'albatross:areaInbox',
        { ...args, userId, paginationOpts: { numItems: 40, cursor } },
        true,
      ]),
    );
  } finally {
    query.mockRestore();
  }
});

test('the agent creates, lists and stops a follow-up using the verified Area and signed-in owner', async () => {
  const workId = 'watch';
  const saved = { workId, requirement, created: true };
  const waiting = { paused: false, items: [{ workId, requirement, accountId, threadId }] };
  const mutation = spyOn(hosted, 'convexMutation')
    .mockResolvedValueOnce(saved)
    .mockResolvedValueOnce({ stopped: true });
  const matches = { ...waiting, replies: [{ workId: 'answered', accountId, threadId, messageId: 'exact' }] };
  const query = spyOn(hosted, 'convexQuery').mockResolvedValueOnce(waiting).mockResolvedValueOnce(matches);
  try {
    const tools = liftToolsForAgent(undefined, undefined, undefined, {
      inboxFocus: { areaId, name: 'Studio', threads: [{ account: accountId, threadId }] },
    });
    await runWithAiRequestContext({ agent: 'ai', userId }, async () => {
      const watch = await tools.watch_mail_reply.execute({
        accountId,
        threadId,
        requirement,
        userId: 'other',
      });
      expect(watch).toEqual(saved);
      const list = await tools.mail_follow_ups.execute({});
      expect(list).toEqual(waiting);
      expect(await tools.mail_follow_ups.execute({ includeReplies: true })).toEqual(matches);
      expect(await tools.stop_mail_follow_up.execute({ workId: list.items[0].workId })).toEqual({
        stopped: true,
      });
    });
    expect(mutation.mock.calls.map(([fn, input]) => [getFunctionName(fn), input])).toEqual([
      ['albatrossReplies:followUp', { userId, areaId, accountId, threadId, requirement }],
      ['albatrossReplies:stopFollowUp', { userId, areaId, workId }],
    ]);
    expect(query.mock.calls.map(([fn, input]) => [getFunctionName(fn), input])).toEqual([
      ['albatrossReplies:followUps', { userId, areaId }],
      ['albatrossReplies:followUps', { userId, areaId, includeReplies: true }],
    ]);
  } finally {
    query.mockRestore();
    mutation.mockRestore();
  }
});

test('mail tools reject anonymous calls before accessing Convex', async () => {
  const anonymous = { agent: 'user' } as const;
  await expect(areaInbox.handler({ areaId }, anonymous)).rejects.toThrow('Not authenticated');
  await expect(watchMailReply.handler({ accountId, threadId, requirement }, anonymous)).rejects.toThrow(
    'Not authenticated',
  );
  await expect(mailFollowUps.handler({}, anonymous)).rejects.toThrow('Not authenticated');
  await expect(stopMailFollowUp.handler({ workId: 'watch' }, anonymous)).rejects.toThrow('Not authenticated');
});
