import { expect, test } from 'bun:test';
import { liftToolsForAgent } from '../lib/ai/loop';
import { buildSystemPrompt } from '../lib/ai/system-prompt';
import { requestToolGroups } from '../lib/ai/tool-groups';
import { bindInboxTool, InboxContextError, inboxContext } from '../lib/albatross/inbox-context';
import type { convexQuery } from '../lib/hosted/convex';

test('the server resolves selected links and distinguishes a whole inbox from stale references', async () => {
  const ref = { mode: 'inbox', areaId: 'area', linkIds: ['link'] };
  const read = (async (_fn: unknown, args: unknown) => {
    expect(args).toEqual({ userId: 'owner', areaId: 'area', linkIds: ['link'] });
    return { areaId: 'area', name: 'Studio', threads: [{ account: 'account-1', threadId: 't1' }] };
  }) as typeof convexQuery;
  const context = await inboxContext('owner', ref, read);
  expect(context.systemContext).toContain('"account":"account-1","threadId":"t1"');
  expect(context.systemContext).toContain('show_email_preview');
  const empty = (async () => ({ areaId: 'area', name: 'Studio', threads: [] })) as typeof convexQuery;
  expect((await inboxContext('owner', { ...ref, linkIds: [] }, empty)).systemContext).toContain(
    'Start with area_inbox',
  );
  await expect(inboxContext('owner', ref, empty)).rejects.toThrow(InboxContextError);
  await expect(inboxContext('owner', { ...ref, linkIds: Array(13).fill('x') }, read)).rejects.toThrow(
    InboxContextError,
  );
  await expect(inboxContext('owner', { ...ref, accountId: 'injected' }, read)).rejects.toThrow(
    InboxContextError,
  );
});

test('mail watches can be requested outside Area chat', () => {
  for (const text of [
    'Watch for a reply',
    'Notify me when Sam responds',
    'Stop my follow-up',
    'Which replies am I waiting for?',
  ]) {
    expect(requestToolGroups(text)).toContain('mail_follow_up');
  }
});

test('tool execution binds the verified Area and rejects substitutions before any read or watch', () => {
  const focus = { areaId: 'studio', name: 'Studio', threads: [{ account: 'a', threadId: 'one' }] };
  for (const name of ['get_thread', 'read_thread', 'show_email_preview']) {
    expect(bindInboxTool(focus, name, { account: 'b', threadId: 'one' }).ok).toBe(false);
    expect(bindInboxTool(focus, name, focus.threads[0]).ok).toBe(true);
  }
  expect(bindInboxTool(focus, 'area_inbox', { areaId: 'studio' }).ok).toBe(false);
  expect(bindInboxTool({ ...focus, threads: [] }, 'area_inbox', { areaId: 'studio' }).ok).toBe(true);
  expect(bindInboxTool(focus, 'watch_mail_reply', { accountId: 'a', threadId: 'two' }).ok).toBe(false);
  expect(bindInboxTool(focus, 'watch_mail_reply', { accountId: 'a', threadId: 'one' })).toEqual({
    ok: true,
    args: { areaId: 'studio', accountId: 'a', threadId: 'one' },
  });
  expect(bindInboxTool(focus, 'stop_mail_follow_up', { workId: 'id', areaId: 'other' }).ok).toBe(false);
  expect(bindInboxTool(focus, 'mail_follow_ups', {})).toEqual({ ok: true, args: { areaId: 'studio' } });
});

test('the model tool adapter blocks the wrong mailbox before it reaches a mail provider', async () => {
  const tools = liftToolsForAgent(undefined, undefined, undefined, {
    inboxFocus: { areaId: 'area', name: 'Studio', threads: [{ account: 'a', threadId: 'same' }] },
  });
  expect(await tools.read_thread.execute({ account: 'other', threadId: 'same' })).toMatchObject({
    ok: false,
    status: 'outside_inbox',
  });
  expect(
    await tools.watch_mail_reply.execute({ accountId: 'other', threadId: 'same', requirement: 'A reply' }),
  ).toMatchObject({ ok: false, status: 'outside_inbox' });
});

test('system guidance routes a selection directly to the allowed thread tool', () => {
  const prompt = buildSystemPrompt();
  expect(prompt).toContain('For selected mail, use read_thread directly');
  expect(prompt).toContain('For a whole Area inbox, use area_inbox');
});

test('a background approval for one selection cannot run under another', async () => {
  const resolve = (link: string) =>
    inboxContext('owner', { mode: 'inbox', areaId: 'one', linkIds: [link] }, (async () => ({
      areaId: 'one',
      name: 'Test',
      threads: [{ account: 'a', threadId: link }],
    })) as typeof convexQuery);
  const { focus } = await resolve('first');
  const input = { instruction: 'Check terms', selectionKey: focus.selection?.key };
  expect(bindInboxTool(focus, 'albatross_start_work', input).ok).toBe(true);
  expect(bindInboxTool((await resolve('second')).focus, 'albatross_start_work', input).ok).toBe(false);
  expect(bindInboxTool(focus, 'albatross_start_work', {}).ok).toBe(false);
});
