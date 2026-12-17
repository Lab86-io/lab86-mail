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

test('decision and work excerpts hide codes without a working Needs You snapshot', async () => {
  const unsafe: AgentDesk = {
    ...desk,
    items: [
      {
        ...desk.items[0],
        subject: 'Your code is 482913',
        facts: [
          { kind: 'deadline', quote: 'Use P8DX9F to sign in' },
          { kind: 'change', quote: '835 421' },
        ],
      },
    ],
    recentWork: [{ workId: 'w', status: 'running', title: 'Check 236795', summary: 'PIN: 8721' }],
  };
  const read: typeof convexQuery = async (fn) => {
    if (getFunctionName(fn).endsWith(':attention')) return unsafe as never;
    throw new Error('No snapshot');
  };
  for (const enabled of [false, true]) {
    const text = await readAgenda('owner', enabled, read);
    expect(text).not.toMatch(/482913|P8DX9F|835 421|236795|8721/);
    expect(JSON.parse(text.split('\n')[1]).attention[0].decision).toBe('draft');
  }
});

test('ordinary budgets and dated commitments retain their meaning', () => {
  for (const title of [
    'Keep the event under $5000 by 2027-01-14',
    'Renew lease for unit 1204',
    'Confirm 2027',
    'Budget 5000 USD or EUR 4600',
    'Suite #2134 costs 1200.50 CAD',
  ]) {
    const text = agendaContext({ ...snapshot, items: [{ ...source, title }] }, null, null, now);
    expect(JSON.parse(text.split('\n')[1]).attention[0].title).toBe(title);
  }
});

test('years and unit numbers still get masked when labelled or known as credentials', () => {
  const item = { ...source, title: 'Sign-in code: 2027', why: 'Unit 1204' };
  const active = { ...code, code: { value: '1204' } };
  const text = agendaContext({ ...snapshot, items: [item, active] }, null, null, now);
  expect(JSON.parse(text.split('\n')[1]).attention[0]).toMatchObject({
    title: 'Sign-in code: [hidden]',
    evidence: 'Unit [hidden]',
  });
});

test('known code values cannot corrupt a date or an identifier containing the same digits', () => {
  const dueAt = 1793432109000;
  const item = { ...source, dueAt, threadId: 'thread432109' };
  const text = agendaContext({ ...snapshot, items: [item, code] }, null, null, now);
  expect(JSON.parse(text.split('\n')[1]).attention[0]).toMatchObject({
    due: dueAt,
    threadId: 'thread432109',
    evidence: 'Confirm [hidden] by Friday',
  });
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
