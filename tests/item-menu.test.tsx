import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import type { DurablePendingSend } from '../components/compose/PendingSendProvider';
import { PendingSendToast } from '../components/compose/PendingSendToast';
import { appItemActionDeps } from '../components/item-actions/deps';
import { ItemActionBar } from '../components/item-actions/ItemActionBar';
import { ItemDialogHost } from '../components/item-actions/ItemDialogs';
import {
  ItemActionList,
  ItemMenu,
  type ItemMenuOptions,
  mailRowButtons,
} from '../components/item-actions/ItemMenu';
import { eventSubject } from '../components/needs-you/CalendarNeedsYou';
import { postSeenObligationAlbatross } from '../components/needs-you/data';
import { homeActionSubject } from '../components/needs-you/HomeActions';
import { ledgerHandlers } from '../components/needs-you/ObligationActions';
import { scheduleSubject, TodaySchedule } from '../components/needs-you/TodaySchedule';
import { factSubject, WorthKnowing } from '../components/needs-you/WorthKnowing';
import {
  TaskActions,
  taskHandlers,
  taskSubject,
  toggleTask,
  toLocalInputValue,
  useDueField,
} from '../components/tasks/TaskActions';
import { DropdownMenu, DropdownMenuContent } from '../components/ui/dropdown-menu';
import { useClientStore } from '../lib/client-state';
import { itemActions } from '../lib/item-actions/rules';
import type { ItemActionDeps } from '../lib/item-actions/run';
import { SAMPLE_ITEMS, SAMPLE_NOW, SAMPLE_ZONE } from '../lib/item-actions/samples';
import {
  agentItemSubject,
  contactSubject,
  failedSendSubject,
  fileSubject,
  mailSubject,
} from '../lib/item-actions/subjects';
import { TODAY_PREVIEW_EVENTS, TODAY_PREVIEW_ITEMS } from '../lib/obligations/today-fixtures';

/* The places that show the actions: a menu that a surface already has, a task, and the day. */

const globals = globalThis as unknown as Record<string, unknown>;
const saved: Record<string, unknown> = {};
const names = ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'];
beforeAll(() => {
  const dom = new JSDOM('<!doctype html><html><body></body></html>');
  for (const name of names) saved[name] = globals[name];
  globals.window = dom.window;
  globals.document = dom.window.document;
  globals.navigator = dom.window.navigator;
  globals.IS_REACT_ACT_ENVIRONMENT = true;
});
afterAll(() => {
  for (const name of names) {
    if (saved[name] === undefined) delete globals[name];
    else globals[name] = saved[name];
  }
});

const mounted: ReactTestRenderer[] = [];
afterEach(async () => {
  await act(async () => {
    for (const renderer of mounted.splice(0)) renderer.unmount();
  });
});
const render = async (element: React.ReactElement) => {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(element);
  });
  mounted.push(renderer);
  return renderer;
};
const textOf = (node: ReactTestInstance | string): string =>
  typeof node === 'string' ? node : node.children.map(textOf).join('');
const buttons = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => node.type === 'button').map(textOf);
const press = async (renderer: ReactTestRenderer, label: string) =>
  act(async () => {
    renderer.root
      .find((node) => node.type === 'button' && textOf(node) === label)
      .props.onClick({ stopPropagation() {} });
  });

type Told = { kind: string; text: string; action?: { label: string; onClick: () => void } };
function notifier() {
  const told: Told[] = [];
  const say = (kind: string) => (text: unknown, options?: { action?: Told['action'] }) => {
    told.push({ kind, text: String(text), action: options?.action });
    return 1;
  };
  const notify = { success: say('success'), error: say('error'), loading: say('loading') };
  return { told, notify: notify as unknown as NonNullable<ItemMenuOptions['notify']> };
}
function server(tool?: ItemActionDeps['tool']) {
  const calls: unknown[][] = [];
  const deps: ItemActionDeps = {
    ...appItemActionDeps,
    tool: async (name, args) => {
      calls.push([name, args]);
      return tool ? tool(name, args) : { operationId: 'op_1', cardId: 'card_9' };
    },
    startWork: async () => ({ workId: 'work_9' }),
  };
  return { calls, deps };
}

describe('the actions in a menu or a card that a surface already has', () => {
  const list = (props: Partial<ItemMenuOptions>) =>
    render(<ItemActionList item={SAMPLE_ITEMS.mail_row} now={SAMPLE_NOW} itemClassName="line" {...props} />);

  test('the result shows at once, then with its Undo, and the list reads again', async () => {
    const { told, notify } = notifier();
    const { calls, deps } = server();
    let changed = 0;
    const done: string[] = [];
    const renderer = await list({
      deps,
      notify,
      onChanged: () => {
        changed += 1;
      },
      onDone: (action) => done.push(action.id),
    });
    await press(renderer, 'Remind me tomorrow');
    expect(calls[0][0]).toBe('snooze_thread');
    expect(told[0]).toMatchObject({ kind: 'success', action: undefined });
    const last = told.at(-1);
    expect(last?.text).toBe(told[0].text);
    expect(last?.action?.label).toBe('Undo');
    expect(done).toEqual(['remind']);
    expect(changed).toBe(1);
    await act(async () => last?.action?.onClick());
    expect(calls.at(-1)).toEqual(['undo_operation', { operationId: 'op_1' }]);
    expect(told.at(-1)).toMatchObject({ kind: 'success', text: 'Undone' });
    expect(changed).toBe(2);
  });

  test('a failure says why, and the list reads again so the row comes back', async () => {
    const { told, notify } = notifier();
    let changed = 0;
    const { deps } = server(async () => {
      throw new Error('The mailbox is disconnected.');
    });
    const renderer = await list({ deps, notify, onChanged: () => (changed += 1) });
    await press(renderer, 'Remind me tomorrow');
    expect(told.at(-1)?.kind).toBe('error');
    expect(told.at(-1)?.text).toContain('The mailbox is disconnected.');
    expect(changed).toBe(1);
  });

  test('a failure is told even when its row is gone', async () => {
    const { told, notify } = notifier();
    let refuse!: (error: Error) => void;
    const { deps } = server(
      () =>
        new Promise((_, reject) => {
          refuse = reject;
        }),
    );
    const renderer = await list({ deps, notify });
    await press(renderer, 'Remind me tomorrow');
    await act(async () => renderer.unmount());
    mounted.splice(mounted.indexOf(renderer), 1);
    await act(async () => refuse(new Error('No connection.')));
    expect(told.at(-1)?.kind).toBe('error');
  });

  test('an Undo that fails says so', async () => {
    const { told, notify } = notifier();
    const { deps } = server(async (name) => {
      if (name === 'undo_operation') throw new Error('It is too late to undo this.');
      return { operationId: 'op_1' };
    });
    const renderer = await list({ deps, notify });
    await press(renderer, 'Remind me tomorrow');
    await act(async () => told.at(-1)?.action?.onClick());
    expect(told.at(-1)).toMatchObject({ kind: 'error', text: 'It is too late to undo this.' });
  });

  test('Ask Albatross asks first, and the started work has its link', async () => {
    const { told, notify } = notifier();
    const { deps } = server();
    const renderer = await list({ deps, notify });
    await press(renderer, 'Ask Albatross to handle it');
    expect(told).toEqual([]);
    const host = renderer.root.findByType(ItemDialogHost);
    expect(host.props.request.item.title).toBe('Notes from the workshop');
    await act(async () => {
      await host.props.onConfirm(host.props.request, 'List what changed.');
    });
    expect(told.at(-1)?.action?.label).toBe('Open work');
  });

  test('a row works out its actions only after its menu opened', async () => {
    const renderer = await render(
      <ItemMenu
        item={SAMPLE_ITEMS.mail_row}
        exclude={['archive', 'trash']}
        trigger={<button type="button">More</button>}
      >
        <span>Own choice</span>
      </ItemMenu>,
    );
    const content = () => renderer.root.findAllByType(DropdownMenuContent);
    expect(content()).toHaveLength(0);
    await act(async () => renderer.root.findByType(DropdownMenu).props.onOpenChange(true));
    expect(content()).toHaveLength(1);
    // The actions, and with them the dialog of a choice, live longer than the menu.
    await act(async () => renderer.root.findByType(DropdownMenu).props.onOpenChange(false));
    expect(content()).toHaveLength(1);
  });

  test('Ask from a row carries the version that the user saw; a press on started work carries none', async () => {
    const sent: unknown[] = [];
    const fetcher = (async (_url: string, init?: RequestInit) => {
      sent.push(init?.body ? JSON.parse(String(init.body)) : null);
      return new Response(JSON.stringify({ workId: 'work_9', created: true }), { status: 200 });
    }) as unknown as typeof fetch;
    const row = { id: 'ob_1', updatedAt: 41 };
    await postSeenObligationAlbatross(row, 'Read it and give a draft.', fetcher);
    await postSeenObligationAlbatross({ ...row, workId: 'work_9' }, 'Add the last line.', fetcher);
    await postSeenObligationAlbatross({ ...row, workId: 'work_9' }, undefined, fetcher);
    expect(sent).toEqual([
      { homeVersion: 41, instruction: 'Read it and give a draft.' },
      { homeVersion: 41, instruction: 'Add the last line.' },
      {},
    ]);
    // Each start of a mail item names the mail on the screen, so a newer one stops it.
    await postSeenObligationAlbatross({ ...row, workId: 'work_9', messageId: 'm1' }, undefined, fetcher);
    expect(sent.at(-1)).toEqual({ messageId: 'm1' });
  });

  test('Archive and Trash are in the menu of a mail row on a touch screen only', () => {
    const saved = window.matchMedia;
    window.matchMedia = ((query: string) => ({
      matches: query.includes('coarse'),
    })) as typeof window.matchMedia;
    expect(mailRowButtons()).toEqual([]);
    window.matchMedia = (() => ({ matches: false })) as unknown as typeof window.matchMedia;
    expect(mailRowButtons()).toEqual(['archive', 'trash']);
    window.matchMedia = saved;
  });
});

describe('what each surface gives', () => {
  const ids = (item: Parameters<typeof itemActions>[0]) =>
    itemActions(item, { now: SAMPLE_NOW, timezone: SAMPLE_ZONE }).map((action) => action.id);

  test('mail, a person, a file, a failed send, and a result of an agent', () => {
    const mail = mailSubject('mail_row', {
      accountId: 'acct',
      threadId: 'thread_1',
      subject: '  ',
      from: 'Dana',
    });
    expect(mail).toMatchObject({
      title: '(no subject)',
      from: 'Dana',
      accountId: 'acct',
      threadId: 'thread_1',
    });
    expect('messageId' in mail).toBe(false);
    expect(contactSubject({ name: '', email: 'dana@example.com' }, 'acct').title).toBe('dana@example.com');
    expect(ids(contactSubject({ name: 'Dana Reyes', email: 'dana@example.com' }, 'acct'))).toEqual([
      'write',
      'find_mail',
      'make_task',
      'ask',
    ]);
    // Only a safe link becomes an action.
    expect(
      fileSubject({ id: 'f', name: 'Plan', webUrl: 'https://files.example.com/f' }, 'Drive').url,
    ).toBeTruthy();
    expect(
      fileSubject({ id: 'f', name: 'Plan', webUrl: 'javascript:alert(1)' }, 'Drive').url,
    ).toBeUndefined();
    expect(fileSubject({ id: 'f', name: 'Plan', webUrl: 'not a link' }, 'Drive').url).toBeUndefined();
    expect(failedSendSubject({ id: 's', to: 'dana@example.com' })).toMatchObject({
      title: 'dana@example.com',
      facts: { outcome: 'failed' },
    });
    const agent = { _id: 'i', subject: '', sender: 'Dana', accountId: 'a', threadId: 't', messageId: 'm' };
    expect(agentItemSubject({ ...agent, status: 'failed' })).toMatchObject({
      title: 'Dana',
      facts: { outcome: 'failed' },
    });
    expect(ids(agentItemSubject({ ...agent, status: 'ready', workId: 'w' }))).toContain('open_work');
  });

  test('prepared work, a fact, and an event', () => {
    const home = homeActionSubject({
      id: 'handoff:1',
      kind: 'handoff',
      title: 'Renewal options',
      detail: '',
      verb: 'Open comparison',
      open: () => {},
      act: () => {},
      workId: 'work_1',
    });
    expect(home).toMatchObject({ kind: 'agent_result', workId: 'work_1', title: 'Renewal options' });
    expect(factSubject({ title: 'The venue is smaller.', line: 'It holds 40.' } as never).title).toBe(
      'The venue is smaller. It holds 40.',
    );
    expect(ids(factSubject({ title: 'The venue is smaller.', line: '' } as never))[0]).toBe('ask');
    const event = TODAY_PREVIEW_EVENTS[1];
    const subject = scheduleSubject(event, event.startAt + 60_000);
    expect(subject).toMatchObject({ kind: 'schedule_line', facts: { phase: 'now' }, accountId: 'acct' });
    // The id of the day read has its account in front. The calendar tool needs the id alone.
    expect(subject.eventId).toBe('design');
    expect(eventSubject({ title: 'No calendar' } as never, SAMPLE_NOW)).toBeNull();
  });
});

describe('a task', () => {
  const card = { cardId: 'card_1', title: 'Send the August numbers', dueAt: SAMPLE_NOW };

  test('the due field of the open card follows a move from the menu, and keeps what the user types', async () => {
    function Field({ dueAt }: { dueAt?: number }) {
      const [due, setDue] = useDueField(dueAt);
      return <input value={due} onChange={(event) => setDue(event.target.value)} />;
    }
    const renderer = await render(<Field dueAt={SAMPLE_NOW} />);
    const field = () => renderer.root.findByType('input').props;
    expect(field().value).toBe(toLocalInputValue(SAMPLE_NOW));
    await act(async () => field().onChange({ target: { value: '2026-11-02T09:00' } }));
    await act(async () => renderer.update(<Field dueAt={SAMPLE_NOW} />));
    expect(field().value).toBe('2026-11-02T09:00');
    const tomorrow = SAMPLE_NOW + 24 * 60 * 60_000;
    await act(async () => renderer.update(<Field dueAt={tomorrow} />));
    expect(field().value).toBe(toLocalInputValue(tomorrow));
    await act(async () => renderer.update(<Field />));
    expect(field().value).toBe('');
  });

  test('done, not done, and a new day keep the old value for Undo', async () => {
    const saves: unknown[] = [];
    const handlers = taskHandlers(card, async (patch) => saves.push(patch));
    const done = await handlers.complete?.({});
    expect(done).toMatchObject({ word: 'Done' });
    expect(saves[0]).toEqual({ completedAt: expect.any(Number) });
    await done?.undo?.();
    expect(saves[1]).toEqual({ completedAt: null });
    const moved = await handlers.remind?.({
      option: { id: 'tomorrow', label: 'Move to tomorrow', until: 5 },
    });
    expect(saves[2]).toEqual({ dueAt: 5 });
    await moved?.undo?.();
    expect(saves[3]).toEqual({ dueAt: SAMPLE_NOW });
    const reopened = await taskHandlers({ ...card, completedAt: 7 }, async (patch) =>
      saves.push(patch),
    ).reopen?.({});
    await reopened?.undo?.();
    expect(saves.at(-1)).toEqual({ completedAt: 7 });

    // Reopen takes the card out of Done. Undo gives it the old time, and then its old place there.
    const order: unknown[] = [];
    const back = await taskHandlers(
      { ...card, completedAt: 7, columnId: 'done', order: 512 },
      async (patch) => {
        order.push(patch);
        return { card: { columnId: 'todo' } };
      },
      undefined,
      async (to) => order.push(to),
    ).reopen?.({});
    await back?.undo?.();
    expect(order).toEqual([
      { completedAt: null },
      { completedAt: 7 },
      { columnId: 'done', beforeOrder: 511.5, afterOrder: 512.5 },
    ]);
    expect(() => handlers.remind?.({})).toThrow('Choose a day first.');
    expect(taskSubject({ ...card, completedAt: 7 }).facts?.completed).toBe(true);
  });

  test('the checkbox of a row has the same Undo, and says why it failed', async () => {
    const { told, notify } = notifier();
    const saves: unknown[] = [];
    await toggleTask(card, async (patch) => saves.push(patch), undefined, notify);
    expect(told.at(-1)).toMatchObject({ text: 'Done', action: { label: 'Undo' } });
    await act(async () => told.at(-1)?.action?.onClick());
    expect(saves.at(-1)).toEqual({ completedAt: null });
    await toggleTask({ ...card, completedAt: 7 }, async (patch) => saves.push(patch), undefined, notify);
    expect(told.at(-1)).toMatchObject({ text: 'Open again', action: { label: 'Undo' } });
    const offline = async () => {
      throw new Error('You are offline.');
    };
    await toggleTask(card, offline, undefined, notify);
    expect(told.at(-1)).toMatchObject({ kind: 'error', text: 'Couldn’t mark it done. You are offline.' });
  });

  test('a finished card moves to Done and takes its buttons away; Undo is in the toast and puts it back', async () => {
    const answer = Promise.withResolvers<unknown>();
    const moves: unknown[] = [];
    const { told, notify } = notifier();
    const own = await render(
      <TaskActions
        card={{ ...card, columnId: 'doing', order: 2048 }}
        canEdit
        save={() => answer.promise}
        move={async (to) => moves.push(to)}
        onOpen={() => undefined}
        menuOnly={false}
        notify={notify}
      />,
    );
    await press(own, 'Mark done');
    expect(told.at(-1)).toMatchObject({ kind: 'success', text: 'Done' });
    // The live board draws the card in the other column before the answer comes.
    await act(async () => own.unmount());
    await act(async () => answer.resolve({ card: { columnId: 'done' } }));
    expect(told.at(-1)?.action?.label).toBe('Undo');
    await act(async () => told.at(-1)?.action?.onClick());
    // The same column and the same place, and not the first open column.
    expect(moves).toEqual([{ columnId: 'doing', beforeOrder: 2047.5, afterOrder: 2048.5 }]);
    expect(told.at(-1)?.text).toBe('Undone');
  });

  test('a board with no Done column opens the card again; a viewer can only open it and ask', async () => {
    const saves: unknown[] = [];
    let opened = 0;
    const { told, notify } = notifier();
    const save = async (patch: unknown) => saves.push(patch);
    const own = await render(
      <TaskActions
        card={card}
        canEdit
        save={save}
        onOpen={() => (opened += 1)}
        menuOnly={false}
        notify={notify}
      />,
    );
    expect(buttons(own)[0]).toBe('Mark done');
    await press(own, 'Mark done');
    expect(saves).toHaveLength(1);
    await act(async () => told.at(-1)?.action?.onClick());
    expect(saves.at(-1)).toEqual({ completedAt: null });

    const viewer = await render(
      <TaskActions card={card} canEdit={false} save={save} onOpen={() => (opened += 1)} />,
    );
    const { actions, onRun } = viewer.root.findByType(ItemActionBar).props;
    expect(actions.map((action: { id: string }) => action.id)).toEqual(['open_task', 'ask']);
    await act(async () => onRun(actions[0]));
    expect(opened).toBe(1);

    // The open card does not offer to open itself.
    const open = await render(<TaskActions card={card} canEdit save={save} />);
    const inside = open.root
      .findByType(ItemActionBar)
      .props.actions.map((action: { id: string }) => action.id);
    expect(inside).not.toContain('open_task');
  });
});

describe('the day', () => {
  test('now and next show their best action; every other event has a menu', async () => {
    const now = TODAY_PREVIEW_EVENTS[1].startAt + 60_000;
    const { deps, calls } = server();
    const renderer = await render(
      <TodaySchedule
        events={TODAY_PREVIEW_EVENTS}
        now={now}
        timezone="America/New_York"
        onOpen={() => {}}
        deps={{ ...deps, openUrl: (url) => calls.push(['url', url]) }}
      />,
    );
    const bars = renderer.root.findAllByType(ItemActionBar);
    expect(bars).toHaveLength(TODAY_PREVIEW_EVENTS.length);
    expect(bars.filter((bar) => !bar.props.menuOnly).map((bar) => bar.props.actions[0].id)).toEqual([
      'join',
      'prepare',
    ]);
    await press(renderer, 'Join');
    expect(calls).toEqual([['url', 'https://meet.example.com/design']]);
  });

  test('each fact can be asked about', async () => {
    const renderer = await render(
      <WorthKnowing
        now={SAMPLE_NOW}
        items={[{ title: 'The venue is smaller.', line: 'It holds 40.' } as never]}
      />,
    );
    expect(buttons(renderer)[0]).toBe('Ask about this');
    const none = await render(<WorthKnowing now={SAMPLE_NOW} items={[]} />);
    expect(none.toJSON()).toBeNull();
  });
});

describe('a Needs you item outside its list', () => {
  test('Done and Remind me go through the ledger of the surface, which holds the reason of a failure', async () => {
    const acts: unknown[] = [];
    const ledger = {
      act: async (_item: unknown, action: { action: string }) => {
        acts.push(action);
        return action.action !== 'not_mine';
      },
    } as unknown as Parameters<typeof ledgerHandlers>[1];
    const replies: string[] = [];
    const [item] = TODAY_PREVIEW_ITEMS;
    const handlers = ledgerHandlers(item, ledger, (one) => replies.push(one.id));
    // The surface moves the item and shows the Undo, so the control says nothing more.
    expect(await handlers.done?.({})).toBeUndefined();
    await handlers.remind?.({ option: { id: 'friday', label: 'Remind me Friday', until: 9 } });
    expect(acts).toEqual([{ action: 'done' }, { action: 'later', until: 9 }]);
    expect(() => handlers.remind?.({})).toThrow('Choose a time first.');
    // The controls can be gone by now, so the surface shows the failure and they do not say it again.
    expect(await handlers.not_mine?.({})).toBeUndefined();
    handlers.reply?.({});
    handlers.open_draft?.({});
    expect(replies).toEqual([item.id, item.id]);
    expect(ledgerHandlers(item, ledger).reply).toBeUndefined();
  });
});

describe('a message that waits to go out', () => {
  const draft = { subject: 'Offer for Northwind', to: 'dana@example.com', account: 'acct_alex' };
  const pressed: string[] = [];
  const toast = (
    status: DurablePendingSend['status'],
    now = SAMPLE_NOW,
    more: Partial<DurablePendingSend> = {},
  ) =>
    render(
      <PendingSendToast
        record={
          {
            id: 'outbox:1',
            fireAt: SAMPLE_NOW,
            undoSeconds: 10,
            status,
            draft,
            ...more,
          } as unknown as DurablePendingSend
        }
        now={now}
        cancelling={false}
        onUndo={() => void pressed.push('undo')}
        onRestore={() => void pressed.push('restore')}
      />,
    );

  test('a send that never reached the server gives the draft back, through the cancel on the server', async () => {
    pressed.length = 0;
    const shown = await toast('unknown', SAMPLE_NOW + 60_000, { notHeld: true });
    expect(textOf(shown.root)).toContain('Not sent. The server did not get this message.');
    expect(buttons(shown)).not.toContain('Check Sent');
    expect(shown.root.findByType(ItemMenu).props.item.facts.outcome).toBe('failed');
    await press(shown, 'Restore draft');
    // The cancel also stops a request that arrives late, so no second copy goes out.
    expect(pressed).toEqual(['undo']);
  });

  test('without that proof the draft does not come back', async () => {
    // The outbox has the send, and the provider did not answer.
    expect(buttons(await toast('unknown', SAMPLE_NOW, { notHeld: false }))).not.toContain('Restore draft');
    // The server deletes its records after a week, so an old send can be out.
    const old = await toast('unknown', SAMPLE_NOW + 7 * 86_400_000, { notHeld: true });
    expect(buttons(old)).toContain('Check Sent');
    expect(buttons(old)).not.toContain('Restore draft');
    // Before its time the button is still Undo.
    const early = await toast('unknown', SAMPLE_NOW - 5_000, { notHeld: true });
    expect(buttons(early)).toContain('Undo send');
    expect(buttons(early)).not.toContain('Restore draft');
  });

  test('a send that nobody can confirm leads to Sent, and never to a second send', async () => {
    const shown = await toast('unknown');
    expect(textOf(shown.root)).toContain('Not confirmed. It can be sent already.');
    expect(buttons(shown)).toContain('Check Sent');
    expect(buttons(shown)).not.toContain('Undo send');
    const menu = shown.root.findByType(ItemMenu).props;
    expect(menu.item.facts.outcome).toBe('uncertain');
    expect(menu.exclude).toContain('send_again');
    // The list shows another account than the one that sent it.
    useClientStore.getState().setAccountFilter(['acct_other']);
    await press(shown, 'Check Sent');
    expect(useClientStore.getState()).toMatchObject({ primaryView: 'mail', accountFilter: [] });
    expect(useClientStore.getState().query).toStartWith('in:sent');
  });

  test('before its time, and after a failure, the buttons stay as they were', async () => {
    expect(buttons(await toast('unknown', SAMPLE_NOW - 5_000))).toContain('Undo send');
    expect(buttons(await toast('failed'))).toContain('Restore draft');
    const cancelled = await toast('cancelled');
    expect(cancelled.root.findAllByType(ItemMenu)).toHaveLength(0);
  });
});
