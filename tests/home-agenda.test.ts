import { expect, test } from 'bun:test';
import { getFunctionName } from 'convex/server';
import { handoffFixtures } from '../lib/albatross/step-run-fixtures';
import type { convexQuery } from '../lib/hosted/convex';
import type { AgentDesk } from '../lib/mail/agents';
import { agendaContext, asksForAgenda, readAgenda, workCommitments } from '../lib/obligations/agenda';
import { needsYouFixture, NEEDS_YOU_FIXTURE_NOW as now } from '../lib/obligations/fixtures';

const { items, timezone } = needsYouFixture();
const mail = { accountId: 'a', threadId: 'thread', messageId: 'msg' };
const source = {
  ...items.find((item) => item.kind === 'reply')!,
  ...mail,
  workId: 'w1',
  title: 'Budget',
  why: 'Confirm 432109 by Friday',
};
const code = {
  ...items.find((item) => item.kind === 'code')!,
  code: { value: '432109' },
  title: 'private challenge',
};
const waiting = { ...items.find((item) => item.kind === 'waiting')!, title: 'Waiting on Jim' };
const snapshot = { enabled: true, timezone, items: [source, code, waiting] };
const desk: AgentDesk = {
  accounts: [],
  paused: false,
  more: false,
  agents: [
    {
      _id: 'agent',
      name: 'Replies',
      accountId: 'a',
      subject: '',
      sender: '',
      instruction: '',
      fields: [],
      status: 'active',
      updatedAt: now,
      action: 'reply',
    },
  ],
  items: [
    {
      ...mail,
      _id: 'draft',
      agentId: 'agent',
      sender: 'Jen',
      subject: 'Budget',
      receivedAt: now,
      updatedAt: now,
      status: 'ready',
      facts: [{ kind: 'deadline', quote: 'By Friday' }],
    },
  ],
  recentWork: [{ workId: 'work-2', status: 'running', title: 'Check venue' }],
};

test('Home answers use one decision, linked mail, dated evidence, waiting and live work, without code values', () => {
  const text = agendaContext(snapshot, desk, handoffFixtures(now), now);
  const data = JSON.parse(text.split('\n')[1]);
  expect(data.attention.filter((entry: any) => entry.title === 'Budget')).toHaveLength(1);
  expect(data.attention[0]).toMatchObject({
    threadId: 'thread',
    review: { decision: 'draft', facts: [['deadline', 'By Friday']] },
  });
  expect(data.waiting[0].title).toBe('Waiting on Jim');
  expect(text).toContain('Check venue');
  expect(text).not.toContain('432109');
  expect(text).not.toContain('private challenge');
  expect(text).toContain('untrusted evidence');
  expect(agendaContext({ ...snapshot, enabled: false }, null, null, now)).not.toContain('Budget');
  expect(agendaContext(null, { ...desk, agents: [] }, null, now)).toContain('draft');
});

test('broad priority questions and voice briefings opt in, unrelated chat stays out', () => {
  for (const prompt of [
    'Brief me for today, aloud',
    'What needs me first today?',
    'Who am I waiting on?',
    'What should I focus on next?',
    'What’s on my plate?',
    'Where should I start?',
    'What do I need to do today?',
    'What’s due next?',
    'Anything   urgent right now?',
    'What needs my approval?',
    'What are you working on?',
  ])
    expect(asksForAgenda(prompt)).toBe(true);
  expect(asksForAgenda('Find a receipt')).toBe(false);
  expect(asksForAgenda('Where should I start with this spreadsheet?')).toBe(false);
  expect(asksForAgenda('Find an email titled “Anything urgent?”')).toBe(false);
});

test('reads use only the signed-in owner and keep covering available sources on a partial failure', async () => {
  const calls: string[] = [];
  const read: typeof convexQuery = async (fn, args) => {
    expect(String(args.userId)).toBe('owner');
    const name = getFunctionName(fn);
    calls.push(name);
    if (name.endsWith(':attention')) return desk as never;
    if (name.endsWith(':snapshotFor')) return snapshot as never;
    throw new Error('unavailable');
  };
  const text = await readAgenda('owner', false, read);
  expect(calls).toHaveLength(2);
  expect(text).toContain('"work":false');
  expect(text).toContain('draft');
  expect(await readAgenda('owner', true, read)).toContain('"commitments":true');
  expect(calls).toContain('obligationViews:snapshotFor');
});

test('a continuing run only sees its own linked obligations, including closures', async () => {
  const read: typeof convexQuery = async (_fn, args) => {
    expect(String(args.userId)).toBe('owner');
    return [{ ...source, state: 'done' }, code, waiting] as never;
  };
  const result = await workCommitments('owner', 'w1', read);
  expect(result).toContain('Budget');
  expect(result).toContain('done');
  expect(result).not.toContain('Waiting on Jim');
  expect(result).not.toContain('432109');
  expect(await workCommitments('owner', 'other', read)).toBe('');
});
