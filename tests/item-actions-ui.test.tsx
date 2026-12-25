import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { appItemActionDeps } from '../components/item-actions/deps';
import { ItemActionBar, menuGroups } from '../components/item-actions/ItemActionBar';
import { ItemActions, type ItemActionsProps } from '../components/item-actions/ItemActions';
import { ConfirmItemDialog, DelegateDialog, eventTime } from '../components/item-actions/ItemDialogs';
import { useClientStore } from '../lib/client-state';
import { clearAttachedItems } from '../lib/item-actions/attach';
import type { ItemAction, ItemActionId, ItemSubject } from '../lib/item-actions/contract';
import { itemActions } from '../lib/item-actions/rules';
import type { ItemActionDeps } from '../lib/item-actions/run';
import { SAMPLE_ITEMS, SAMPLE_NOW, SAMPLE_ZONE } from '../lib/item-actions/samples';

/* The one control for "what can I do with this?" */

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
  clearAttachedItems();
});

function server(patch: Partial<ItemActionDeps> = {}) {
  const calls: unknown[][] = [];
  const deps: ItemActionDeps = {
    ...appItemActionDeps,
    tool: async (name, args) => {
      calls.push([name, args]);
      return { operationId: 'op_1' };
    },
    obligation: async (id, action) => {
      calls.push([id, action.action]);
      return { undoUntil: Date.now() + 10_000 };
    },
    startObligation: async (id, input) => {
      calls.push(['start', id, input.instruction]);
      return { workId: 'work_9' };
    },
    startWork: async (text) => {
      calls.push(['work', text]);
      return { workId: 'work_9' };
    },
    openUrl: (url) => {
      calls.push(['url', url]);
    },
    ...patch,
  };
  return { calls, deps };
}
const mount = async (item: ItemSubject, props: Partial<ItemActionsProps> = {}) => {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<ItemActions item={item} now={SAMPLE_NOW} timezone={SAMPLE_ZONE} {...props} />);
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
/** What the menu calls. Radix keeps its content closed under the test renderer. */
const choose = async (renderer: ReactTestRenderer, id: ItemActionId) =>
  act(async () => {
    const { actions, onRun } = renderer.root.findByType(ItemActionBar).props;
    const action = actions.find((entry: { id: string }) => entry.id === id);
    onRun(action, action.options?.[0]);
  });
const status = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => node.type === 'span' && node.props.role === 'status').map(textOf);
const alerts = (renderer: ReactTestRenderer) =>
  renderer.root.findAll((node) => node.type === 'span' && node.props.role === 'alert').map(textOf);

describe('the button and the menu', () => {
  const actions = itemActions(SAMPLE_ITEMS.mail_row, { now: SAMPLE_NOW, timezone: SAMPLE_ZONE });

  test('the best action is in view, and a screen reader hears which item', async () => {
    const renderer = await mount(SAMPLE_ITEMS.mail_row);
    const [best, more] = renderer.root.findAll((node) => node.type === 'button');
    expect(best.props['data-item-action']).toBe(actions[0].id);
    expect(best.props['aria-label']).toBe(`${actions[0].label}: Notes from the workshop`);
    expect(more.props['aria-label']).toBe('More actions for Notes from the workshop');
  });

  test('the menu has the next actions, then Albatross, then what puts the item away', () => {
    const groups = menuGroups(actions.slice(1));
    const labels = groups.map((group) => group.map((entry) => entry.label));
    expect(labels.at(-2)).toEqual(['Ask Albatross to handle it']);
    expect(labels.at(-1)).toEqual(['Delete']);
    // Each reminder is its own line with the whole label.
    expect(labels[0].filter((label) => label.startsWith('Remind me')).length).toBe(3);
  });

  test('a row with its own best action shows only the menu; an item with no action shows nothing', async () => {
    const renderer = await mount(SAMPLE_ITEMS.mail_row, { menuOnly: true });
    expect(renderer.root.findAll((node) => node.type === 'button')).toHaveLength(1);
    let empty!: ReactTestRenderer;
    await act(async () => {
      empty = create(<ItemActionBar actions={[]} name="x" onRun={() => {}} />);
    });
    expect(empty.toJSON()).toBeNull();
  });

  test('the surface can leave an action out or do it itself', async () => {
    const own: string[] = [];
    const renderer = await mount(SAMPLE_ITEMS.file, {
      exclude: ['ask'],
      handlers: {
        open_file: () => {
          own.push('open_file');
          return undefined;
        },
      },
    });
    const shown = renderer.root
      .findByType(ItemActionBar)
      .props.actions.map((entry: { id: string }) => entry.id);
    expect(shown).toContain('open_file');
    expect(shown).not.toContain('ask');
    await choose(renderer, 'open_file');
    expect(own).toEqual(['open_file']);
    // It only opened something, so the button stays.
    expect(status(renderer)).toEqual([]);
  });
});

describe('the result', () => {
  test('shows at once, before the server answers, and Undo waits for that answer', async () => {
    const answer = Promise.withResolvers<{ operationId: string }>();
    const { calls, deps } = server();
    const renderer = await mount(SAMPLE_ITEMS.mail_row, {
      deps: {
        ...deps,
        tool: async (name, args) => {
          calls.push([name, args]);
          return name === 'archive_thread' ? answer.promise : {};
        },
      },
    });
    await choose(renderer, 'archive');
    expect(status(renderer)).toEqual(['Archived']);
    await press(renderer, 'Undo');
    // The item is back, and nothing asks the server to undo a change that did not land yet.
    expect(status(renderer)).toEqual([]);
    expect(calls.map(([name]) => name)).toEqual(['archive_thread']);
    await act(async () => answer.resolve({ operationId: 'op_7' }));
    expect(calls.at(-1)).toEqual(['undo_operation', { operationId: 'op_7' }]);
    expect(status(renderer)).toEqual([]);
  });

  test('an early Undo shows Done one time, and the next change waits for that Undo', async () => {
    const answer = Promise.withResolvers<{ operationId: string }>();
    const undone = Promise.withResolvers<object>();
    const told: string[] = [];
    const { calls, deps } = server();
    const renderer = await mount(SAMPLE_ITEMS.mail_row, {
      onDone: (action) => told.push(action.id),
      deps: {
        ...deps,
        tool: async (name, args) => {
          calls.push([name, args]);
          return name === 'archive_thread' ? answer.promise : undone.promise;
        },
      },
    });
    await choose(renderer, 'archive');
    await press(renderer, 'Undo');
    await act(async () => answer.resolve({ operationId: 'op_7' }));
    // The archive landed and its Undo is on the way: the row stays open and the surface hears nothing.
    expect(status(renderer)).toEqual([]);
    expect(told).toEqual([]);
    await choose(renderer, 'archive');
    expect(calls.map(([name]) => name)).toEqual(['archive_thread', 'undo_operation']);
    await act(async () => undone.resolve({}));
    await choose(renderer, 'archive');
    expect(calls).toHaveLength(3);
    expect(status(renderer)).toEqual(['Archived']);
  });

  test('a failure brings the item back and says why', async () => {
    const { deps } = server({
      tool: async () => {
        throw new Error('You are offline.');
      },
    });
    const renderer = await mount(SAMPLE_ITEMS.mail_row, { deps });
    await choose(renderer, 'archive');
    expect(status(renderer)).toEqual([]);
    expect(alerts(renderer)).toEqual(['Couldn’t archive. You are offline.']);
    expect(renderer.root.findAllByType(ItemActionBar)).toHaveLength(1);
  });

  test('an Undo that fails says so', async () => {
    const { deps } = server({
      tool: async (name) => {
        if (name === 'undo_operation') throw new Error('It is too late.');
        return { operationId: 'op_1' };
      },
    });
    const renderer = await mount(SAMPLE_ITEMS.mail_row, { deps });
    await choose(renderer, 'archive');
    await press(renderer, 'Undo');
    expect(alerts(renderer)).toEqual(['Couldn’t undo it. It is too late.']);
  });

  test('a surface hears about the change after the server confirmed it', async () => {
    const done: string[] = [];
    const { deps } = server();
    const renderer = await mount(SAMPLE_ITEMS.task, { deps, onDone: (action) => done.push(action.id) });
    await choose(renderer, 'complete');
    expect(done).toEqual(['complete']);
  });

  test('after the window the item has its actions again, and it opens the work that it started', async () => {
    const now = SAMPLE_ITEMS.schedule_line.startAt as number;
    const item: ItemSubject = {
      ...SAMPLE_ITEMS.schedule_line,
      joinUrl: 'https://meet.example.com/pilot',
      facts: { phase: 'later' },
    };
    const handlers = {
      prepare: async () => ({ word: 'Started', workId: 'work_9', undoUntil: Date.now() + 400 }),
    };
    const { deps } = server();
    const renderer = await mount(item, { deps, handlers, now: now - 60 * 60_000 });
    await choose(renderer, 'prepare');
    expect(buttons(renderer)).toEqual(['Open work']);
    await act(async () => new Promise((resolve) => setTimeout(resolve, 500)));
    const shown = () => renderer.root.findByType(ItemActionBar).props.actions.map((a: ItemAction) => a.id);
    expect(shown()[0]).toBe('open_work');
    expect(shown()).not.toContain('prepare');
    // The meeting starts: Join leads, and the old result does not hide it.
    await act(async () =>
      renderer.update(
        <ItemActions
          item={{ ...item, facts: { phase: 'now' } }}
          now={now}
          timezone={SAMPLE_ZONE}
          deps={deps}
          handlers={handlers}
        />,
      ),
    );
    expect(buttons(renderer)[0]).toBe('Join');
  });

  test('started work keeps its link in view', async () => {
    const { calls, deps } = server();
    const renderer = await mount(SAMPLE_ITEMS.meeting, { deps });
    await choose(renderer, 'prepare');
    expect(calls).toEqual([['start', 'ob_prepare', undefined]]);
    expect(buttons(renderer)).toEqual(['Open work']);
    await press(renderer, 'Open work');
    expect(useClientStore.getState()).toMatchObject({ primaryView: 'albatrosses', selectedWorkId: 'work_9' });
  });
});

describe('the dialogs', () => {
  test('an answer shows the exact event with its whole date, and goes out only after the press', async () => {
    const { calls, deps } = server();
    const invitation: ItemSubject = {
      ...SAMPLE_ITEMS.event,
      facts: { phase: 'later', withPeople: true, invitation: true },
    };
    const renderer = await mount(invitation, { deps });
    await press(renderer, 'Accept');
    expect(calls).toEqual([]);
    const dialog = renderer.root.findByType(ConfirmItemDialog);
    expect(dialog.props.item).toBe(invitation);
    expect(eventTime(invitation.startAt as number, SAMPLE_ZONE)).toBe('Wednesday, October 28 at 2:05 PM');
    await act(async () => dialog.props.onConfirm());
    expect(calls).toEqual([['calendar_rsvp_event', expect.objectContaining({ status: 'yes' })]]);
    expect(status(renderer)).toEqual(['Accepted']);
    // Nothing takes an answer back.
    expect(buttons(renderer)).toEqual([]);
  });

  test('a press during another change says so, and the dialog does not close as if it went out', async () => {
    const answer = Promise.withResolvers<{ operationId: string }>();
    const { calls, deps } = server();
    const renderer = await mount(SAMPLE_ITEMS.mail_row, {
      deps: { ...deps, tool: async () => answer.promise },
    });
    await choose(renderer, 'ask');
    const { onRun, actions } = { ...renderer.root.findByType(ItemActionBar).props } as {
      onRun: (action: unknown) => void;
      actions: { id: string }[];
    };
    await act(async () => onRun(actions.find((entry) => entry.id === 'archive')));
    await act(async () => renderer.root.findByType(DelegateDialog).props.onStart('Read it.'));
    expect(calls).toEqual([]);
    expect(renderer.root.findByType(DelegateDialog).props.error).toBe(
      'The last change is not saved yet. Try again.',
    );
    await act(async () => answer.resolve({ operationId: 'op_1' }));
  });

  test('Cancel sends nothing', async () => {
    const { calls, deps } = server();
    const renderer = await mount(SAMPLE_ITEMS.file, { deps });
    await choose(renderer, 'ask');
    await act(async () => renderer.root.findByType(DelegateDialog).props.onClose());
    expect(renderer.root.findAllByType(DelegateDialog)).toHaveLength(0);
    expect(calls).toEqual([]);
  });

  test('Start work runs in the background; a failure keeps the dialog and its words', async () => {
    let fail = true;
    const { calls, deps } = server();
    const renderer = await mount(SAMPLE_ITEMS.file, {
      deps: {
        ...deps,
        startWork: async (text) => {
          if (fail) throw new Error('You are offline.');
          return deps.startWork(text);
        },
      },
    });
    await choose(renderer, 'ask');
    await act(async () => renderer.root.findByType(DelegateDialog).props.onStart('Sum it up.'));
    expect(renderer.root.findByType(DelegateDialog).props.error).toBe(
      'Couldn’t start the work. You are offline.',
    );
    fail = false;
    await act(async () => renderer.root.findByType(DelegateDialog).props.onStart('Sum it up.'));
    expect(renderer.root.findAllByType(DelegateDialog)).toHaveLength(0);
    expect(calls).toHaveLength(1);
    expect(buttons(renderer)).toEqual(['Open work']);
  });

  test('Talk it through opens Ask with the item and closes the dialog', async () => {
    const { calls, deps } = server();
    const renderer = await mount(SAMPLE_ITEMS.file, { deps });
    await choose(renderer, 'ask');
    const before = useClientStore.getState();
    await act(async () => renderer.root.findByType(DelegateDialog).props.onAsk('Sum it up.'));
    expect(renderer.root.findAllByType(DelegateDialog)).toHaveLength(0);
    expect(useClientStore.getState()).not.toBe(before);
    expect(calls).toEqual([]);
  });
});
