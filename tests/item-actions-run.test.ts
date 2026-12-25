import { describe, expect, test } from 'bun:test';
import { ITEM_ACTIONS } from '../lib/item-actions/catalog';
import { ITEM_KINDS, type ItemActionId, type ItemSubject } from '../lib/item-actions/contract';
import { itemActions } from '../lib/item-actions/rules';
import {
  canRunItemAction,
  failureText,
  type ItemActionDeps,
  runItemAction,
  taskSource,
  taskTitle,
} from '../lib/item-actions/run';
import { SAMPLE_ITEMS, SAMPLE_NOW, SAMPLE_ZONE } from '../lib/item-actions/samples';

/* Each action of each item, with invented data. No test here reaches a provider. */

const clock = { now: SAMPLE_NOW, timezone: SAMPLE_ZONE };

function recorder(patch: Partial<ItemActionDeps> = {}) {
  const calls: unknown[][] = [];
  const log =
    <T>(name: string, answer?: T) =>
    (...args: unknown[]) => {
      calls.push([name, ...args]);
      return answer as T;
    };
  const deps: ItemActionDeps = {
    tool: log('tool', Promise.resolve({ operationId: 'op_1' })),
    obligation: log('obligation', Promise.resolve({ undoUntil: SAMPLE_NOW + 10_000 })),
    startObligation: log('startObligation', Promise.resolve({ workId: 'work_9', runId: 'run_9' })),
    startWork: log('startWork', Promise.resolve({ workId: 'work_9' })),
    openUrl: log('openUrl'),
    openMail: log('openMail'),
    openEvent: log('openEvent'),
    openTask: log('openTask'),
    openWork: log('openWork'),
    openReply: log('openReply'),
    write: log('write'),
    findMail: log('findMail'),
    now: () => SAMPLE_NOW,
    ...patch,
  };
  return { calls, deps };
}
const action = (item: ItemSubject, id: ItemActionId) =>
  itemActions(item, clock).find((entry) => entry.id === id) ?? { id, ...ITEM_ACTIONS[id] };
const run = async (item: ItemSubject, id: ItemActionId, input = {}, patch = {}) => {
  const { calls, deps } = recorder(patch);
  const outcome = await runItemAction(item, action(item, id), deps, input);
  return { calls, outcome };
};

describe('the approval gate', () => {
  test('nothing that asks first runs without the press on the exact content', async () => {
    for (const kind of ITEM_KINDS) {
      const item = SAMPLE_ITEMS[kind];
      for (const entry of itemActions(item, clock)) {
        if (entry.approval !== 'confirm') continue;
        const { calls, deps } = recorder();
        await expect(runItemAction(item, entry, deps)).rejects.toThrow('confirm first');
        expect(calls).toEqual([]);
      }
    }
  });

  test('an action whose approval is on its own screen only opens that screen', async () => {
    const opens = new Set(['openReply', 'openWork', 'openUrl', 'openMail', 'write']);
    for (const kind of ITEM_KINDS) {
      const item = SAMPLE_ITEMS[kind];
      for (const entry of itemActions(item, clock)) {
        if (entry.effect !== 'leaves' || entry.approval !== 'review') continue;
        if (!canRunItemAction(item, entry.id)) continue;
        const { calls, deps } = recorder();
        const outcome = await runItemAction(item, entry, deps);
        expect(outcome.opened).toBe(true);
        expect(calls.every(([name]) => opens.has(name as string))).toBe(true);
      }
    }
  });
});

describe('each action uses the route that already does it', () => {
  test('an obligation goes through its own route, and Undo too', async () => {
    const item = SAMPLE_ITEMS.needs_you;
    // The change names the mail that the user saw.
    const { messageId } = item;
    expect(messageId).toBeTruthy();
    const { calls, outcome } = await run(item, 'done');
    expect(calls).toEqual([['obligation', 'ob_reply', { action: 'done', messageId }]]);
    expect(outcome).toMatchObject({ word: 'Done', undoUntil: SAMPLE_NOW + 10_000 });
    await outcome.undo?.();
    expect(calls.at(-1)).toEqual(['obligation', 'ob_reply', { action: 'undo' }]);
    expect((await run(item, 'not_mine')).calls).toEqual([
      ['obligation', 'ob_reply', { action: 'not_mine', messageId }],
    ]);
    const option = { id: 'x', label: 'Remind me Friday', until: SAMPLE_NOW + 86_400_000 };
    expect((await run(item, 'remind', { option })).calls).toEqual([
      ['obligation', 'ob_reply', { action: 'later', until: option.until, messageId }],
    ]);
  });

  test('a server that gives no Undo window gives no Undo', async () => {
    const { outcome } = await run(SAMPLE_ITEMS.needs_you, 'done', {}, { obligation: async () => ({}) });
    expect(outcome).toEqual({ word: 'Done' });
  });

  test('an answer to an invitation goes to the ledger, or to the calendar', async () => {
    const ledger = { ...SAMPLE_ITEMS.meeting, version: 12, facts: { owes: 'rsvp' as const } };
    // The answer carries the version of the event that the user saw.
    expect((await run(ledger, 'maybe', { confirmed: true })).calls).toEqual([
      ['obligation', 'ob_prepare', { action: 'rsvp', response: 'maybe', version: 12 }],
    ]);
    const { calls, outcome } = await run(SAMPLE_ITEMS.event, 'decline', { confirmed: true });
    expect(calls).toEqual([
      [
        'tool',
        'calendar_rsvp_event',
        {
          account: 'acct_alex',
          calendarId: 'alex@example.com',
          eventId: 'event_1',
          status: 'no',
          // The time that the user read: the calendar refuses the answer when the event moved.
          expectedStartAt: SAMPLE_ITEMS.event.startAt,
        },
      ],
    ]);
    // It reached the organizer: no Undo.
    expect(outcome).toEqual({ word: 'Declined' });
  });

  test('work on a closed item starts from the item, because the ledger starts none', async () => {
    const closed = { ...SAMPLE_ITEMS.needs_you, facts: { ...SAMPLE_ITEMS.needs_you.facts, closed: true } };
    const { calls, outcome } = await run(closed, 'ask', {
      instruction: 'Draft a thank you.',
      confirmed: true,
    });
    expect(calls[0][0]).toBe('startWork');
    expect(outcome.workId).toBe('work_9');
  });

  test('mail and tasks go through the tools that Activity can take back', async () => {
    const mail = { account: 'acct_alex', threadId: 'thread_1' };
    const archive = await run(SAMPLE_ITEMS.mail_row, 'archive');
    expect(archive.calls).toEqual([['tool', 'archive_thread', mail]]);
    await archive.outcome.undo?.();
    expect(archive.calls.at(-1)).toEqual(['tool', 'undo_operation', { operationId: 'op_1' }]);
    expect((await run(SAMPLE_ITEMS.mail_row, 'trash')).calls).toEqual([['tool', 'trash_thread', mail]]);
    expect((await run(SAMPLE_ITEMS.snoozed_mail, 'back_to_inbox')).calls).toEqual([
      ['tool', 'unsnooze_thread', mail],
    ]);
    const option = { id: 'x', label: 'Remind me tomorrow', until: SAMPLE_NOW + 1000 };
    expect((await run(SAMPLE_ITEMS.mail_row, 'remind', { option })).calls).toEqual([
      ['tool', 'snooze_thread', { ...mail, untilTs: option.until }],
    ]);
    expect((await run(SAMPLE_ITEMS.task, 'complete')).calls).toEqual([
      ['tool', 'tasks_update_card', { cardId: 'card_1', completed: true }],
    ]);
    expect((await run(SAMPLE_ITEMS.task, 'reopen')).calls).toEqual([
      ['tool', 'tasks_update_card', { cardId: 'card_1', completed: false }],
    ]);
    expect((await run(SAMPLE_ITEMS.task, 'remind', { option })).calls).toEqual([
      ['tool', 'tasks_update_card', { cardId: 'card_1', dueIso: new Date(option.until).toISOString() }],
    ]);
  });

  test('a tool that keeps no record gives no Undo', async () => {
    const { outcome } = await run(SAMPLE_ITEMS.mail_row, 'archive', {}, { tool: async () => null });
    expect(outcome).toEqual({ word: 'Archived' });
  });

  test('a new task links back to its item', async () => {
    const { calls } = await run(SAMPLE_ITEMS.fact, 'make_task');
    expect(calls).toEqual([
      [
        'tool',
        'tasks_create_card',
        {
          title: 'The venue can hold 40 people, not 60',
          source: {
            kind: 'email',
            accountId: 'acct_alex',
            threadId: 'thread_1',
            messageId: 'message_1',
            title: 'The venue can hold 40 people, not 60',
          },
        },
      ],
    ]);
    expect(taskSource(SAMPLE_ITEMS.event)).toMatchObject({ kind: 'calendar', eventId: 'event_1' });
    expect(taskSource(SAMPLE_ITEMS.file)).toMatchObject({ kind: 'suggestion' });
    expect(taskTitle(SAMPLE_ITEMS.mail_row)).toBe('Handle mail: Notes from the workshop');
    expect(taskTitle(SAMPLE_ITEMS.draft)).toBe('Send mail: Pilot start date');
    expect(taskTitle(SAMPLE_ITEMS.contact)).toBe('Write to Dana Reyes');
    expect(taskTitle(SAMPLE_ITEMS.file)).toBe('Review Pilot plan.docx');
    expect(taskTitle(SAMPLE_ITEMS.event)).toBe('Prepare: Pilot review');
    expect(taskTitle({ ...SAMPLE_ITEMS.event, facts: { phase: 'past' } })).toBe('Follow up: Pilot review');
  });

  test('Albatross gets the version that the user saw and the words that the user read', async () => {
    const item = { ...SAMPLE_ITEMS.meeting, version: 41 };
    const prepared = await run(item, 'prepare');
    expect(prepared.calls).toEqual([['startObligation', 'ob_prepare', { version: 41 }]]);
    expect(prepared.outcome.workId).toBe('work_9');
    const asked = await run(item, 'ask', { confirmed: true, instruction: ' Bring the old notes. ' });
    expect(asked.calls).toEqual([
      ['startObligation', 'ob_prepare', { version: 41, instruction: 'Bring the old notes.' }],
    ]);
    // An item outside the ledger starts new work with the item in its text.
    const file = await run(SAMPLE_ITEMS.file, 'ask', { confirmed: true, instruction: 'Sum it up.' });
    expect(file.calls[0][0]).toBe('startWork');
    expect(file.calls[0][1]).toStartWith('Sum it up.');
    expect(file.calls[0][1]).toContain('Pilot plan.docx');
  });

  test('the actions that open something', async () => {
    const first = async (item: ItemSubject, id: ItemActionId) => (await run(item, id)).calls[0];
    expect((await first(SAMPLE_ITEMS.needs_you, 'reply'))[0]).toBe('openReply');
    expect((await first(SAMPLE_ITEMS.contact, 'write'))[0]).toBe('write');
    expect(await first(SAMPLE_ITEMS.contact, 'find_mail')).toEqual([
      'findMail',
      'dana@northwind.example.com',
    ]);
    expect(await first(SAMPLE_ITEMS.event, 'join')).toEqual(['openUrl', 'https://meet.example.com/pilot']);
    expect((await first(SAMPLE_ITEMS.event, 'open_event'))[0]).toBe('openEvent');
    expect(await first(SAMPLE_ITEMS.task, 'open_task')).toEqual(['openTask', 'card_1']);
    expect(await first(SAMPLE_ITEMS.agent_result, 'review')).toEqual(['openWork', 'work_1']);
    expect((await first(SAMPLE_ITEMS.jira, 'open_source'))[0]).toBe('openUrl');
    expect(await first(SAMPLE_ITEMS.fact, 'open_mail')).toEqual(['openMail', 'acct_alex', 'thread_1']);
    // The app never pays: it opens the payment page, or the mail when the bill has no link.
    expect(await first({ ...SAMPLE_ITEMS.needs_you, url: 'https://pay.example.com/1' }, 'pay')).toEqual([
      'openUrl',
      'https://pay.example.com/1',
    ]);
    expect(await first(SAMPLE_ITEMS.needs_you, 'sign')).toEqual(['openMail', 'acct_alex', 'thread_1']);
  });
});

describe('an item that changed', () => {
  test('an action without its ids is not offered, and it does not run', async () => {
    const bare: ItemSubject = { kind: 'mail_row', id: 'x', title: 'Notes' };
    for (const id of ['reply', 'archive', 'remind', 'done', 'open_event', 'dismiss'] as const)
      expect(canRunItemAction(bare, id)).toBe(false);
    expect(canRunItemAction(bare, 'ask')).toBe(true);
    await expect(run(bare, 'archive')).rejects.toThrow('This item changed');
  });

  test('a reminder without a time does not run', async () => {
    const { deps, calls } = recorder();
    const item = SAMPLE_ITEMS.needs_you;
    await expect(runItemAction(item, { id: 'remind', ...ITEM_ACTIONS.remind }, deps)).rejects.toThrow(
      'Choose a time',
    );
    expect(calls).toEqual([]);
  });

  test('a failure says what did not happen, then the reason', () => {
    expect(failureText({ id: 'archive', label: 'Archive' }, new Error('You are offline.'))).toBe(
      'Couldn’t archive. You are offline.',
    );
    expect(failureText({ id: 'accept', label: 'Accept' }, new Error('The event is gone.'))).toBe(
      'Couldn’t send your answer. The event is gone.',
    );
    expect(failureText({ id: 'done', label: 'Done' }, null)).toBe(
      'Couldn’t close it. Nothing changed. Try again.',
    );
  });
});
