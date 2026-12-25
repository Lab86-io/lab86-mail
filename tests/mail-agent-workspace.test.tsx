import { afterAll, afterEach, beforeAll, expect, test } from 'bun:test';
import type { UseQueryResult } from 'convex/react';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { HomeDecisions, openHomeThread } from '../components/agents/AgentReviewLink';
import { AgentWorkspace } from '../components/agents/AgentSurface';
import { ThreadsCard } from '../components/ai-elements/shapes/ThreadsCard';
import { decisionActions } from '../components/needs-you/HomeActions';
import { resolveToolShape } from '../lib/ai/tool-shapes';
import { useClientStore } from '../lib/client-state';
import type { AgentCommand, AgentDesk, AgentItem, MailAgent } from '../lib/mail/agents';

const agent: MailAgent = {
  _id: 'a',
  name: 'Quotes',
  sender: 'work.test',
  subject: '',
  action: 'reply',
  status: 'active',
  instruction: 'Review quotes',
  fields: ['Price'],
  accountId: 'account',
  updatedAt: 101,
};
const item: AgentItem = {
  _id: 'row',
  agentId: 'a',
  accountId: 'account',
  threadId: 'thread',
  messageId: 'message',
  sender: 'sam@work.test',
  subject: 'Offer',
  receivedAt: 1,
  updatedAt: 12,
  status: 'ready',
  excerpt: '$450 in full',
  text: 'Original',
  summary: 'Price confirmed',
  values: ['$450'],
};
const data: AgentDesk = {
  agents: [agent],
  accounts: [{ accountId: 'account', email: 'me@example.org' }],
  items: [item, { ...item, _id: 'done', status: 'done', subject: 'Closed', receipt: 'Reply sent' }],
  paused: false,
  more: false,
};
let tree: ReactTestRenderer;
const words = (row: ReactTestInstance): string =>
  row.children.map((c) => (typeof c === 'string' ? c : words(c))).join('');
const globals = globalThis as Record<string, unknown>;
const was = globals.IS_REACT_ACT_ENVIRONMENT;
// The menu of a decision listens to the keys of the page.
const dom = new JSDOM('<!doctype html><html><body></body></html>');
const before = { window: globals.window, document: globals.document };
beforeAll(() => {
  Object.assign(globals, { window: dom.window, document: dom.window.document });
});
afterAll(() => {
  for (const [name, value] of Object.entries(before)) {
    if (value === undefined) delete globals[name];
    else globals[name] = value;
  }
});
afterEach(async () => {
  await act(async () => tree?.unmount());
  globals.IS_REACT_ACT_ENVIRONMENT = was;
});
async function render(desk: AgentDesk = data, scoped?: UseQueryResult<AgentDesk>, filter = 'a') {
  const sent: AgentCommand[] = [];
  const opened: AgentItem[] = [];
  const filters: string[] = [];
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  const workspace = (data: AgentDesk) => (
    <AgentWorkspace
      filter={filter}
      onFilter={(id) => filters.push(id)}
      open={(row) => opened.push(row)}
      data={data}
      scoped={scoped}
      send={async (command) => {
        sent.push(command);
        return { agentId: 'saved' };
      }}
    />
  );
  await act(async () => {
    tree = create(workspace(desk));
  });
  const update = (next: AgentDesk) => act(async () => tree.update(workspace(next)));
  const button = (label: string) => tree.root.findAllByType('button').find((b) => words(b).includes(label))!;
  const click = (label: string) =>
    act(async () => {
      button(label).props.onClick();
    });
  return { sent, opened, filters, button, click, update };
}
test('review opens the source, uses edited text and version, table and board use the same rows', async () => {
  const { click, button, opened, sent } = await render();
  expect(button('Closed')).toBeUndefined();
  await click('Offer');
  await click('Open email');
  expect(opened).toEqual([item]);
  await act(async () => tree.root.findByType('textarea').props.onChange({ target: { value: 'Revised' } }));
  await click('Send reply');
  expect(sent).toEqual([{ op: 'approve', itemId: 'row', version: 12, text: 'Revised' }]);
  await click('Table');
  expect(words(tree.root.findByType('table'))).toContain('$450');
  await click('Closed');
  expect(words(tree.root)).toContain('Reply sent');
  await click('Board');
  expect(words(tree.root)).toContain('History');
  await act(async () => tree.root.findByType('input').props.onChange({ target: { value: 'no match' } }));
  expect(words(tree.root)).toContain('No results');
});
test('a paused decision cannot run and a proposed agent must be started explicitly', async () => {
  const { sent, click, button } = await render({ ...data, agents: [{ ...agent, status: 'proposed' }] });
  await click('Offer');
  expect(button('Send reply').props.disabled).toBe(true);
  expect(sent).toEqual([]);
  await click('Start agent');
  expect(sent).toEqual([{ op: 'activate', agentId: 'a' }]);
});
test('template setup submits custom columns and mailbox only after review', async () => {
  const { sent, click, filters } = await render({ ...data, agents: [], items: [] });
  await click('Invoice tracker');
  expect(sent).toEqual([]);
  await act(async () =>
    tree.root
      .findAllByType('input')
      .at(-1)
      ?.props.onChange({ target: { value: 'Store, Due' } }),
  );
  await act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  expect(sent[0]).toMatchObject({
    op: 'create',
    rule: { accountId: 'account', action: 'track', fields: ['Store', 'Due'], subject: 'invoice' },
  });
  expect(filters).toEqual(['saved']);
});

test('a pending scoped read never shows an incomplete review or count', async () => {
  await render({ ...data, more: true }, { status: 'pending' });
  expect(words(tree.root)).toContain('Loading decisions');
  expect(words(tree.root)).not.toContain('Offer');
  expect(words(tree.root)).not.toContain('to review');
});

test('a failed scoped read offers a way back instead of a false empty state', async () => {
  const { click, filters } = await render(
    { ...data, more: true, items: [] },
    {
      status: 'error',
      error: new Error('unavailable'),
    },
  );
  expect(words(tree.root.findByProps({ role: 'alert' }))).toContain('Could not load');
  expect(words(tree.root)).not.toContain('No decisions waiting');
  await click('Open all agents');
  expect(filters).toEqual(['']);
});

test('a scoped result restores reviews missing from the global page', async () => {
  await render({ ...data, more: true, items: [] }, { status: 'success', data });
  expect(words(tree.root)).toContain('Offer');
  expect(words(tree.root)).not.toContain('No decisions waiting');
});

test('a decision row says each fact once', async () => {
  await render();
  // The Review tab and the selected agent already say these.
  expect(words(tree.root)).not.toContain('Needs review');
  expect(words(tree.root)).not.toContain('to review');
  const card = tree.root.findAll((node) => node.type === 'button' && words(node).includes('Offer'))[0];
  expect(words(card)).not.toContain(agent.name);
});

test('setup keeps the consent sentence and shows no invented row', async () => {
  await render({ ...data, agents: [], items: [] });
  const text = words(tree.root);
  expect(text).toContain('An outside service reads the matching mail.');
  expect(text).toContain('Nothing goes out until you approve it.');
  expect(text).not.toContain('Example row');
});

test('the agent desk scrolls inside the shell’s fixed-height block', async () => {
  const css = await Bun.file(new URL('../components/agents/agents.module.css', import.meta.url)).text();
  const desk = css.match(/\.desk\s*\{([^}]+)\}/)?.[1];
  expect(desk).toContain('height: 100%');
  expect(desk).toContain('box-sizing: border-box');
  expect(desk).toContain('overflow: auto');
});

test('desk cards link to Agents even with no rows and retain all source actions', () => {
  for (const items of [[], [{ accountId: 'work', threadId: 'mail', subject: 'Quote' }]]) {
    const card = resolveToolShape('mail_agent_desk', {}, { items });
    if (card?.kind !== 'threads') throw Error('Missing desk card');
    expect(card.actions).toEqual([{ kind: 'open_url', url: '/?view=agents', label: 'Open Agents' }]);
    const html = renderToStaticMarkup(<ThreadsCard shape={card} />);
    expect(html).toContain('Open Agents');
    if (!items.length) continue;
    expect(card.items[0].actions.map((a) => a.kind)).toEqual([
      'open_thread',
      'archive_thread',
      'snooze_thread',
    ]);
    expect(html).toContain('>Open<');
    expect(html).toContain('Archive');
  }
});

test('research requires its own approval with the reviewed version and edited instruction', async () => {
  const { sent, click, button } = await render({ ...data, agents: [{ ...agent, action: 'research' }] });
  await click('Offer');
  expect(button('Create task')).toBeUndefined();
  expect(sent).toHaveLength(0);
  await act(async () =>
    tree.root.findByType('textarea').props.onChange({ target: { value: 'Compare dates' } }),
  );
  await click('Approve & investigate');
  expect(sent).toEqual([{ op: 'delegate', decision: { itemId: 'row', version: 12 }, text: 'Compare dates' }]);
});

test('meeting prep configures recurring research without starting a run', async () => {
  const { sent, click } = await render({ ...data, agents: [], items: [] });
  await click('Meeting prep');
  expect(sent).toHaveLength(0);
  await act(async () => tree.root.findByType('form').props.onSubmit({ preventDefault() {} }));
  expect(sent[0]).toMatchObject({ op: 'create', rule: { subject: 'agenda', action: 'research' } });
});

test('recent work is available without recurring agents and hidden in a filtered desk', async () => {
  const recentWork = [{ workId: 'w', title: 'Compare calendar and mail', status: 'Working' }];
  const { button } = await render({ ...data, agents: [], items: [], recentWork }, undefined, '');
  expect(button('Compare calendar and mail')).toBeDefined();
  expect(words(tree.root)).toContain('Working');
  await act(async () => tree.unmount());
  await render({ ...data, recentWork });
  expect(words(tree.root)).not.toContain('Compare calendar and mail');
});

test('Home has no empty prompt and the review shows the dated source and price change', async () => {
  expect(renderToStaticMarkup(<HomeDecisions desk={{ ...data, items: [] }} />)).toBe('');
  const html = renderToStaticMarkup(<HomeDecisions desk={data} />);
  expect(html).toContain('Price confirmed');
  expect(html).toContain('All decisions');
  const { click } = await render({
    ...data,
    items: [
      {
        ...item,
        previous: { messageId: 'older', values: ['$500'] },
        facts: [{ kind: 'change', quote: 'Reduced to $450' }],
      },
    ],
  });
  await click('Offer');
  expect(words(tree.root)).toContain('Reduced to $450');
  expect(words(tree.root.findByType('s'))).toBe('$500');
});

test('an active watch appears once and stops by work id even without a recurring rule', async () => {
  const watch = { workId: 'abc', title: 'Compare quotes', until: Date.now() + 86400000, remaining: 3 };
  const { click, sent } = await render(
    { ...data, agents: [], items: [], recentWork: [{ ...watch, status: 'Working' }], monitors: [watch] },
    undefined,
    '',
  );
  expect(words(tree.root).match(/Compare quotes/g)).toHaveLength(1);
  expect(words(tree.root)).toContain('Until ');
  expect(tree.root.findAllByType('form')).toHaveLength(0);
  await click('Stop watching');
  expect(sent).toEqual([{ op: 'stopMonitoring', workId: 'abc' }]);
});

test('a watch whose last check failed says so in place of its end date', async () => {
  const watch = { workId: 'abc', title: 'Compare quotes', until: Date.now() + 86400000, remaining: 3 };
  const show = (status: string) =>
    render(
      // The recent list holds four rows, so an older watch is not in it.
      { ...data, agents: [], items: [], recentWork: [], monitors: [{ ...watch, status }] },
      undefined,
      '',
    );
  await show('Needs retry');
  expect(words(tree.root)).toContain('Needs retry');
  expect(words(tree.root)).not.toContain('Until ');
  await show('No changes');
  expect(words(tree.root)).toContain('Until ');
});

test('a search that finds nothing says when it read only the newest rows', async () => {
  const find = async (more: boolean, filter: string) => {
    await render({ ...data, more }, undefined, filter);
    const field = tree.root.findAllByType('input').find((input) => input.props.type === 'search')!;
    await act(async () => field.props.onChange({ target: { value: 'zebra' } }));
    return words(tree.root);
  };
  expect(await find(true, '')).toContain(
    'Only the newest rows were searched. Select an agent to search more.',
  );
  expect(await find(true, 'a')).not.toContain('Select an agent');
  expect(await find(false, '')).not.toContain('Only the newest rows');
});

test('Ask identifies the selected tracker even if another tracker has the same name', async () => {
  const before = useClientStore.getState();
  try {
    const { click } = await render({ ...data, agents: [{ ...agent, _id: 'duplicate' }, agent] });
    await click('Ask');
    expect(useClientStore.getState().assistantPrompt).toContain('mail_agent_desk with agentId "a"');
  } finally {
    useClientStore.setState(before, true);
  }
});

test('tracker reviews distinguish missing, newly filled and unchanged fields', async () => {
  const { click } = await render({
    ...data,
    agents: [{ ...agent, fields: ['Price', 'Deadline', 'Notes', 'Terms'] }],
    items: [
      {
        ...item,
        values: ['', 'Friday', '', 'Net 30'],
        previous: { messageId: 'prev', values: ['$500', '', '', 'Net 30'] },
      },
    ],
  });
  await click('Offer');
  expect(tree.root.findAllByType('dd').map(words)).toEqual(['$500 → —', '— → Friday', '—', 'Net 30']);
});

test('removing the selected tracker in another window leaves active watches and recent work reachable', async () => {
  const watch = { workId: 'watch', title: 'Compare offers', until: Date.now() + 86400000, remaining: 2 };
  const desk = {
    ...data,
    monitors: [watch],
    recentWork: [{ workId: 'report', title: 'Prepare report', status: 'Working' }],
  };
  const { click, sent, update } = await render(desk);
  expect(words(tree.root)).not.toContain(watch.title);
  await update({ ...desk, agents: [], items: [] });
  expect(words(tree.root)).toContain(watch.title);
  expect(words(tree.root)).toContain('Prepare report');
  await click('Stop watching');
  expect(sent).toEqual([{ op: 'stopMonitoring', workId: watch.workId }]);
});

test('Home offers the right review for each open decision without executing it', () => {
  const seen: string[] = [];
  const rows = decisionActions(
    {
      ...data,
      items: [
        ...data.items,
        { ...item, _id: 'retry', status: 'failed' },
        { ...item, _id: 'check', status: 'uncertain' },
      ],
    },
    (id) => seen.push(id),
    false,
  );
  expect(rows.map((row) => row.verb)).toEqual(['Review reply', 'Review error', 'Check result']);
  rows[2].act();
  rows[1].open();
  expect(seen).toEqual(['check', 'retry']);
  expect(decisionActions(data, () => {}, true)[0].disabled).toBe(true);
});

test('opening a source keeps Home mounted and targets the thread on the right account', () => {
  const previous = useClientStore.getState();
  try {
    useClientStore.setState({ primaryView: 'today', threadAccount: 'other', selectedThreadId: 'old' });
    openHomeThread('work', 'mail');
    expect(useClientStore.getState()).toMatchObject({
      primaryView: 'today',
      threadAccount: 'work',
      selectedThreadId: 'mail',
    });
  } finally {
    useClientStore.setState(previous);
  }
});

test('a scan counts only new matches, so it never says that the tracked ones do not exist', async () => {
  let queued = 0;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
  await act(async () => {
    tree = create(
      <AgentWorkspace
        filter="a"
        onFilter={() => {}}
        open={() => {}}
        data={data}
        send={async () => ({ queued })}
      />,
    );
  });
  const scan = async () => {
    const check = tree.root.findAllByType('button').find((b) => words(b) === 'Check last 20')!;
    await act(async () => check.props.onClick());
    return words(tree.root.findByProps({ role: 'status' }));
  };
  // The offer that a scan found before is still in the list.
  expect(await scan()).toBe('No new matches in the last 20 messages.');
  expect(words(tree.root)).toContain('Offer');
  queued = 1;
  expect(await scan()).toBe('1 new match found. The results appear here soon.');
  queued = 3;
  expect(await scan()).toBe('3 new matches found. The results appear here soon.');
});
