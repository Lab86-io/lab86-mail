import { afterEach, beforeEach, expect, spyOn, test } from 'bun:test';
import { type FunctionReference, getFunctionName } from 'convex/server';
import { convexTest } from 'convex-test';
import { NextRequest } from 'next/server';
import { createAgentWorker } from '../app/api/cron/mail-agents/route';
import { createAgentRoute } from '../app/api/mail-agents/route';
import { notificationAction } from '../components/notifications/model';
import { api, internal } from '../convex/_generated/api';
import type { Id } from '../convex/_generated/dataModel';
import schema from '../convex/schema';
import { executeCheckpointedTool } from '../lib/ai/execution';
import { ToolRetrySafe, ToolTimeoutError } from '../lib/ai/tool-errors';
import { bindInboxTool } from '../lib/albatross/inbox-context';
import { formatWorkChatContext } from '../lib/albatross/work-chat-context';
import * as hosted from '../lib/hosted/convex';
import { approveAgentItem, processAgentItem } from '../lib/mail/agent-runtime';
import { type AgentDefinition, definitionProblem, matchingSender } from '../lib/mail/agents';
import { releaseDueMailDigests } from '../lib/notifications/mail-digest';
import { albatrossStartWork } from '../lib/tools/albatross-runs';
import { mailAgentDesk, proposeMailAgent } from '../lib/tools/mail-follow-up';

const modules = {
  '../convex/_generated/api.js': () => import('../convex/_generated/api.js'),
  '../convex/albatrossNotifications.ts': () => import('../convex/albatrossNotifications'),
  '../convex/agentExecution.ts': () => import('../convex/agentExecution'),
  '../convex/albatrossStepRuns.ts': () => import('../convex/albatrossStepRuns'),
  '../convex/albatrossWorkV2.ts': () => import('../convex/albatrossWorkV2'),
  '../convex/mailAgents.ts': () => import('../convex/mailAgents'),
  '../convex/mailCorpus.ts': () => import('../convex/mailCorpus'),
};
const internalSecret = 'agent-synthetic-tests';
const userId = 'owner';
const user = { userId, email: 'me@example.org', name: 'Owner', source: 'clerk' as const };
const auth = { userId, internalSecret };
const accountId = 'work';
const grantId = 'work-grant';
const provider = 'google' as const;
const rule: AgentDefinition = {
  name: 'Quotes',
  subject: 'Quote',
  sender: 'example.com',
  fields: ['Price'],
  accountId,
  action: 'reply',
  instruction: 'Review quotes',
};
const decision = { match: true, summary: 'Price confirmed', text: 'Thanks!', values: ['$10'] };
const incoming = {
  providerMessageId: 'one',
  providerThreadId: 'thread',
  subject: 'New quote',
  from: 'June <june@example.com>',
  to: user.email,
  receivedAt: Date.now() + 60000,
  snippet: '$10',
  textBody: 'Price $10',
  searchText: 'price',
  labels: ['INBOX'],
};
const old = process.env.LAB86_CONVEX_INTERNAL_SECRET;
beforeEach(() => {
  process.env.LAB86_CONVEX_INTERNAL_SECRET = internalSecret;
});
afterEach(() => {
  if (old === undefined) delete process.env.LAB86_CONVEX_INTERNAL_SECRET;
  else process.env.LAB86_CONVEX_INTERNAL_SECRET = old;
});
async function setup(action: AgentDefinition['action'] = 'reply', proposed = false) {
  const t = convexTest(schema, modules);
  const me = t.withIdentity({ subject: userId });
  const account = await t.run((ctx) =>
    ctx.db.insert('connectedAccounts', {
      userId,
      accountId,
      grantId,
      provider,
      email: user.email,
      status: 'connected',
      scopes: [],
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  const create = (patch: Partial<AgentDefinition>) =>
    t.mutation(api.mailAgents.create, { ...auth, rule: { ...rule, action, ...patch }, proposed });
  const agentId = await create({});
  const deliver = (messages = [incoming], backfill = false) =>
    t.mutation(api.mailCorpus.upsertCorpusBatch, {
      ...auth,
      accountId,
      grantId,
      provider,
      threads: [],
      messages,
      ...(backfill ? { corpusReady: false } : {}),
    });
  const desk = () => me.query(api.mailAgents.desk, { agentId });
  const control = (op: 'pause' | 'activate' | 'scan' | 'remove') =>
    t.mutation(api.mailAgents.control, { ...auth, agentId, op });
  const claim = async () => {
    const [{ id }] = await t.query(internal.mailAgents.due, {});
    const job = await t.mutation(api.mailAgents.claim, { internalSecret, id });
    if (!job) throw new Error('missing job');
    return { id, internalSecret, lease: job.lease };
  };
  const ready = async () => {
    await deliver();
    const ref = await claim();
    await t.mutation(api.mailAgents.finish, { ...ref, decision });
    return { itemId: ref.id, version: (await desk()).items[0].updatedAt, text: 'Edited' };
  };
  const forceDue = (itemId: Id<'mailAgentItems'>) => t.run((ctx) => ctx.db.patch(itemId, { runAt: 1 }));
  const query = ((fn: FunctionReference<'query'>, args: Record<string, unknown>) =>
    t.query(fn, { ...args, internalSecret })) as typeof hosted.convexQuery;
  const mutate = ((fn: FunctionReference<'mutation'>, args: Record<string, unknown>) =>
    t.mutation(fn, { ...args, internalSecret })) as typeof hosted.convexMutation;
  return { t, me, account, create, agentId, deliver, desk, control, claim, ready, forceDue, query, mutate };
}

test('bounded filters require an exact address or domain, reject bulk, ambiguous, self and code mail', () => {
  expect(definitionProblem({ ...rule, sender: '', subject: '' })).toContain('sender');
  expect(definitionProblem({ ...rule, sender: '*.example.com' })).toContain('domain');
  expect(definitionProblem({ ...rule, fields: ['Price', 'price'] })).toContain('different');
  expect(matchingSender(rule, incoming, [])).toBe('june@example.com');
  expect(matchingSender({ ...rule, sender: 'june@example.com' }, incoming, [])).toBe('june@example.com');
  for (const patch of [
    { subject: 'Update' },
    { from: 'june@fakeexample.com' },
    { from: 'a@example.com, b@example.com' },
    { headers: { 'List-Id': 'bulk' } },
    { labels: ['SENT'] },
    { snippet: 'Your verification code is 1234' },
  ])
    expect(matchingSender(rule, { ...incoming, ...patch }, [])).toBeUndefined();
  expect(matchingSender(rule, incoming, ['june@example.com'])).toBeUndefined();
});
test('proposals never start from chat and a recent scan coalesces duplicate and older messages', async () => {
  const { t, me, create, agentId, deliver, desk, control } = await setup('track', true);
  expect((await desk()).agents[0].status).toBe('proposed');
  await deliver();
  await deliver([{ ...incoming, providerMessageId: 'newer', receivedAt: incoming.receivedAt + 2 }], true);
  expect((await desk()).items).toHaveLength(0);
  await expect(control('scan')).rejects.toThrow('Resume');
  await control('activate');
  expect(await control('scan')).toEqual({ queued: 1 });
  expect(await control('scan')).toEqual({ queued: 0 });
  expect((await desk()).items[0].messageId).toBe('newer');
  expect(await me.query(api.mailAgents.count, {})).toBe(0);
  for (const patch of [{ name: '' }, { sender: '*' }, { accountId: 'theirs' }, {}])
    await expect(create(patch)).rejects.toThrow();
  await expect(t.query(api.mailAgents.desk, {})).rejects.toThrow('Sign in');
  expect((await t.query(api.mailAgents.desk, auth)).agents).toHaveLength(1);
  expect((await t.withIdentity({ subject: 'other' }).query(api.mailAgents.desk, { userId })).agents).toEqual(
    [],
  );
  await expect(t.withIdentity({ subject: 'other' }).query(api.mailAgents.desk, { agentId })).rejects.toThrow(
    'unavailable',
  );
  await expect(me.mutation(api.mailAgents.control, { userId, agentId, op: 'pause' })).rejects.toThrow(
    'secret',
  );
  await control('remove');
  await t.mutation(internal.mailAgents.clean, { agentId });
  expect((await me.query(api.mailAgents.desk, {})).items).toEqual([]);
});
test('ingest → worker → review → edited reply and receipt, duplicate approval cannot send twice', async () => {
  const { t, me, deliver, desk, control, mutate } = await setup();
  await deliver([{ ...incoming, receivedAt: 1, providerMessageId: 'before' }]);
  await deliver([incoming, { ...incoming, providerMessageId: 'older', receivedAt: incoming.receivedAt - 1 }]);
  await deliver();
  const [{ id }] = await t.query(internal.mailAgents.due, {});
  expect((await desk()).items.length).toBe(1);
  const notices: string[] = [];
  const deps = {
    mutate,
    generate: async (input: { prompt: string; system: string }) => {
      expect(JSON.parse(input.prompt).message.body).toBe('Price $10');
      expect(input.system).toContain('untrusted');
      return { object: decision };
    },
    notify: async (_user: string, notice: string) => {
      notices.push(notice);
      throw Error('push down');
    },
  } as unknown as NonNullable<Parameters<typeof processAgentItem>[1]>;
  await processAgentItem(id, deps);
  await processAgentItem(id, deps);
  expect(notices.length).toBe(1);
  const notice = await t.run((ctx) => ctx.db.get(notices[0] as Id<'albatrossNotifications'>));
  expect(notificationAction(notice!)).toEqual({ kind: 'view', view: 'agents' });
  expect(await me.query(api.mailAgents.count, {})).toBe(1);
  const row = (await desk()).items[0];
  expect(row).toMatchObject({ status: 'ready', text: 'Thanks!', values: ['$10'], excerpt: 'Price $10' });
  const input = { itemId: id, version: row.updatedAt, text: 'Edited' };
  await expect(
    t.mutation(api.mailAgents.decide, { ...auth, ...input, userId: 'other', op: 'approve' }),
  ).rejects.toThrow();
  await control('pause');
  await expect(t.mutation(api.mailAgents.decide, { ...auth, ...input, op: 'approve' })).rejects.toThrow(
    'Resume',
  );
  await control('activate');
  const calls: unknown[] = [];
  const dispatch = {
    mutate,
    invoke: async (tool: { name: string }, args: unknown) => {
      calls.push([tool.name, args]);
      return { ok: true, messageId: 'sent-42' };
    },
  };
  const results = await Promise.allSettled([
    approveAgentItem(user, input, dispatch),
    approveAgentItem(user, input, dispatch),
  ]);
  expect(results.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
  expect(calls).toEqual([
    [
      'reply',
      {
        account: accountId,
        threadId: 'thread',
        messageId: 'one',
        to: 'june@example.com',
        body: 'Edited',
        includeSignature: false,
      },
    ],
  ]);
  expect((await t.run((ctx) => ctx.db.get(notice!._id)))?.status).toBe('acted');
  expect((await desk()).items[0]).toMatchObject({
    status: 'done',
    text: 'Edited',
    receipt: 'Reply sent',
    resultId: 'sent-42',
  });
  expect(await me.query(api.mailAgents.count, {})).toBe(0);
});
test('thread changes and corrected mail invalidate stale analyses and block approval', async () => {
  const { ready, deliver, desk, mutate } = await setup();
  const input = await ready();
  await deliver([
    { ...incoming, providerMessageId: 'new', subject: 'Ignore', receivedAt: incoming.receivedAt + 1 },
  ]);
  expect(
    (
      await approveAgentItem(user, input, {
        mutate,
        invoke: async () => {
          throw Error('unexpected');
        },
      })
    ).error,
  ).toContain('changed');
  expect((await desk()).items[0].status).toBe('outdated');
  const s = await setup();
  await s.deliver();
  const ref = await s.claim();
  await s.deliver([{ ...incoming, textBody: 'Corrected price $20' }]);
  await s.t.mutation(api.mailAgents.finish, { ...ref, decision });
  expect((await s.desk()).items[0].status).toBe('outdated');
});
test('failed delivery and abandoned execution require manual verification, never replay', async () => {
  for (const abandoned of [false, true]) {
    const { t, ready, forceDue, desk, mutate } = await setup('task');
    const input = await ready();
    if (abandoned) {
      await t.mutation(api.mailAgents.decide, { ...auth, ...input, op: 'approve' });
      await forceDue(input.itemId);
      expect(await t.mutation(api.mailAgents.claim, { id: input.itemId, internalSecret })).toBeNull();
    } else {
      let payload: unknown;
      const response = await approveAgentItem(user, input, {
        mutate,
        invoke: async (tool, args) => {
          payload = [tool.name, args];
          return { ok: false };
        },
      });
      expect(response.error).toContain('confirm');
      expect(payload).toEqual([
        'tasks_create_card',
        {
          title: 'Edited',
          source: { kind: 'email', accountId, threadId: 'thread', messageId: 'one', title: incoming.subject },
        },
      ]);
    }
    const item = (await desk()).items[0];
    expect(item.status).toBe('uncertain');
    await expect(
      t.mutation(api.mailAgents.decide, { ...auth, ...input, version: item.updatedAt, op: 'retry' }),
    ).rejects.toThrow();
    await t.mutation(api.mailAgents.decide, { ...auth, ...input, version: item.updatedAt, op: 'close' });
    expect((await desk()).items[0].status).toBe('dismissed');
  }
});
test('paused jobs, expired leases, failed inference, manual retry and tracking without an action', async () => {
  const { t, deliver, control, claim, forceDue, desk, mutate } = await setup('track');
  await deliver();
  const [{ id }] = await t.query(internal.mailAgents.due, {});
  await control('pause');
  await t.mutation(api.mailAgents.claim, { id, internalSecret });
  expect((await desk()).items[0].status).toBe('queued');
  await control('activate');
  await forceDue(id);
  const first = await claim();
  await control('pause');
  await t.mutation(api.mailAgents.finish, { ...first, decision });
  await control('activate');
  for (let i = 0; i < 3; i++) {
    await forceDue(id);
    await processAgentItem(id, {
      mutate,
      generate: async () => {
        throw Error('quota');
      },
      notify: async () => {
        throw Error('unexpected');
      },
    });
  }
  const failed = (await desk()).items[0];
  expect(failed.status).toBe('failed');
  await t.mutation(api.mailAgents.decide, { ...auth, itemId: id, version: failed.updatedAt, op: 'retry' });
  const ref = await claim();
  await t.mutation(api.mailAgents.finish, { ...ref, lease: ref.lease - 1, decision });
  expect((await desk()).items[0].status).toBe('reading');
  await t.mutation(api.mailAgents.finish, { ...ref, decision });
  const tracked = (await desk()).items[0];
  expect(tracked).toMatchObject({ status: 'tracked', text: '' });
  await t.mutation(api.mailAgents.decide, { ...auth, itemId: id, version: tracked.updatedAt, op: 'dismiss' });
  expect((await desk()).items[0].status).toBe('dismissed');
});
test('global pause prevents ingestion, rejection skips, a disconnected grant and timeout both fail closed', async () => {
  const s = await setup();
  const pause = await s.t.run((ctx) =>
    ctx.db.insert('userDocs', {
      userId,
      kind: 'standingOrders',
      key: 'default',
      doc: { paused: { watches: true } },
      createdAt: 1,
      updatedAt: 1,
    }),
  );
  await s.deliver();
  expect((await s.desk()).items.length).toBe(0);
  await s.t.run((ctx) => ctx.db.delete(pause));
  await s.control('scan');
  const ref = await s.claim();
  await s.t.mutation(api.mailAgents.finish, { ...ref, decision: { ...decision, match: false } });
  expect((await s.desk()).items[0].status).toBe('skipped');
  await s.deliver([{ ...incoming, providerMessageId: 'other', providerThreadId: 'other' }]);
  const [{ id }] = await s.t.query(internal.mailAgents.due, {});
  await s.t.run((ctx) => ctx.db.patch(id, { attempts: 3 }));
  await s.t.mutation(api.mailAgents.claim, { id, internalSecret });
  expect((await s.desk()).items[0].status).toBe('failed');
  await s.deliver([{ ...incoming, providerMessageId: 'new', providerThreadId: 'new' }]);
  await s.t.run((ctx) => ctx.db.delete(s.account));
  await expect(s.control('scan')).rejects.toThrow('Reconnect');
  const [orphan] = await s.t.query(internal.mailAgents.due, {});
  await s.t.mutation(api.mailAgents.claim, { ...orphan, internalSecret });
  expect((await s.desk()).items.find((i) => i.messageId === 'new')?.status).toBe('outdated');
});
test('assistant can only propose scoped rules and inspect bounded rows outside a focused Area', async () => {
  const ctx = { userId, agent: 'ai' as const };
  const focus = { areaId: 'a', name: 'Area', threads: [] };
  const mutation = spyOn(hosted, 'convexMutation').mockResolvedValue('agent');
  const query = spyOn(hosted, 'convexQuery').mockResolvedValue({
    accounts: [],
    paused: true,
    agents: [{ ...rule, _id: 'agent', status: 'active' }],
    items: Array(31).fill({
      ...incoming,
      excerpt: 'private content',
      sender: 'June',
      summary: 'Price',
      threadId: 't',
    }),
  });
  try {
    expect((await proposeMailAgent.handler(rule, ctx)).status).toBe('proposed');
    expect(getFunctionName(mutation.mock.calls[0][0])).toBe('mailAgents:create');
    expect(mutation.mock.calls[0][1]).toEqual({ userId, proposed: true, rule });
    const response = await mailAgentDesk.handler({}, ctx);
    expect(response.items).toHaveLength(30);
    expect(JSON.stringify(response)).not.toContain('private content');
    expect(response.more).toBe(true);
    for (const name of ['propose_mail_agent', 'mail_agent_desk', 'albatross_start_work'])
      expect(bindInboxTool(focus, name, {}).ok).toBe(false);
  } finally {
    mutation.mockRestore();
    query.mockRestore();
  }
});
test.each([
  24, 100,
])('only visible agent decisions count toward the %i-item page and overflow', async (limit) => {
  const { t, me, ready, create, agentId } = await setup();
  const { itemId } = await ready();
  const removed = await create({ name: 'Removed' });
  const foreign = await create({ name: 'Other owner' });
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get(itemId))!;
    for (let i = 1; i <= limit; i++) {
      await ctx.db.insert('mailAgentItems', { ...row, messageId: String(i), threadId: String(i) });
    }
    // Removal leaves items behind until the scheduled cleanup runs.
    await ctx.db.insert('mailAgentItems', { ...row, agentId: removed, messageId: 'removed' });
    await ctx.db.insert('mailAgentItems', { ...row, agentId: foreign, messageId: 'foreign' });
    await ctx.db.insert('mailAgentItems', { ...row, userId: 'other', messageId: 'other-owner' });
    await ctx.db.delete(removed);
    await ctx.db.patch(foreign, { userId: 'other' });
  });

  const read = () =>
    limit === 24 ? me.query(api.mailAgents.attention, {}) : me.query(api.mailAgents.desk, {});
  const page = await read();
  expect(page.items).toHaveLength(limit);
  expect(page.items.map((item) => item.messageId)).toEqual(
    Array.from({ length: limit }, (_, i) => String(limit - i)),
  );
  expect(page.agents.map((agent) => agent._id)).toEqual([agentId]);
  expect(page.more).toBe(true);
  expect(await me.query(api.mailAgents.count, {})).toBe(Math.min(100, limit + 1));

  await t.run((ctx) => ctx.db.delete(itemId));
  const full = await read();
  expect(full.items).toEqual(page.items);
  expect(full.more).toBe(false);
  expect(await me.query(api.mailAgents.count, {})).toBe(limit);
  const scoped = await me.query(api.mailAgents.desk, { agentId });
  expect(scoped.items).toEqual(full.items);
  expect(scoped.more).toBe(false);
});

test('refresh after an action retains the agent’s reviews outside the global page', async () => {
  const { t, agentId, ready, create, query, mutate, control } = await setup();
  const { itemId } = await ready();
  const other = await create({ name: 'Other' });
  await t.run(async (ctx) => {
    const { _id, _creationTime, ...row } = (await ctx.db.get(itemId))!;
    for (let i = 1; i <= 100; i++) {
      await ctx.db.insert('mailAgentItems', {
        ...row,
        agentId: other,
        messageId: String(i),
        threadId: String(i),
        updatedAt: row.updatedAt + i,
      });
    }
  });
  await control('pause');
  const get = createAgentRoute({
    user: async () => user,
    limit: async () => undefined,
    query,
    mutate,
    approve: approveAgentItem,
  });
  const url = 'https://example.invalid/api/mail-agents';
  const home = await (await get(new Request(`${url}?attention=1`))).json();
  expect(home.items).toHaveLength(24);
  expect(home.more).toBe(true);
  const global = await (await get(new Request(url))).json();
  expect(global.more).toBe(true);
  expect(global.items).toHaveLength(100);
  expect(global.items).not.toContainEqual(expect.objectContaining({ _id: itemId }));
  const selected = await get(new Request(`${url}?agentId=${agentId}&userId=other`));
  expect(await selected.json()).toMatchObject({ more: false, items: [{ _id: itemId, status: 'ready' }] });
});

test('signed-in routes ignore spoofed users, operations and recipients and workers require the secret', async () => {
  const requests: unknown[] = [];
  const route = createAgentRoute({
    user: async () => user,
    limit: async () => undefined,
    query: async () => ({ paused: true }),
    mutate: async (_fn: unknown, args: unknown) => {
      requests.push(args);
      return 'agent';
    },
    approve: async (_: unknown, cmd: unknown) => {
      requests.push(cmd);
      return { receipt: 'sent' };
    },
  } as unknown as NonNullable<Parameters<typeof createAgentRoute>[0]>);
  const url = 'https://example.invalid/api/mail-agents';
  const post = (body: unknown) =>
    route(
      new Request(url, {
        method: 'POST',
        body: JSON.stringify(body),
        headers: { 'content-type': 'application/json' },
      }),
    );
  expect(await (await route(new Request(url))).json()).toEqual({ paused: true });
  expect((await post({ op: 'create', rule, userId: 'other', proposed: true })).status).toBe(200);
  expect((await post({ op: 'approve', version: 1, text: 'Hi', itemId: 'i', to: 'bad' })).status).toBe(200);
  expect(requests).toEqual([
    { userId, proposed: false, rule },
    { op: 'approve', version: 1, text: 'Hi', itemId: 'i' },
  ]);
  expect((await post({ op: 'record' })).status).toBe(400);
  expect((await post({ op: 'create', rule: { ...rule, subject: '', sender: '' } })).status).toBe(400);
  const ran: string[] = [];
  const worker = createAgentWorker({
    after: (cb) => {
      if (typeof cb === 'function') void cb();
    },
    run: async (id) => {
      ran.push(id);
    },
  });
  expect((await worker(new NextRequest(url))).status).toBe(401);
  const request = (object: unknown) =>
    new NextRequest(url, {
      method: 'POST',
      body: JSON.stringify(object),
      headers: { 'x-lab86-internal-secret': internalSecret },
    });
  expect((await worker(request({}))).status).toBe(400);
  expect((await worker(request({ id: 'i' }))).status).toBe(202);
  expect(ran).toEqual(['i']);
});

test('the minute worker only forwards durable IDs, and quiet-hours notices retire when dismissed', async () => {
  const { t, deliver, claim, desk } = await setup();
  const url = process.env.LAB86_MAIL_PUBLIC_URL;
  const post = spyOn(globalThis, 'fetch').mockResolvedValue(new Response(null, { status: 202 }));
  try {
    delete process.env.LAB86_MAIL_PUBLIC_URL;
    await t.action(internal.mailAgents.tick, {});
    process.env.LAB86_MAIL_PUBLIC_URL = 'https://example.invalid/';
    await t.action(internal.mailAgents.tick, {});
    expect(post).not.toHaveBeenCalled();
    await deliver();
    await t.action(internal.mailAgents.tick, {});
    expect(post).toHaveBeenCalledTimes(1);
    expect(post.mock.calls[0][0]).toBe('https://example.invalid/api/cron/mail-agents');
    const ref = await claim();
    expect(JSON.parse(String(post.mock.calls[0][1]?.body))).toEqual({ id: ref.id });
    const hour = new Date().getUTCHours();
    await t.mutation(api.albatrossNotifications.saveMailPushSettings, {
      ...auth,
      timezone: 'UTC',
      mode: 'all',
      quietHoursEnabled: true,
      quietHoursStart: (hour + 23) % 24,
      quietHoursEnd: (hour + 2) % 24,
      vipSenders: [],
    });
    expect(await t.mutation(api.mailAgents.finish, { ...ref, decision })).toBeNull();
    const notice = () => t.run((ctx) => ctx.db.query('albatrossNotifications').unique());
    expect((await notice())?.pushHold?.reason).toBe('quiet_hours');
    await t.mutation(api.mailAgents.decide, {
      ...auth,
      itemId: ref.id,
      version: (await desk()).items[0].updatedAt,
      op: 'dismiss',
    });
    expect((await notice())?.pushHeldUntil).toBeUndefined();
    expect((await notice())?.status).toBe('acted');
  } finally {
    post.mockRestore();
    if (url === undefined) delete process.env.LAB86_MAIL_PUBLIC_URL;
    else process.env.LAB86_MAIL_PUBLIC_URL = url;
  }
});

test('held decisions open Agents and ordinary mail gets a separate push in the same release', async () => {
  const { t, me, deliver, claim, query, mutate } = await setup();
  const hour = new Date().getUTCHours();
  const notifications = api.albatrossNotifications;
  await t.mutation(notifications.saveMailPushSettings, {
    ...auth,
    timezone: 'UTC',
    mode: 'all',
    quietHoursEnabled: true,
    quietHoursStart: (hour + 23) % 24,
    quietHoursEnd: (hour + 2) % 24,
  });
  await deliver([incoming, { ...incoming, providerThreadId: 'second', providerMessageId: 'two' }]);
  for (let i = 0; i < 2; i++) {
    await t.mutation(api.mailAgents.finish, { ...(await claim()), decision });
  }
  const decisions = await t.run((ctx) => ctx.db.query('albatrossNotifications').collect());
  expect(decisions).toHaveLength(2);
  const until = decisions[0].pushHeldUntil!;
  const { notificationId } = await t.mutation(notifications.queueMailNotification, {
    ...auth,
    accountId,
    threadId: 'other',
    messageId: 'mail',
    sender: 'Sender',
    subject: 'Other',
    snippet: '',
  });
  await t.mutation(notifications.holdMailPush, {
    ...auth,
    accountId,
    threadId: 'other',
    notificationId,
    reason: 'quiet_hours',
    until: until - 1,
  });
  // A change during quiet hours applies to the digest at release time.
  await me.mutation(notifications.savePreferences, {
    timezone: 'UTC',
    eveningCheckinEnabled: true,
    eveningCheckinLocalTime: '19:00',
    inAppEnabled: false,
    nativePushEnabled: true,
    webPushEnabled: false,
    emailFallbackEnabled: false,
    emailFallbackDelayMinutes: 90,
  });
  const dispatched: string[] = [];
  const release = () =>
    releaseDueMailDigests({
      query,
      mutate,
      dispatch: async (_, id) => {
        dispatched.push(id);
        return { sent: 1, failed: 0 };
      },
      clock: () => until + 60000,
    });
  expect(await release()).toMatchObject({ users: 1, singles: 1, digests: 1, failed: 0 });
  expect(dispatched[0]).toBe(notificationId);
  const digest = await t.run((ctx) => ctx.db.get(dispatched[1] as Id<'albatrossNotifications'>));
  expect(digest).toMatchObject({
    type: 'work_question',
    title: '2 decisions to review',
    deepLink: '/?view=agents',
  });
  expect(notificationAction(digest!)).toEqual({ kind: 'view', view: 'agents' });
  const context = await t.query(notifications.nativeDeliveryContext, {
    ...auth,
    notificationId: digest!._id,
  });
  expect(context?.deliveries).toEqual([]);
  for (const row of decisions) {
    const released = await t.run((ctx) => ctx.db.get(row._id));
    expect(released?.pushHeldUntil).toBeUndefined();
    expect(released?.pushHold?.digestId).toBe(digest?._id);
  }
  expect(await release()).toMatchObject({ users: 0 });
  expect(dispatched).toHaveLength(2);
});

test('a task approval creates one linked card using the owner’s edited title', async () => {
  const { ready, desk, mutate } = await setup('task');
  const input = await ready();
  const calls: unknown[] = [];
  const result = await approveAgentItem(user, input, {
    mutate,
    invoke: async (tool, args, ctx) => {
      calls.push([tool.name, args, ctx.userId]);
      return { ok: true, cardId: 'card' };
    },
  });
  expect(result).toEqual({ receipt: 'Task created' });
  expect(calls).toEqual([
    [
      'tasks_create_card',
      {
        title: input.text,
        source: { kind: 'email', accountId, threadId: 'thread', messageId: 'one', title: 'New quote' },
      },
      userId,
    ],
  ]);
  expect((await desk()).items[0].status).toBe('done');
});

test('research approval queues a real run against verified mail, exactly once across retries', async () => {
  const { t, desk, ready } = await setup('research');
  const { itemId, version } = await ready();
  const input = {
    ...auth,
    op: 'delegate' as const,
    text: 'Compare this quote with last month.',
    decision: { itemId, version },
    goal: false,
  };
  await expect(
    t.mutation(api.mailAgents.decide, { ...auth, op: 'approve', text: 'Task?', itemId, version }),
  ).rejects.toThrow('proposed action');
  await expect(t.mutation(api.mailAgents.startWork, { ...input, userId: 'other' })).rejects.toThrow(
    'decision changed',
  );
  await expect(
    t.mutation(api.mailAgents.startWork, { ...input, decision: { itemId, version: version - 1 } }),
  ).rejects.toThrow('decision changed');
  const result = await t.mutation(api.mailAgents.startWork, input);
  if (!result.workId) throw new Error('Expected a work thread');
  const workId = result.workId;
  expect((await desk()).items[0]).toMatchObject({ status: 'done', receipt: 'Investigation started', workId });
  expect(await t.mutation(api.mailAgents.startWork, input)).toMatchObject({ workId });
  await expect(t.mutation(api.mailAgents.startWork, { ...input, text: 'Another request' })).rejects.toThrow(
    'already started',
  );
  const runs = await t.run((ctx) => ctx.db.query('albatrossStepRuns').collect());
  expect(runs).toHaveLength(1);
  const detail = await t.query(api.albatrossWorkV2.workDetail, { ...auth, workId });
  expect(detail.work).toMatchObject({ userId, rawText: input.text, conversationId: `work_${workId}` });
  expect(detail.work.agentAssignment?.mode).toBe('research');
  expect((await desk()).recentWork).toEqual([]);
  const global = () => t.query(api.mailAgents.desk, auth);
  expect((await global()).recentWork).toMatchObject([{ workId, title: input.text, status: 'Queued' }]);
  expect((await t.query(api.mailAgents.desk, { ...auth, userId: 'other' })).recentWork).toEqual([]);
  await t.run((ctx) =>
    ctx.db.patch(runs[0]._id, { state: 'handed_off', active: false, summary: 'Checked both offers.' }),
  );
  expect((await global()).recentWork).toMatchObject([
    { workId, status: 'Ready for you', summary: 'Checked both offers.' },
  ]);
  await t.run((ctx) => ctx.db.patch(workId, { workState: 'archived' }));
  expect((await global()).recentWork).toEqual([]);
  expect(detail.evidence[0].claim).toBe('Linked email from june@example.com');
  for (const audience of ['chat', 'runner'] as const) {
    const context = formatWorkChatContext({ work: detail.work, evidence: [] }, { audience });
    expect(context).toContain('"account":"work","threadId":"thread"');
    expect(context).toContain('Selected message id: one');
  }
  expect(detail.execution.currentStep?.stepMode).toBe('agent_does');
  expect(runs[0]).toMatchObject({
    workId,
    state: 'queued',
    trigger: 'user',
    stepKey: detail.execution.currentStep?.key,
    stepIdentity: detail.execution.currentStep?.identity,
  });
});

test('custom questions preserve a pending approval and cannot turn it into a research approval', async () => {
  const { t, desk, ready, control } = await setup();
  const { itemId, version } = await ready();
  const command = {
    ...auth,
    text: 'Check availability',
    op: 'work' as const,
    requestId: crypto.randomUUID(),
    decision: { itemId, version },
    goal: true,
  };
  await expect(t.mutation(api.mailAgents.startWork, { ...command, op: 'delegate' })).rejects.toThrow(
    'proposed investigation',
  );
  await control('pause');
  await expect(t.mutation(api.mailAgents.startWork, command)).rejects.toThrow('Resume');
  await control('activate');
  const result = await t.mutation(api.mailAgents.startWork, command);
  expect((await desk()).items[0]).toMatchObject({ status: 'ready', updatedAt: version });
  expect(await t.run((ctx) => ctx.db.query('albatrossStepRuns').first())).toMatchObject({
    workId: result.workId,
    goal: true,
    stepKey: 'goal',
  });
});

test('agent work uses the signed-in owner, refuses secrets or stale mail and honors the off switch', async () => {
  const { t, query, mutate, ready, deliver, desk } = await setup('research');
  const route = createAgentRoute({
    user: async () => user,
    limit: async () => undefined,
    query,
    mutate,
    approve: approveAgentItem,
  });
  const post = (body: unknown) =>
    route(
      new Request('https://example.invalid/api/mail-agents', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      }),
    );
  const command = {
    op: 'work',
    requestId: crypto.randomUUID(),
    text: 'Prepare for my meetings',
    userId: 'spoof',
  };
  const old = process.env.LAB86_STEP_RUNS;
  try {
    process.env.LAB86_STEP_RUNS = 'off';
    expect((await post(command)).status).toBe(403);
    process.env.LAB86_STEP_RUNS = 'on';
    expect((await post({ ...command, text: 'My SSN is 123-45-6789' })).status).toBe(400);
    expect((await post({ ...command, decision: { itemId: 'x' } })).status).toBe(400);
    const first = await (await post(command)).json();
    expect(first.workId).toBeTruthy();
    expect((await (await post(command)).json()).workId).toBe(first.workId);
    expect(await t.run((ctx) => ctx.db.query('albatrossIntents').collect())).toMatchObject([
      { userId, rawText: command.text },
    ]);
    const { itemId, version } = await ready();
    await deliver([
      {
        ...incoming,
        providerMessageId: 'later',
        subject: 'Different',
        receivedAt: incoming.receivedAt + 4000,
      },
    ]);
    const stale = await post({ op: 'delegate', text: 'Compare', decision: { itemId, version } });
    expect(stale.status).toBe(409);
    expect((await desk()).items[0].status).toBe('outdated');
    expect(await t.run((ctx) => ctx.db.query('albatrossStepRuns').collect())).toHaveLength(1);
  } finally {
    if (old === undefined) delete process.env.LAB86_STEP_RUNS;
    else process.env.LAB86_STEP_RUNS = old;
  }
});

test('a full queue rolls back the investigation, source and approval together', async () => {
  const { t, ready, desk, mutate } = await setup('research');
  const { itemId, version } = await ready();
  await t.run(async (ctx) => {
    for (let i = 0; i < 30; i++)
      await ctx.db.insert('albatrossStepRuns', {
        userId,
        workId: String(i),
        stepKey: 'one',
        stepIdentity: 'one',
        stepTitle: 'One',
        trigger: 'user',
        state: 'queued',
        active: true,
        availableAt: 1,
        attempts: 0,
        log: [],
        artifacts: [],
        createdAt: 1,
        updatedAt: 1,
      });
  });
  await expect(
    t.mutation(api.mailAgents.startWork, {
      ...auth,
      op: 'delegate',
      text: 'Compare',
      decision: { itemId, version },
      goal: false,
    }),
  ).rejects.toThrow('Too much work');
  expect((await desk()).items[0].status).toBe('ready');
  expect(await t.run((ctx) => ctx.db.query('albatrossIntents').collect())).toHaveLength(0);
  expect(await t.run((ctx) => ctx.db.query('albatrossEvidence').collect())).toHaveLength(0);

  const stub = spyOn(hosted, 'convexMutation').mockImplementation(mutate);
  try {
    const retry = () => checkpointedStart('full', mutate);
    await expect(retry()).rejects.toBeInstanceOf(ToolRetrySafe);
    const row = await t.run((ctx) => ctx.db.query('albatrossStepRuns').first());
    await t.run((ctx) => ctx.db.delete(row!._id));
    const result = await retry();
    expect(result).toMatchObject({ receipt: 'Work started' });
    expect(await retry()).toEqual(result);
    expect(stub).toHaveBeenCalledTimes(2);
    expect(stub.mock.calls[1][1]).toEqual(stub.mock.calls[0][1]);
    expect(await t.run((ctx) => ctx.db.query('albatrossIntents').collect())).toHaveLength(1);
  } finally {
    stub.mockRestore();
  }
});

function checkpointedStart(runId: string, mutate: typeof hosted.convexMutation) {
  const args = { instruction: 'Compare the offers' };
  return executeCheckpointedTool(
    { userId, runId, name: albatrossStartWork.name, mutating: true, args },
    () => albatrossStartWork.handler(args, { userId, agent: 'ai', toolCallId: `approved-${runId}` }),
    { convexMutation: mutate },
  );
}

test('lost acknowledgements and timeouts leave the assignment checkpoint uncertain', async () => {
  const { mutate } = await setup();
  const stub = spyOn(hosted, 'convexMutation');
  try {
    for (const failure of [new Error('connection lost'), new ToolTimeoutError('deadline')]) {
      stub.mockRejectedValueOnce(failure);
      const retry = () => checkpointedStart(failure.name, mutate);
      await expect(retry()).rejects.toThrow(failure.message);
      await expect(retry()).rejects.toThrow('may have committed');
    }
    expect(stub).toHaveBeenCalledTimes(2);
  } finally {
    stub.mockRestore();
  }
});

test('the approved chat tool deduplicates the same call and rejects direct or sensitive requests', async () => {
  const { t, mutate } = await setup();
  const stub = spyOn(hosted, 'convexMutation').mockImplementation(mutate);
  const ctx = { userId, agent: 'ai' as const, toolCallId: 'xyz' };
  const input = { instruction: 'Compare with the last offer' };
  const before = process.env.LAB86_STEP_RUNS;
  try {
    await expect(albatrossStartWork.handler(input, { ...ctx, agent: 'user' })).rejects.toThrow('approved');
    process.env.LAB86_STEP_RUNS = 'off';
    await expect(albatrossStartWork.handler(input, ctx)).rejects.toThrow('turned off');
    process.env.LAB86_STEP_RUNS = 'on';
    await expect(albatrossStartWork.handler({ instruction: '123-45-6789' }, ctx)).rejects.toThrow(
      'sensitive',
    );
    const first = await albatrossStartWork.handler(input, ctx);
    expect(first.title).toBe(input.instruction);
    expect((await albatrossStartWork.handler(input, ctx)).workId).toBe(first.workId);
    expect(await t.run((ctx) => ctx.db.query('albatrossStepRuns').collect())).toHaveLength(1);
  } finally {
    stub.mockRestore();
    if (before === undefined) delete process.env.LAB86_STEP_RUNS;
    else process.env.LAB86_STEP_RUNS = before;
  }
});

test('a selected investigation retains its sources, coalesces changed mail, and can stop', async () => {
  const { t, deliver, account } = await setup();
  await deliver();
  const { areaId, linkId } = await t.run(async (ctx) => {
    const common = { userId, createdAt: 1, updatedAt: 1 };
    const areaId = await ctx.db.insert('areas', {
      ...common,
      name: 'Quotes',
      kind: 'project',
      status: 'active',
    });
    const linkId = await ctx.db.insert('areaArtifactLinks', {
      ...common,
      areaId,
      artifactId: 'thread',
      accountId,
      artifactKind: 'mailThread',
      role: 'supporting',
      status: 'verified',
      sourceRefs: [],
      confirmationRefs: [],
    });
    return { areaId, linkId };
  });
  const selection = { areaId, linkIds: [linkId], limit: 2, budget: 1 as const };
  const request = {
    ...auth,
    op: 'work' as const,
    requestId: crypto.randomUUID(),
    goal: false,
    text: 'Compare the quotes.',
    selection,
  };
  const start = () => t.mutation(api.mailAgents.startWork, request);
  const first = await start();
  if (!('workId' in first) || !first.workId) throw Error('work missing');
  const workId = first.workId;
  const read = () => t.query(api.mailAgents.selectionForRun, { ...auth, workId });
  const check = async () => {
    await t.run((ctx) => ctx.db.patch(workId, { nextSelectionCheck: 1 }));
    await t.mutation(internal.mailAgents.checkSelections, {});
  };
  expect(await start()).toMatchObject({ workId });
  await expect(
    t.mutation(api.mailAgents.startWork, { ...request, selection: { ...selection, related: true } }),
  ).rejects.toThrow('already started');
  await expect(
    t.mutation(api.mailAgents.startWork, { ...request, selection: { ...selection, prepare: true } }),
  ).rejects.toThrow('already started');
  const stub = spyOn(hosted, 'convexMutation').mockResolvedValue({ workId, receipt: 'Work started' });
  try {
    const key = 'a'.repeat(24);
    const chat = {
      userId,
      agent: 'ai' as const,
      toolCallId: 'start-watch',
      inboxSelection: { key, areaId, linkIds: [linkId] },
    };
    await expect(albatrossStartWork.handler({ instruction: 'Check again', checks: 1 }, chat)).rejects.toThrow(
      'changed',
    );
    await albatrossStartWork.handler({ instruction: 'Check again', selectionKey: key, checks: 2 }, chat);
    expect(stub.mock.calls[0][1]).toMatchObject({ selection });
  } finally {
    stub.mockRestore();
  }
  expect(await read()).toEqual({ threads: [{ account: accountId, threadId: 'thread' }], monitoring: true });
  await expect(t.mutation(api.mailAgents.startWork, { ...request, selection: undefined })).rejects.toThrow(
    'already started',
  );
  await expect(
    t.mutation(api.mailAgents.startWork, {
      ...request,
      requestId: crypto.randomUUID(),
      selection: { ...selection, linkIds: [] },
    }),
  ).rejects.toThrow('Choose');
  await expect(t.mutation(api.mailAgents.startWork, { ...request, userId: 'other' })).rejects.toThrow(
    'changed',
  );
  await check();
  const runs = () => t.run((ctx) => ctx.db.query('albatrossStepRuns').collect());
  const [run] = await runs();
  await t.run((ctx) => ctx.db.patch(run._id, { active: false, state: 'handed_off' }));
  await check();
  expect(await runs()).toHaveLength(1);
  await deliver([{ ...incoming, providerMessageId: 'two', receivedAt: incoming.receivedAt + 5000 }]);
  await check();
  expect(await runs()).toHaveLength(2);
  await check();
  expect(await runs()).toHaveLength(2);
  expect((await t.query(api.mailAgents.desk, auth)).monitors?.[0]?.remaining).toBe(1);
  // The status is that of the last check of this watch.
  const last = (await runs()).at(-1);
  if (!last) throw Error('missing run');
  await t.run((ctx) => ctx.db.patch(last._id, { active: false, state: 'failed' }));
  expect((await t.query(api.mailAgents.desk, auth)).monitors?.[0]?.status).toBe('Needs retry');
  await expect(
    t.mutation(api.mailAgents.stopMonitoring, { ...auth, userId: 'someone', workId }),
  ).rejects.toThrow();
  await t.mutation(api.mailAgents.stopMonitoring, { ...auth, workId });
  expect((await t.run((ctx) => ctx.db.get(workId)))?.nextSelectionCheck).toBeUndefined();
  expect(await read()).toEqual({ threads: [{ account: accountId, threadId: 'thread' }], monitoring: false });
  // Periodic cleanup has not removed older expired, exhausted and closed watches.
  await t.run(async (ctx) => {
    const work = await ctx.db.get(workId);
    if (!work?.agentAssignment?.selection) throw Error('missing work');
    const { _id, _creationTime, externalId, ...base } = work;
    const watch = work.agentAssignment.selection;
    for (let i = 0; i < 23; i++) {
      await ctx.db.insert('albatrossIntents', {
        ...base,
        nextSelectionCheck: 1 + i,
        title: `Watch ${i}`,
        workState: i === 1 ? 'done' : 'active',
        agentAssignment: {
          ...work.agentAssignment,
          selection: { ...watch, watchUntil: i === 0 ? 1 : watch.watchUntil, remaining: i === 2 ? 0 : 1 },
        },
      });
    }
  });
  const active = (await t.query(api.mailAgents.desk, auth)).monitors;
  expect(active).toHaveLength(20);
  expect(active?.[0]?.title).toBe('Watch 3');
  expect(active?.at(-1)?.title).toBe('Watch 22');
  await expect(
    t.mutation(api.mailAgents.startWork, { ...request, requestId: crypto.randomUUID() }),
  ).rejects.toThrow('Stop a watch');
  await t.run((ctx) => ctx.db.patch(account, { grantId: 'replacement' }));
  expect(await read()).toBeNull();
  await t.run((ctx) => ctx.db.patch(linkId, { status: 'rejected' }));
  await expect(
    t.mutation(api.mailAgents.startWork, {
      ...request,
      selection: { ...selection, limit: 0 },
      requestId: crypto.randomUUID(),
    }),
  ).rejects.toThrow('changed');
});

test('sender history uses verbatim quotes, retires superseded actions and compares prior terms', async () => {
  const { t, me, deliver, claim, desk } = await setup();
  await deliver();
  const ref = await claim();
  const quote = { kind: 'commitment' as const, quote: 'Price $10' };
  await t.mutation(api.mailAgents.finish, {
    ...ref,
    decision: {
      ...decision,
      facts: [quote, quote, { kind: 'deadline', quote: 'by Tuesday' }, { kind: 'change', quote: '$1' }],
    },
  });
  expect((await desk()).items[0].facts).toEqual([quote]);
  await deliver([
    { ...incoming, providerMessageId: 'two', textBody: 'New price $15', receivedAt: incoming.receivedAt + 1 },
  ]);
  const [{ id }] = await t.query(internal.mailAgents.due, {});
  const job = await t.mutation(api.mailAgents.claim, { id, internalSecret });
  expect(job?.prior).toEqual([{ messageId: 'one', receivedAt: incoming.receivedAt, facts: [quote] }]);
  await t.mutation(api.mailAgents.finish, {
    id,
    internalSecret,
    lease: job!.lease,
    decision: { ...decision, values: ['$15'] },
  });
  const rows = (await me.query(api.mailAgents.attention, {})).items;
  expect(rows).toHaveLength(1);
  expect(rows[0]).toMatchObject({ messageId: 'two', previous: { messageId: 'one', values: ['$10'] } });
  expect((await desk()).items.find((i) => i.messageId === 'one')?.status).toBe('outdated');
  await t.run(async (ctx) => {
    const first = await ctx.db
      .query('mailCorpusMessages')
      .withIndex('by_user_account_message', (q) =>
        q.eq('userId', userId).eq('accountId', accountId).eq('providerMessageId', 'one'),
      )
      .first();
    await ctx.db.patch(first!._id, { grantId: 'different' });
  });
  await deliver([
    {
      ...incoming,
      providerMessageId: 'three',
      providerThreadId: 'other',
      receivedAt: incoming.receivedAt + 2,
    },
  ]);
  const [next] = await t.query(internal.mailAgents.due, {});
  expect((await t.mutation(api.mailAgents.claim, { id: next.id, internalSecret }))?.prior).toEqual([]);
});
test('approval without the correct provider identifier is uncertain and cannot be replayed', async () => {
  for (const action of ['task', 'reply'] as const) {
    const { mutate, ready, desk } = await setup(action);
    const input = await ready();
    const deps = {
      mutate,
      invoke: async () =>
        action === 'task' ? { ok: true, messageId: 'other' } : { ok: true, cardId: 'other' },
    };
    expect(await approveAgentItem(user, input, deps)).toHaveProperty('error');
    expect((await desk()).items[0].status).toBe('uncertain');
    await expect(approveAgentItem(user, input, deps)).rejects.toThrow('changed');
  }
});
