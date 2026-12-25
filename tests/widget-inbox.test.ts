import { describe, expect, mock, test } from 'bun:test';
import { createWidgetActionPost } from '../app/api/mobile/widget/inbox/action/route';
import { createWidgetInboxDelete, createWidgetInboxGet } from '../app/api/mobile/widget/inbox/route';
import { createWidgetSessionHandlers } from '../app/api/mobile/widget/session/route';
import { AuthRequiredError } from '../lib/auth/current-user';
import { runWidgetAction, type WidgetActionDependencies } from '../lib/mobile/widget/actions';
import {
  loadWidgetInbox,
  mayShowOneTimeCode,
  orderReplies,
  parseWidgetScope,
  type WidgetInboxDependencies,
  type WidgetInboxRow,
  widgetAccountNames,
  widgetRowLimit,
} from '../lib/mobile/widget/inbox';
import {
  endWidgetSession,
  hashWidgetToken,
  issueWidgetSession,
  requireWidgetContext,
  WIDGET_SESSION_MS,
  WIDGET_TOKEN_HEADER,
  type WidgetContext,
  widgetSessionDefaults,
} from '../lib/mobile/widget/session';
import { NEWER_MAIL_TO_CLOSE, type ObligationView } from '../lib/obligations/contract';

// Invented people, companies, and mail only.
const NOW = Date.UTC(2026, 11, 25, 9);
const HOUR = 3_600_000;
const CONTEXT: WidgetContext = {
  userId: 'user-1',
  expiresAt: NOW + HOUR,
  accounts: [
    { id: 'acct-a', email: 'sam@studio.test', name: null },
    { id: 'acct-b', email: 'sam@home.test', name: 'Home' },
  ],
  areas: [{ id: 'area-1', name: 'Kitchen' }],
};

function thread(id: string, extra: Record<string, unknown> = {}) {
  return {
    _id: id,
    account: 'acct-a',
    subject: `Subject ${id}`,
    fromAddress: 'Nadia Fields <nadia@tiles.test>',
    snippet: 'Please look at this.',
    lastDate: NOW - HOUR,
    unread: true,
    labels: ['INBOX'],
    smartCategory: { primary: 'main', secondary: [] },
    ...extra,
  };
}

function item(id: string, extra: Partial<ObligationView> = {}): ObligationView {
  return {
    id,
    kind: 'reply',
    state: 'open',
    source: 'mail',
    sourceKey: `mail:acct-a:${id}`,
    accountId: 'acct-a',
    threadId: id,
    title: `Answer ${id}`,
    asker: 'Nadia Fields',
    due: 'none',
    pushLevel: 'none',
    probability: 0.9,
    createdAt: NOW - HOUR,
    updatedAt: NOW - HOUR,
    ...extra,
  };
}

function inboxDeps(extra: Partial<WidgetInboxDependencies> = {}) {
  return {
    flag: () => false,
    needsYou: mock(async () => ({ enabled: true, timezone: 'UTC', items: [] as ObligationView[] })),
    category: mock(async () => ({ items: [] as any[] })),
    recent: mock(async () => ({ items: [] as any[] })),
    area: mock(async () => ({ page: [] as any[], isDone: true })),
    thread: mock(async (_input: { providerThreadId: string }): Promise<any> => null),
    senderNames: async (_userId: string, rows: any[]) => rows,
    now: () => NOW,
    ...extra,
  };
}

const byCategory = (replies: any[], main: any[]) =>
  mock(async (input: { category: string }) => ({ items: input.category === 'main' ? main : replies }));

describe('widget scope', () => {
  test('reads the four choices and refuses others', () => {
    expect(parseWidgetScope(null)).toEqual({ kind: 'needs_reply' });
    expect(parseWidgetScope('main')).toEqual({ kind: 'main' });
    expect(parseWidgetScope('account:acct:with:colons')).toEqual({ kind: 'account', id: 'acct:with:colons' });
    expect(parseWidgetScope('area:area-1')).toEqual({ kind: 'area', id: 'area-1' });
    for (const wrong of ['noise', 'account:', 'folder:x'])
      expect(() => parseWidgetScope(wrong)).toThrow('scope must be');
  });

  test('keeps the row limit in range', () => {
    expect(widgetRowLimit(null)).toBe(8);
    expect(widgetRowLimit('500')).toBe(12);
    expect(widgetRowLimit('0')).toBe(1);
    expect(widgetRowLimit('many')).toBe(8);
  });

  test('two accounts with one short name show their addresses', () => {
    expect(widgetAccountNames(CONTEXT.accounts).map((account) => account.name)).toEqual([
      'studio.test',
      'Home',
    ]);
    expect(
      widgetAccountNames([
        { id: '1', email: 'a@shared.test', name: null },
        { id: '2', email: 'b@shared.test', name: 'b@shared.test' },
      ]).map((account) => account.name),
    ).toEqual(['a@shared.test', 'b@shared.test']);
  });
});

describe('what the widget shows', () => {
  test('due replies come first, then other replies, then new unread mail', async () => {
    const deps = inboxDeps({
      flag: () => true,
      needsYou: mock(async () => ({
        enabled: true,
        timezone: 'UTC',
        items: [
          item('undated'),
          item('friday', { due: 'soon', dueAt: NOW + 30 * HOUR }),
          item('today', { due: 'today', dueAt: NOW + 2 * HOUR, why: 'The fitter needs a yes by 11.' }),
          item('closed', { state: 'done' }),
          item('invoice', { kind: 'action' }),
          item('slack', { source: 'slack' }),
        ],
      })),
      category: byCategory([], [thread('fresh'), thread('read', { unread: false }), thread('closed')]),
    });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps);
    expect(inbox.rows.map((row) => [row.threadId, row.group, row.action])).toEqual([
      ['today', 'reply', 'done'],
      ['friday', 'reply', 'done'],
      ['undated', 'reply', 'done'],
      ['fresh', 'new', 'archive'],
    ]);
    expect(inbox.count).toBe(3);
    expect(inbox.rows[0]).toMatchObject({
      sender: 'Nadia Fields',
      title: 'Answer today',
      detail: 'The fitter needs a yes by 11.',
      obligationId: 'today',
      dueAt: NOW + 2 * HOUR,
    });
    // The ledger already has the replies, so the older index is not read.
    expect((deps.category as any).mock.calls.map((call: any[]) => call[0].category)).toEqual(['main']);
  });

  test('without the ledger, the reply index gives the rows and the button archives', async () => {
    const deps = inboxDeps({ category: byCategory([thread('ask')], [thread('ask'), thread('fresh')]) });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps);
    expect(inbox.rows.map((row) => [row.threadId, row.group, row.action])).toEqual([
      ['ask', 'reply', 'archive'],
      ['fresh', 'new', 'archive'],
    ]);
    expect(deps.needsYou).not.toHaveBeenCalled();
  });

  // Reply on the widget answers the mail that the row shows, and not a later one.
  test('each row names its newest mail', async () => {
    const deps = inboxDeps({
      category: byCategory(
        [thread('a', { needsReply: true, latestMessageId: 'm-7' })],
        [thread('b', { latestMessageId: 'm-9' }), thread('c')],
      ),
    });
    const page = await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps);
    expect(page.rows.map((row) => [row.threadId, row.messageId])).toEqual([
      ['a', 'm-7'],
      ['b', 'm-9'],
      ['c', undefined],
    ]);
  });

  test('leaves out archived, junk, old, and noise mail', async () => {
    const deps = inboxDeps({
      category: byCategory(
        [thread('archived', { labels: ['CATEGORY_UPDATES'] }), thread('junk', { labels: ['INBOX', 'SPAM'] })],
        [
          thread('old', { lastDate: NOW - 72 * HOUR }),
          thread('noise', { smartCategory: { primary: 'noise', secondary: [] } }),
        ],
      ),
    });
    expect((await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps)).rows).toEqual([]);
  });

  test('Main is one list of unread mail, newest first', async () => {
    const deps = inboxDeps({
      category: byCategory(
        [thread('ask')],
        [thread('older', { lastDate: NOW - 90 * HOUR }), thread('newer'), thread('read', { unread: false })],
      ),
    });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'main' }, 1, deps);
    expect(inbox.rows.map((row) => row.threadId)).toEqual(['newer']);
    expect(inbox.count).toBe(2);
  });

  test('one account reads only that account', async () => {
    const deps = inboxDeps({
      flag: () => true,
      needsYou: mock(async () => ({
        enabled: true,
        timezone: 'UTC',
        items: [item('a'), item('b', { accountId: 'acct-b' })],
      })),
      recent: mock(async () => ({ items: [thread('fresh', { account: 'acct-b' })] })),
    });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'account', id: 'acct-b' }, 8, deps);
    expect(inbox.rows.map((row) => row.id)).toEqual(['acct-b:b', 'acct-b:fresh']);
    expect(deps.category).not.toHaveBeenCalled();
    expect((deps.recent as any).mock.calls[0][0]).toMatchObject({ accountId: 'acct-b' });
  });

  test('one Area shows its own replies and its unread mail', async () => {
    const areaRow = (id: string, extra = {}) => ({
      ...thread(id, extra),
      _id: undefined,
      account: undefined,
      providerThreadId: id,
      accountId: 'acct-a',
    });
    const area = mock(async () => ({
      page: [areaRow('mine', { unread: false }), areaRow('fresh')],
      isDone: false,
    }));
    const deps = inboxDeps({
      flag: () => true,
      area,
      needsYou: mock(async () => ({ enabled: true, timezone: 'UTC', items: [item('mine'), item('other')] })),
    });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'area', id: 'area-1' }, 8, deps);
    expect(inbox.rows.map((row) => row.threadId)).toEqual(['mine', 'fresh']);
    // The Area has older conversations, and a reply can wait in one of them.
    expect(inbox).toMatchObject({ count: 1, more: true });
    const all = { ...deps, area: mock(async () => ({ page: [areaRow('mine')], isDone: true })) };
    expect(await loadWidgetInbox(CONTEXT, { kind: 'area', id: 'area-1' }, 8, all)).toMatchObject({
      count: 1,
      more: false,
    });
  });

  test('one account leaves out a reply whose conversation is archived', async () => {
    const archived = { account: 'acct-b', labels: ['CATEGORY_PERSONAL'] };
    const reply = (id: string) => item(id, { accountId: 'acct-b' });
    const older: Record<string, any> = {
      'old-archived': thread('old-archived', archived),
      'old-kept': thread('old-kept', { account: 'acct-b' }),
    };
    const deps = inboxDeps({
      flag: () => true,
      needsYou: mock(async () => ({
        enabled: true,
        timezone: 'UTC',
        items: ['kept', 'archived', 'old-kept', 'old-archived', 'unknown'].map(reply),
      })),
      recent: mock(async () => ({
        items: [thread('kept', { account: 'acct-b' }), thread('archived', archived)],
      })),
      thread: mock(async (input: { providerThreadId: string }) => older[input.providerThreadId] ?? null),
    });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'account', id: 'acct-b' }, 8, deps);
    expect(inbox.rows.map((row) => row.threadId).sort()).toEqual(['kept', 'old-kept', 'unknown']);
    expect(inbox.count).toBe(3);
    // The recent mail already says where two of them are.
    expect((deps.thread as any).mock.calls.map((call: any[]) => call[0])).toEqual(
      ['old-kept', 'old-archived', 'unknown'].map((providerThreadId) => ({
        userId: 'user-1',
        accountId: 'acct-b',
        providerThreadId,
      })),
    );
    // Needs reply is the list of Needs you, where archive does not close a reply.
    const all = await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps);
    expect(all.count).toBe(5);
  });

  test('an account or Area that is gone says so and reads no mail', async () => {
    const deps = inboxDeps();
    for (const scope of [
      { kind: 'account', id: 'acct-of-someone-else' },
      { kind: 'area', id: 'area-9' },
    ] as const) {
      const inbox = await loadWidgetInbox(CONTEXT, scope, 8, deps);
      expect(inbox).toMatchObject({ available: false, rows: [], count: 0 });
    }
    expect(deps.recent).not.toHaveBeenCalled();
    expect(deps.area).not.toHaveBeenCalled();
  });

  test('says when there are more replies than it read', async () => {
    const deps = inboxDeps({
      category: mock(async (input: { category: string }) =>
        input.category === 'main' ? { items: [] } : { items: [thread('ask')], nextCursor: 'next' },
      ),
    });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps);
    expect(inbox).toMatchObject({ count: 1, more: true });
  });

  test('a due day without a time sorts after a time today and before later days', () => {
    const row = (id: string, extra: Partial<WidgetInboxRow>) =>
      ({ id, date: NOW, ...extra }) as WidgetInboxRow;
    expect(
      orderReplies(
        [
          row('later', { due: 'later' }),
          row('soon', { due: 'soon' }),
          row('day', { due: 'today' }),
          row('late', { due: 'today', dueAt: NOW - HOUR }),
        ],
        NOW,
        'UTC',
      ).map((entry) => entry.id),
    ).toEqual(['late', 'day', 'soon', 'later']);
  });

  test('late in the evening, "today" ends at midnight of the person, before a time tomorrow', async () => {
    // 23:00 in London, 18:00 in New York.
    const evening = Date.UTC(2026, 11, 25, 23);
    const order = async (timezone: string) => {
      const deps = inboxDeps({
        flag: () => true,
        now: () => evening,
        needsYou: mock(async () => ({
          enabled: true,
          timezone,
          items: [
            item('two-in-the-night', { due: 'soon', dueAt: evening + 3 * HOUR }),
            item('morning', { due: 'soon', dueAt: evening + 9 * HOUR }),
            item('day', { due: 'today' }),
          ],
        })),
      });
      const inbox = await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps);
      return inbox.rows.map((row) => row.threadId);
    };
    expect(await order('Europe/London')).toEqual(['day', 'two-in-the-night', 'morning']);
    // In New York, that first time is still today, and the day ends after it.
    expect(await order('America/New_York')).toEqual(['two-in-the-night', 'day', 'morning']);
  });
});

describe('replies without the Needs you ledger', () => {
  test('a reply that is due today comes before a newer one, while that is still true', async () => {
    const reply = (id: string, due: string, evaluatedHoursAgo: number, sentHoursAgo: number) =>
      thread(id, {
        lastDate: NOW - sentHoursAgo * HOUR,
        jev: { due, evaluatedAt: NOW - evaluatedHoursAgo * HOUR, obligations: [{ kind: 'reply' }] },
      });
    const deps = inboxDeps({
      category: byCategory(
        [reply('newest', 'none', 1, 1), reply('old', 'today', 100, 100), reply('due', 'today', 5, 5)],
        [],
      ),
    });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps);
    expect(inbox.rows.map((row) => [row.threadId, row.due])).toEqual([
      ['due', 'today'],
      ['newest', undefined],
      ['old', undefined],
    ]);
    // The phone knows its time zone, so it needs the time of the answer.
    expect(inbox.rows[0].dueSetAt).toBe(NOW - 5 * HOUR);
    expect(inbox.rows[1]).not.toHaveProperty('dueSetAt');
  });

  test('an item of a disconnected account does not show', async () => {
    const deps = inboxDeps({
      flag: () => true,
      needsYou: mock(async () => ({
        enabled: true,
        timezone: 'UTC',
        items: [item('gone', { accountId: 'acct-old' }), item('kept')],
      })),
    });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps);
    expect(inbox.rows.map((row) => row.threadId)).toEqual(['kept']);
  });

  test('mail of a disconnected account does not show and does not count', async () => {
    const mail = [thread('gone', { account: 'acct-old' }), thread('kept')];
    const deps = inboxDeps({ category: byCategory(mail, mail) });
    for (const kind of ['main', 'needs_reply'] as const) {
      const inbox = await loadWidgetInbox(CONTEXT, { kind }, 8, deps);
      expect(inbox.rows.map((row) => row.threadId)).toEqual(['kept']);
      expect(inbox.count).toBe(1);
    }
  });
});

describe('one-time codes never show', () => {
  test('finds a code in the visible text', () => {
    for (const title of [
      'Your verification code is 482913',
      '482 913 is your sign-in code',
      'Security alert: use PIN 4471',
      'Your code is 482913',
      '4821 is your Northwind code',
      'Enter this login code: G7K2Q9',
      'Here is your code KTX-RWM',
      'Enter 482910 to confirm your identity',
      'G-482913 is your verification code',
      'MFA 482913',
      '482 910 to verify it’s you',
      '482910',
      'Your verification code is #482913',
      'Your code is #482913',
      'Northwind sign-in code: # 482 913',
      '#482913 is your code',
      'Your code: 4 8 2 9 1 3',
      'Your code is KXRTWM',
      'KXRTWM is your Northwind code',
      'Enter KXRTWM to confirm your identity',
      'Your code is a7k2q9',
      'Your Northwind code. Thank you for the visit today, and here is the number that you asked for: 482913',
    ])
      expect(mayShowOneTimeCode({ title }), title).toBe(true);
    for (const title of [
      'Order 48291 has shipped',
      'Confirm order 48213 for Friday',
      'Use the 2026 plan',
      'Booking confirmation for 14 March 2026',
      'Access to the garden in 2027',
      'Can you confirm the 2026 plan?',
      'Security review notes',
      'Code review for the garden plan (#4821)',
      'Order confirmation #48213',
      'Ticket #4821: the sign-in page is slow',
      'The code is ready for the garden page',
      'The code is LIVE now, order #48213',
      'PLEASE confirm your address for the tiles',
      'Our dress code for the party, the venue, and the parking for 2400 guests',
    ])
      expect(mayShowOneTimeCode({ title }), title).toBe(false);
  });

  test('the name of the sender counts, because the widget shows it', () => {
    expect(mayShowOneTimeCode({ title: 'Hello', from: 'Login code 482913' })).toBe(true);
    expect(mayShowOneTimeCode({ title: '482913', from: 'Northwind sign-in <no-reply@northwind.test>' })).toBe(
      true,
    );
  });

  test('drops code mail from both groups, by category and by text', async () => {
    const code = { subject: 'Your verification code', snippet: 'Use 482913 to sign in to Northwind.' };
    const deps = inboxDeps({
      flag: () => true,
      needsYou: mock(async () => ({
        enabled: true,
        timezone: 'UTC',
        items: [
          item('typed', { kind: 'code', code: { value: '482913' } }),
          item('asked', { title: 'Send the login code 482913' }),
          // The words say nothing, but the mail itself is a sign-in mail.
          item('quiet', { threadId: 'filed', title: 'Finish the step from this morning' }),
        ],
      })),
      category: byCategory(
        [],
        [
          thread('text', code),
          // The provider can send the code with an entity between the digits.
          thread('entity', { subject: 'Hello', snippet: 'Your code is 482&nbsp;913' }),
          thread('filed', { smartCategory: { primary: 'main', secondary: ['codes'] } }),
        ],
      ),
    });
    const inbox = await loadWidgetInbox(CONTEXT, { kind: 'needs_reply' }, 8, deps);
    expect(inbox.rows).toEqual([]);
    expect(JSON.stringify(inbox)).not.toContain('482913');
  });
});

const PRESS = '3F2504E0-4F89-41D3-9A0C-0305E82C3301';
const BATCH = 'inbox-widget:3f2504e0-4f89-41d3-9a0c-0305e82c3301';

function actionDeps(extra: Partial<WidgetActionDependencies> = {}, record: any = {}) {
  return {
    obligations: {
      flag: () => true,
      get: mock(async () => ({ obligation: item('ob-1'), undo: null, ...record })),
      act: mock(async () => ({ ok: true, obligation: item('ob-1'), undoUntil: NOW + 10_000 })),
      correctionFor: () => ({}),
      cancelSend: mock(async () => true),
    } as any,
    invoke: mock(async () => ({ ok: true, operationId: 'op-1' })),
    operations: mock(async () => [{ _id: 'op-1', tool: 'archive_thread' }]),
    ...extra,
  };
}

describe('widget actions', () => {
  test('Done closes the reply item and gives an Undo', async () => {
    const deps = actionDeps();
    expect(await runWidgetAction(CONTEXT, { action: 'done', obligationId: 'ob-1' }, deps)).toEqual({
      ok: true,
      undo: { obligationId: 'ob-1', until: NOW + 10_000 },
      undoForMs: 10_000,
    });
    expect(deps.obligations.act).toHaveBeenCalledWith({ userId: 'user-1', id: 'ob-1', action: 'done' });
    expect(deps.invoke).not.toHaveBeenCalled();
  });

  test('a second Done is not a failure, and a server fault is', async () => {
    const closed = actionDeps();
    closed.obligations.act = mock(async () => ({ ok: false, error: 'closed' })) as any;
    expect(await runWidgetAction(CONTEXT, { action: 'done', obligationId: 'ob-1' }, closed)).toEqual({
      ok: true,
    });
    const fault = actionDeps();
    fault.obligations.act = mock(async () => ({ ok: false, error: 'unknown' })) as any;
    await expect(runWidgetAction(CONTEXT, { action: 'done', obligationId: 'ob-1' }, fault)).rejects.toThrow(
      'did not complete',
    );
  });

  test('Done on a row with an older mail closes nothing, so the row comes back', async () => {
    const deps = actionDeps();
    deps.obligations.get = mock(async () => ({ obligation: item('ob-1', { messageId: 'm2' }) })) as any;
    const done = (messageId: string) =>
      runWidgetAction(CONTEXT, { action: 'done', obligationId: 'ob-1', messageId }, deps);
    await expect(done('m1')).rejects.toThrow(NEWER_MAIL_TO_CLOSE);
    expect(deps.obligations.act).not.toHaveBeenCalled();
    expect(await done('m2')).toMatchObject({ ok: true });
  });

  test('Archive moves one conversation of a connected account', async () => {
    const deps = actionDeps();
    const archive = { action: 'archive', accountId: 'acct-a', threadId: 't-1', pressId: PRESS };
    expect(await runWidgetAction(CONTEXT, archive, deps)).toEqual({
      ok: true,
      undo: { pressId: PRESS },
      undoForMs: 10_000,
    });
    expect(deps.invoke).toHaveBeenCalledWith(
      'archive_thread',
      { account: 'acct-a', threadId: 't-1' },
      'user-1',
      BATCH,
    );
    const before = actionDeps({ invoke: mock(async () => ({ ok: true })) });
    expect(await runWidgetAction(CONTEXT, archive, before)).toEqual({ ok: true });
    await expect(runWidgetAction(CONTEXT, { ...archive, accountId: 'acct-z' }, deps)).rejects.toThrow(
      'not connected',
    );
    await expect(runWidgetAction(CONTEXT, { ...archive, pressId: 'turn-1' }, deps)).rejects.toThrow();
  });

  test('Undo finds an archive by its press, also when the answer was lost', async () => {
    const deps = actionDeps();
    await runWidgetAction(CONTEXT, { action: 'undo', pressId: PRESS }, deps);
    expect(deps.operations).toHaveBeenCalledWith('user-1', BATCH);
    expect(deps.invoke).toHaveBeenCalledWith('undo_operation', { operationId: 'op-1' }, 'user-1');

    // Nothing arrived, or the batch has another kind of change.
    for (const operations of [[], [{ _id: 'op-2', tool: 'create_event' }]]) {
      const other = actionDeps({ operations: mock(async () => operations) });
      await expect(runWidgetAction(CONTEXT, { action: 'undo', pressId: PRESS }, other)).rejects.toThrow(
        'did not make this change',
      );
      expect(other.invoke).not.toHaveBeenCalled();
    }
    // The id of an operation alone is not enough: the app makes operations too.
    await expect(runWidgetAction(CONTEXT, { action: 'undo', operationId: 'op-1' }, deps)).rejects.toThrow();
  });

  test('Undo reverses a Done, and not a choice that the person made in the app', async () => {
    const undo = { until: NOW, pendingId: null };
    const deps = actionDeps({}, { obligation: item('ob-1', { state: 'done' }), undo });
    await runWidgetAction(CONTEXT, { action: 'undo', obligationId: 'ob-1' }, deps);
    expect(deps.obligations.act).toHaveBeenCalledWith({
      userId: 'user-1',
      id: 'ob-1',
      action: 'undo',
      undoUntil: NOW,
    });
    for (const state of ['snoozed', 'dismissed', 'resolved', 'open'] as const) {
      const other = actionDeps({}, { obligation: item('ob-1', { state }), undo });
      await expect(runWidgetAction(CONTEXT, { action: 'undo', obligationId: 'ob-1' }, other)).rejects.toThrow(
        'Open Albatross',
      );
      expect(other.obligations.act).not.toHaveBeenCalled();
    }
  });

  test('Undo names the Done that the widget showed', async () => {
    const record = { obligation: item('ob-1', { state: 'done' }), undo: { until: NOW, pendingId: null } };
    // The widget sends each value as text.
    for (const until of [NOW, String(NOW)]) {
      const deps = actionDeps({}, record);
      const press = { action: 'undo', obligationId: 'ob-1', until };
      expect(await runWidgetAction(CONTEXT, press, deps)).toEqual({ ok: true });
    }
    // The person did it again in the app: that is a different Done.
    const later = actionDeps({}, record);
    const old = { action: 'undo', obligationId: 'ob-1', until: String(NOW - 5_000) };
    await expect(runWidgetAction(CONTEXT, old, later)).rejects.toThrow('Open Albatross');
    expect(later.obligations.act).not.toHaveBeenCalled();
    // A Later that comes between the check and the write stays.
    const race = actionDeps({}, record);
    race.obligations.act = mock(async () => ({ ok: false, error: 'undo_changed' })) as any;
    await expect(runWidgetAction(CONTEXT, { action: 'undo', obligationId: 'ob-1' }, race)).rejects.toThrow(
      'This item changed again',
    );
  });

  test('a reply that the app sends during the Undo stays in the outbox', async () => {
    const deps = actionDeps();
    let reads = 0;
    deps.obligations.get = mock(async () => ({
      obligation: item('ob-1', { state: 'done' }),
      undo: { until: NOW, pendingId: reads++ ? 'mail-1' : null },
    })) as any;
    await expect(runWidgetAction(CONTEXT, { action: 'undo', obligationId: 'ob-1' }, deps)).rejects.toThrow(
      'Open Albatross',
    );
    expect(deps.obligations.cancelSend).not.toHaveBeenCalled();
    expect(deps.obligations.act).not.toHaveBeenCalled();
  });

  test('it cannot recall a sent reply, close other work, or do an unknown action', async () => {
    const sent = actionDeps(
      {},
      { obligation: item('ob-1', { state: 'done' }), undo: { until: NOW, pendingId: 'mail-1' } },
    );
    await expect(runWidgetAction(CONTEXT, { action: 'undo', obligationId: 'ob-1' }, sent)).rejects.toThrow(
      'Open Albatross',
    );
    expect(sent.obligations.cancelSend).not.toHaveBeenCalled();
    const slack = actionDeps({}, { obligation: item('ob-1', { source: 'slack' }) });
    await expect(runWidgetAction(CONTEXT, { action: 'done', obligationId: 'ob-1' }, slack)).rejects.toThrow(
      'not in the Inbox widget',
    );
    for (const body of [{ action: 'send', obligationId: 'ob-1' }, { action: 'trash', threadId: 't' }, null])
      await expect(runWidgetAction(CONTEXT, body, actionDeps())).rejects.toThrow();
  });
});

const TOKEN = `wgt_${'a'.repeat(43)}`;
const withToken = (token: string) =>
  new Request('https://mail.example.test/api/mobile/widget/inbox', {
    headers: { [WIDGET_TOKEN_HEADER]: token },
  });

describe('widget sign-in', () => {
  test('stores the hash of a random token, never the token', async () => {
    const create = mock(async (_input: any) => undefined);
    const session = await issueWidgetSession(
      { userId: 'user-1', deviceId: 'device-01' },
      { ...widgetSessionDefaults, create, now: () => NOW },
    );
    expect(session.token).toMatch(/^wgt_[A-Za-z0-9_-]{43}$/);
    expect(session.expiresAt).toBe(NOW + WIDGET_SESSION_MS);
    const stored = create.mock.calls[0][0];
    expect(stored.tokenHash).toBe(hashWidgetToken(session.token));
    expect(JSON.stringify(stored)).not.toContain(session.token);
  });

  test('refuses a missing, malformed, or unknown token', async () => {
    const read = mock(async () => null);
    for (const token of ['', 'wgt_short', `${TOKEN}x`])
      await expect(requireWidgetContext(withToken(token), read)).rejects.toThrow('sign in');
    expect(read).not.toHaveBeenCalled();
    await expect(requireWidgetContext(withToken(TOKEN), read)).rejects.toThrow('sign in');
    expect(read).toHaveBeenCalledWith(hashWidgetToken(TOKEN));
    expect(await requireWidgetContext(withToken(TOKEN), async () => CONTEXT)).toBe(CONTEXT);
  });
});

describe('widget routes', () => {
  test('the inbox route passes the scope and the limit, and is never cached', async () => {
    const load = mock(async (..._args: any[]) => ({ version: 1, rows: [] }));
    const get = createWidgetInboxGet({ context: async () => CONTEXT, load });
    const response = await get(
      new Request('https://mail.example.test/api/mobile/widget/inbox?scope=account:acct-a&limit=4'),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('cache-control')).toBe('no-store');
    expect(load).toHaveBeenCalledWith(CONTEXT, { kind: 'account', id: 'acct-a' }, 4);
  });

  test('sign-out ends the token with the token itself', async () => {
    const revoke = mock(async () => undefined);
    const end = createWidgetInboxDelete((request) => endWidgetSession(request, revoke));
    expect((await end(withToken(TOKEN))).status).toBe(200);
    expect(revoke).toHaveBeenCalledWith(hashWidgetToken(TOKEN));
    expect((await end(withToken(''))).status).toBe(401);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  test('wrong tokens from one address do not stop the sign-out of another phone', async () => {
    const revoke = mock(async () => undefined);
    const end = createWidgetInboxDelete((request) => endWidgetSession(request, revoke));
    const from = (address: string, token: string) =>
      new Request('https://mail.example.test/api/mobile/widget/inbox', {
        method: 'DELETE',
        headers: { [WIDGET_TOKEN_HEADER]: token, 'x-real-ip': address },
      });
    const statuses = new Set<number>();
    for (let index = 0; index < 301; index += 1) statuses.add((await end(from('192.0.2.1', 'wrong'))).status);
    expect([...statuses]).toEqual([401, 429]);
    expect((await end(from('192.0.2.1', TOKEN))).status).toBe(429);
    expect((await end(from('192.0.2.2', TOKEN))).status).toBe(200);
    expect(revoke).toHaveBeenCalledTimes(1);
  });

  test('a request without a widget token gets 401 with its own code', async () => {
    for (const handler of [createWidgetInboxGet(), createWidgetActionPost()]) {
      const response = await handler(
        new Request('https://mail.example.test/api/mobile/widget/inbox', { headers: {} }),
      );
      expect(response.status).toBe(401);
      expect((await response.json()).error.code).toBe('WIDGET_SIGN_IN');
    }
  });

  test('the action route runs one action, and a wrong body gets 400', async () => {
    const deps = { context: async () => CONTEXT, rateLimit: mock(async () => undefined) };
    const post = (body: unknown) =>
      new Request('https://mail.example.test/api/mobile/widget/inbox/action', {
        method: 'POST',
        body: JSON.stringify(body),
      });
    const run = mock(async (..._args: any[]) => ({ ok: true }));
    const ok = await createWidgetActionPost({ ...deps, run })(post({ action: 'done', obligationId: 'x' }));
    expect(ok.status).toBe(200);
    expect(run).toHaveBeenCalledWith(CONTEXT, { action: 'done', obligationId: 'x' });
    expect(deps.rateLimit).toHaveBeenCalled();
    const wrong = await createWidgetActionPost({ ...deps, run: runWidgetAction })(post({ action: 'send' }));
    expect(wrong.status).toBe(400);
  });

  test('only the signed-in app makes a widget token', async () => {
    const sessions = {
      ...widgetSessionDefaults,
      create: mock(async () => undefined),
    };
    const user = { userId: 'user-1', email: 'sam@studio.test', name: 'Sam', source: 'clerk' as const };
    const deps = { requireCurrentUser: async () => user, rateLimit: mock(async () => undefined), sessions };
    const request = (method: string, body: unknown) =>
      new Request('https://mail.example.test/api/mobile/widget/session', {
        method,
        body: JSON.stringify(body),
      });
    const handlers = createWidgetSessionHandlers(deps as any);
    const made = await handlers.POST(request('POST', { deviceID: 'device-01' }));
    expect(made.status).toBe(200);
    expect(made.headers.get('cache-control')).toBe('no-store');
    expect((await made.json()).token).toMatch(/^wgt_/);
    expect((await handlers.POST(request('POST', {}))).status).toBe(400);

    const signedOut = createWidgetSessionHandlers({
      ...deps,
      requireCurrentUser: async () => {
        throw new AuthRequiredError('Sign in first.');
      },
    } as any);
    expect((await signedOut.POST(request('POST', { deviceID: 'device-01' }))).status).toBe(401);
  });
});
