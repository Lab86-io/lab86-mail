import { afterAll, afterEach, beforeAll, describe, expect, test } from 'bun:test';
import { JSDOM } from 'jsdom';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { DelegateDialog } from '../components/item-actions/ItemDialogs';
import { entryActions, laterFor } from '../components/needs-you/entryActions';
import {
  arrivalSentence,
  NeedsYouToast,
  newArrivals,
  putOffArrival,
} from '../components/needs-you/NeedsYouArrivals';
import { ObligationDetail } from '../components/needs-you/NeedsYouDetail';
import { dueSentenceWord, joinedWords, NeedsYouRow, rowWords } from '../components/needs-you/NeedsYouRow';
import { mailThreadOf } from '../components/needs-you/NeedsYouSurface';
import {
  NEEDS_YOU_ROW_CAP,
  type NeedsYouNotifier,
  NeedsYouView,
  type NeedsYouViewProps,
  summaryRest,
} from '../components/needs-you/NeedsYouView';
import { needsYouExtras } from '../components/needs-you/useNeedsYou';
import type { NotificationItem } from '../components/notifications/model';
import { bellWords } from '../components/shell/NotificationCenter';
import { SHORTCUTS } from '../components/shell/ShortcutsSheet';
import { useApprovalDecisions } from '../lib/albatross/approval-decision';
import type {
  ObligationAction,
  ObligationAlbatrossResponse,
  ObligationView,
} from '../lib/obligations/contract';
import { NEWER_MAIL, NEWER_MAIL_TO_CLOSE, UNDO_WINDOW_MS } from '../lib/obligations/contract';
import {
  NEEDS_YOU_FIXTURE_NOW,
  NEEDS_YOU_FIXTURE_TIMEZONE,
  needsYouApprovalFixture,
  needsYouFixture,
} from '../lib/obligations/fixtures';
import type { NeedsYouEntry } from '../lib/obligations/groups';

/* The Needs you page (docs/needs-you-phase-1.md, W2 and W3). */

const NOW = NEEDS_YOU_FIXTURE_NOW;
const TZ = NEEDS_YOU_FIXTURE_TIMEZONE;
const fixture = needsYouFixture(NOW, TZ);
const extras = fixture.extras as unknown as NotificationItem[];
const doc = (html: string) => new JSDOM(html).window.document;
const byId = (id: string) => fixture.items.find((item) => item.id === id) as ObligationView;

interface Harness {
  props: NeedsYouViewProps;
  actions: { id: string; action: ObligationAction }[];
  replies: { id: string; body: string }[];
  toasts: { kind: string; title: string; description?: string; until?: number }[];
  undo: (() => Promise<void>) | null;
  copied: string[];
  /** The items that went to an Albatross, their instructions, and the threads the view opened. */
  started: string[];
  instructions: (string | undefined)[];
  opened: string[];
}

function harness(overrides: Partial<NeedsYouViewProps> = {}): Harness {
  const actions: Harness['actions'] = [];
  const replies: Harness['replies'] = [];
  const toasts: Harness['toasts'] = [];
  const copied: string[] = [];
  const started: string[] = [];
  const instructions: Harness['instructions'] = [];
  const opened: string[] = [];
  const state: Harness = {
    actions,
    replies,
    toasts,
    undo: null,
    copied,
    started,
    instructions,
    opened,
    props: {} as NeedsYouViewProps,
  };
  const notify: NeedsYouNotifier = {
    undo: ({ title, description, until, onUndo }) => {
      toasts.push({ kind: 'undo', title, description, until });
      state.undo = onUndo;
    },
    info: (title, description) => toasts.push({ kind: 'info', title, description }),
    error: (title) => toasts.push({ kind: 'error', title }),
  };
  state.props = {
    items: fixture.items,
    extras,
    timezone: TZ,
    now: NOW,
    notify,
    copyText: async (text) => {
      copied.push(text);
    },
    onObligationAction: async (obligation, action) => {
      actions.push({ id: obligation.id, action });
      const at = NOW + 60_000;
      const next: ObligationView =
        action.action === 'undo'
          ? { ...byId(obligation.id), updatedAt: at }
          : action.action === 'later'
            ? { ...obligation, state: 'snoozed', snoozedUntil: action.until, updatedAt: at }
            : {
                ...obligation,
                state: action.action === 'not_mine' ? 'dismissed' : 'done',
                closedAt: at,
                closeReason:
                  action.action === 'not_mine'
                    ? 'not_mine'
                    : obligation.kind === 'reply'
                      ? 'user_done_no_reply'
                      : 'user_done',
                updatedAt: at,
              };
      // As the server: an undo and a calendar answer have no undo window.
      return {
        obligation: next,
        undoUntil:
          action.action === 'undo' || action.action === 'rsvp' ? undefined : Date.now() + UNDO_WINDOW_MS,
      };
    },
    onLoadDraft: async (obligation) => {
      const draft = fixture.drafts[obligation.id];
      if (!draft) throw new Error('No draft.');
      return { draft };
    },
    onSendReply: async (obligation, body) => {
      replies.push({ id: obligation.id, body });
      const at = NOW + 60_000;
      return {
        obligation: { ...obligation, state: 'done', closedAt: at, closeReason: 'sent_reply', updatedAt: at },
        undoUntil: Date.now() + UNDO_WINDOW_MS,
      };
    },
    onOpenSource: () => {},
    onAlbatrossAction: () => {},
    onStartAlbatross: async (obligation, instruction): Promise<ObligationAlbatrossResponse> => {
      started.push(obligation.id);
      instructions.push(instruction);
      const workId = obligation.workId ?? 'work_new';
      return {
        workId,
        created: !obligation.workId,
        obligation: { ...obligation, workId, updatedAt: NOW + 60_000 },
      };
    },
    onOpenWork: (workId) => {
      opened.push(workId);
    },
    onOpenActivity: () => {},
    ...overrides,
  };
  return state;
}

/* The interactive tests mount with react-test-renderer. The Later menu (Radix)
 * listens on `document`, so a window stands in for the browser while they run. */
const globals = globalThis as unknown as Record<string, unknown>;
const saved: Record<string, unknown> = {};
function useBrowserGlobals() {
  beforeAll(() => {
    const dom = new JSDOM('<!doctype html><html><body></body></html>');
    for (const name of ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT'])
      saved[name] = globals[name];
    globals.window = dom.window;
    globals.document = dom.window.document;
    globals.navigator = dom.window.navigator;
    globals.IS_REACT_ACT_ENVIRONMENT = true;
  });
  afterAll(() => {
    for (const name of ['window', 'document', 'navigator', 'IS_REACT_ACT_ENVIRONMENT']) {
      if (saved[name] === undefined) delete globals[name];
      else globals[name] = saved[name];
    }
  });
}

const mount = async (props: NeedsYouViewProps) => {
  let renderer!: ReactTestRenderer;
  await act(async () => {
    renderer = create(<NeedsYouView {...props} />);
  });
  return renderer;
};
const rowButton = (renderer: ReactTestRenderer, id: string) =>
  renderer.root
    .findAll((node) => node.type === 'li' && node.props['data-needs-you-row'] === id)[0]
    .findAllByType('button')[0];
const buttonNamed = (renderer: ReactTestRenderer, label: string): ReactTestInstance =>
  renderer.root
    .findByProps({ 'aria-label': 'Details' })
    .findAll(
      (node) =>
        node.type === 'button' &&
        (node.props.children === label ||
          (Array.isArray(node.props.children) && node.props.children[0] === label)),
    )[0];
/** "Ask Albatross to handle it" in the detail, then the press in its dialog. */
const askFor = async (renderer: ReactTestRenderer, instruction: string) => {
  await act(async () => buttonNamed(renderer, 'Ask Albatross to handle it').props.onClick());
  await act(async () => renderer.root.findByType(DelegateDialog).props.onStart(instruction));
};
interface KeyEvent {
  key: string;
  metaKey: boolean;
  ctrlKey: boolean;
  altKey: boolean;
  target: unknown;
  prevented?: boolean;
  preventDefault(): void;
}
const key = (value: string, extra: Partial<KeyEvent> = {}): KeyEvent => {
  const event: KeyEvent = {
    key: value,
    metaKey: false,
    ctrlKey: false,
    altKey: false,
    target: null,
    ...extra,
    preventDefault() {
      event.prevented = true;
    },
  };
  return event;
};

describe('Home and the page read as one list', () => {
  const slack: ObligationView = {
    ...byId('ob_sow'),
    id: 'ob_slack',
    sourceKey: 'slack:launch:1',
    source: 'slack',
    sourceLabel: '#launch',
    threadId: undefined,
    accountId: undefined,
    draftReady: false,
    excerpt: undefined,
    url: 'https://northwind.slack.example.com/archives/1',
    title: 'Which logo goes on the sign?',
    dueAt: undefined,
    due: 'today',
    pushLevel: 'none',
  };
  const review: ObligationView = {
    ...slack,
    id: 'ob_review',
    sourceKey: 'github:1',
    source: 'github',
    kind: 'action',
    title: 'Review: Move the invoice export to the new queue.',
    due: 'later',
  };

  test('a row has the short title of Home, and a due day of today has one colour', () => {
    const page = doc(
      renderToStaticMarkup(<NeedsYouView {...harness({ items: [slack, review], extras: [] }).props} />),
    );
    expect(page.body.textContent).toContain('Move the invoice export to the new queue');
    expect(page.body.textContent).not.toContain('Review: Move');
    const [today, later] = [...page.querySelectorAll('[data-needs-you-due]')];
    expect(today.textContent).toBe('Due today');
    expect(today.className).toContain('--color-accent-2');
    expect(later.textContent).toBe('Due later');
    expect(later.className).not.toContain('--color-accent');
  });

  test('the counts leave out a zero', () => {
    expect(summaryRest({ now: 0, open: 7, closedToday: 0 })).toBe('7 open');
    expect(summaryRest({ now: 3, open: 19, closedToday: 5 })).toBe(', 19 open, 5 closed today');
    expect(summaryRest({ now: 2, open: 2, closedToday: 0 })).toBe('');
    expect(summaryRest({ now: 0, open: 0, closedToday: 0 })).toBe('');
  });

  const detailOf = (item: ObligationView) => {
    const noop = () => {};
    return doc(
      renderToStaticMarkup(
        <ObligationDetail
          obligation={item}
          now={NOW}
          timezone={TZ}
          busy={false}
          error={null}
          copied={false}
          laterOpen={false}
          laterOptions={laterFor(item, { now: NOW, timezone: TZ })}
          onLaterOpenChange={noop}
          onDone={noop}
          onLater={noop}
          onNotMine={noop}
          onSendReply={noop}
          onDraftChange={noop}
          onCopy={noop}
          onOpenSource={noop}
          onRsvp={noop}
          actions={entryActions(
            { type: 'obligation', id: item.id, obligation: item },
            { now: NOW, timezone: TZ },
          )}
          onAction={noop}
          onOpenWork={noop}
        />,
      ),
    );
  };

  test('a Slack item without its words has no empty card, and one way to Slack', () => {
    const page = detailOf(slack);
    expect(page.body.textContent).not.toContain('The message is in Slack');
    expect(page.body.textContent).not.toContain('From Slack');
    expect(page.querySelectorAll('[data-needs-you-open-in]')).toHaveLength(0);
    const buttons = [...page.querySelectorAll('button')].map((button) => button.textContent);
    expect(buttons).toEqual([
      'Reply in Slack',
      'Done',
      'Remind me',
      'Not mine',
      'Ask Albatross to handle it',
    ]);
    // When the first button does something else, the way to the source stays.
    const mail = detailOf({ ...byId('ob_sow'), excerpt: undefined });
    expect(mail.body.textContent).toContain('Open in Mail');
    expect(mail.body.textContent).not.toContain('From the mail');
  });

  test('the detail has the short title too', () => {
    expect(detailOf(review).querySelector('h2')?.textContent).toBe(
      'Move the invoice export to the new queue',
    );
  });
});

describe('the due words of a row', () => {
  test('a row writes a due word in the same form as the page and the toast', () => {
    expect(dueSentenceWord({ kind: 'action' }, 'Soon')).toBe('Due soon');
    expect(dueSentenceWord({ kind: 'action' }, 'Later')).toBe('Due later');
    expect(dueSentenceWord({ kind: 'action' }, 'Fri')).toBe('Due Friday');
    expect(dueSentenceWord({ kind: 'action' }, 'Today 6:40 PM')).toBe('Due today, 6:40 PM');
  });
});

describe('the list', () => {
  const html = renderToStaticMarkup(<NeedsYouView {...harness().props} />);
  const page = doc(html);

  const rowText = (id: string) => page.querySelector(`[data-needs-you-row="${id}"]`)?.textContent ?? '';

  test('shows the groups in order with their counts, and the summary line', () => {
    const heads = [...page.querySelectorAll('h2')].map((node) => node.textContent);
    expect(heads).toEqual([
      'Now3',
      'Today7',
      'This week6',
      'After this week1',
      'No due date1',
      'Waiting on others1',
      'Closed today5',
    ]);
    expect(page.querySelector('header p')?.textContent).toBe('3 now, 19 open, 5 closed today');
    expect(html).toContain('Activity history');
  });

  test('the code is the row, in large tabular type, and the closed group starts collapsed', () => {
    const code = page.querySelector('[data-needs-you-code]');
    expect(code?.textContent).toBe('482 913');
    expect(code?.className).toContain('text-[22px]');
    expect(html).toContain('Verification code');
    expect(html).toContain('Expires in 8 min');
    expect(page.querySelector('[aria-expanded]')?.getAttribute('aria-expanded')).toBe('false');
    expect(page.querySelectorAll('[data-needs-you-row]')).toHaveLength(19);
  });

  test('each row names the asker, the source, the line, the time, and the due day', () => {
    const rows = [...page.querySelectorAll('[data-needs-you-row]')].map((node) => node.textContent);
    expect(rows[1]).toContain('Harbor Air');
    expect(rows[1]).toContain('Flight HA 220 now departs');
    expect(rows[1]).toContain('Today, 6:40 PM');
    expect(rows[2]).toContain('Q3 review deck');
    expect(rows[2]).toContain('Your turn');
    expect(rowText('ob_sow')).toContain('Dana Whitfield');
    expect(rowText('ob_sow')).toContain('Northwind Legal');
    expect(rowText('ob_sow')).toContain('Due Friday');
    // One time in a row: when it is due. The detail also says when it came.
    expect(rowText('ob_sow')).not.toContain('Yesterday');
    // One fact beside the next, never a line of dots.
    expect(rows.some((text) => text?.includes(' · '))).toBe(false);
    expect(rowText('ob_lease')).toContain('Marco Ruiz');
    expect(rowText('ob_lease')).toContain('6 days waiting');
    // Only one row is in the tab order.
    expect(page.querySelectorAll('[data-needs-you-row] > button[tabindex="0"]')).toHaveLength(1);
  });

  test('a connected item names its source and its Albatross; a meeting, an issue, and an event get a glyph', () => {
    expect(rowText('ob_slack_numbers')).toContain('Priya Raman');
    expect(rowText('ob_slack_numbers')).toContain('#release');
    expect(rowText('ob_slack_numbers')).toContain('Q3 review deck');
    expect(rowText('ob_github_491')).toContain('northwind/web #491');
    expect(rowText('ob_rsvp')).toContain('Harbor Labs follow-up');
    expect(rowText('ob_rsvp')).toContain('Starts tomorrow, 3:00 PM');
    // Phase 1.1: the three-day-old card failure is in Today, not Now.
    expect(
      page.querySelector('[data-needs-you-row="ob_card"]')?.closest('section')?.getAttribute('aria-label'),
    ).toBe('Today');
    expect(
      page
        .querySelector('[data-needs-you-row="ob_pipeline"]')
        ?.closest('section')
        ?.getAttribute('aria-label'),
    ).toBe('Today');
    const glyphs = (selector: string) =>
      [...page.querySelectorAll(`[data-needs-you-row] ${selector}`)].map((node) =>
        node.getAttribute('data-needs-you-glyph'),
      );
    // A system has its glyph as the lead of the row.
    expect(glyphs('[data-needs-you-glyph]:not(.absolute)')).toEqual([
      'calendar',
      'granola',
      'bitbucket',
      'atlassian',
    ]);
    // A person keeps initials, with the source as a small mark on them.
    expect(glyphs('[data-needs-you-glyph].absolute')).toEqual(['github', 'calendar', 'slack', 'drive']);
    expect(page.querySelector('[data-needs-you-row="ob_slack_numbers"] [role="img"]')?.textContent).toBe(
      'PR',
    );
  });

  test('each open row shows its best action and a menu; a closed row shows none', () => {
    const clock = { now: NOW, timezone: TZ };
    const labels = (id: string) =>
      entryActions({ type: 'obligation', id, obligation: byId(id) }, clock).map((action) => action.label);
    expect(labels('ob_code_now')).toEqual(['Copy code', 'Open mail', 'Done', 'Not mine']);
    expect(labels('ob_sow')[0]).toBe('Reply');
    expect(labels('ob_rsvp').slice(0, 3)).toEqual(['Accept', 'Answer maybe', 'Decline']);
    expect(labels('ob_kickoff')).toEqual([]);
    for (const row of page.querySelectorAll('[data-needs-you-row]')) {
      const id = row.getAttribute('data-needs-you-row');
      expect(`${id}: ${row.querySelectorAll('[data-item-action]').length}`).toBe(`${id}: 1`);
    }
    // Everything except a sign-in code and the daily check-in can go to Albatross.
    for (const item of fixture.items.filter((row) => row.state === 'open' && row.kind !== 'code'))
      expect(`${item.id}: ${labels(item.id).includes('Ask Albatross to handle it')}`).toBe(
        `${item.id}: true`,
      );
  });

  test('the empty detail invites a selection; with nothing open it says so', () => {
    expect(html).toContain('Choose an item to read it.');
    const empty = renderToStaticMarkup(
      <NeedsYouView
        {...harness({ items: fixture.items.filter((item) => item.state !== 'open'), extras: [] }).props}
      />,
    );
    expect(empty).toContain('Nothing needs you right now.');
    expect(empty).toContain('You’re caught up.');
    expect(empty).toContain('Closed today');
  });

  test('while it loads, the summary says so and the skeleton shows', () => {
    const loading = renderToStaticMarkup(<NeedsYouView {...harness({ isLoading: true }).props} />);
    expect(loading).toContain('Finding what needs you');
    expect(loading).not.toContain('Northwind Bank');
  });

  test('a long group shows the cap and a "Show N more" line', () => {
    const many = Array.from({ length: NEEDS_YOU_ROW_CAP + 5 }, (_, index) => ({
      ...byId('ob_panel'),
      id: `ob_many_${index}`,
      createdAt: NOW - index * 1000,
      updatedAt: NOW - index * 1000,
    }));
    const page = doc(renderToStaticMarkup(<NeedsYouView {...harness({ items: many, extras: [] }).props} />));
    expect(page.querySelectorAll('[data-needs-you-row]')).toHaveLength(NEEDS_YOU_ROW_CAP);
    expect(page.body.textContent).toContain('Show 5 more');
  });

  test('a row that stands for more items says notices of one sender, or one matter in more places', () => {
    const entry = (kind: ObligationView['kind'], source: ObligationView['source']) => ({
      type: 'obligation' as const,
      id: 'joined',
      obligation: { ...byId('ob_sow'), kind, source },
    });
    expect(joinedWords(entry('change', 'mail'), 2)).toBe('3 notices');
    expect(joinedWords(entry('action', 'github'), 1)).toBe('GitHub and 1 more');
  });

  test('row words for a closed code and for an Albatross item', () => {
    const closedCode: NeedsYouEntry<NotificationItem> = {
      type: 'obligation',
      id: 'c',
      obligation: byId('ob_code_used'),
    };
    expect(rowWords(closedCode, NOW, TZ)).toMatchObject({
      line: 'Verification code.',
      when: '7:58 AM',
      due: { text: 'Code used', tone: 'done' },
    });
    const question: NeedsYouEntry<NotificationItem> = { type: 'albatross', id: 'q', item: extras[0] };
    expect(rowWords(question, NOW, TZ)).toMatchObject({ name: 'Q3 review deck', place: '' });
    const checkin: NeedsYouEntry<NotificationItem> = {
      type: 'albatross',
      id: 'k',
      item: { ...extras[1], createdAt: undefined, context: 'Work · you put this down' },
    };
    expect(rowWords(checkin, NOW, TZ)).toMatchObject({
      name: 'Daily check-in',
      due: { text: 'Today' },
    });
  });
});

describe('the detail', () => {
  useBrowserGlobals();
  test('a reply opens with its draft, then Send reply sends the edited text and closes the row', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_sow').props.onClick());
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    const text = renderToStaticMarkup(section.props.children);
    expect(text).toContain('Dana Whitfield');
    expect(text).toContain('Why this needs you');
    expect(text).toContain('Due Friday');
    const field = renderer.root.findByType('textarea');
    expect(field.props.value).toContain('November 16 works on our side.');
    await act(async () => field.props.onChange({ target: { value: 'Confirmed for November 16.' } }));
    expect(renderToStaticMarkup(section.props.children)).toContain('Edited');
    await act(async () => buttonNamed(renderer, 'Send reply').props.onClick());
    expect(h.replies).toEqual([{ id: 'ob_sow', body: 'Confirmed for November 16.' }]);
    expect(h.toasts[0]).toMatchObject({ kind: 'undo', title: 'Replied' });
    const html = renderToStaticMarkup(<NeedsYouView {...h.props} />);
    expect(html).not.toContain('Draft ready');
  });

  test('a newer mail while the user writes: the reply waits for another look, and the words stay', async () => {
    const h = harness();
    const sent: (string | undefined)[] = [];
    const list = (messageId: string) =>
      h.props.items.map((entry) => (entry.id === 'ob_sow' ? { ...entry, messageId } : entry));
    let newest = 'm_1';
    const props = {
      ...h.props,
      onSendReply: async (obligation: ObligationView, body: string) => {
        sent.push(obligation.messageId);
        if (obligation.messageId !== newest) throw new Error(NEWER_MAIL);
        return h.props.onSendReply(obligation, body);
      },
    };
    const renderer = await mount({ ...props, items: list('m_1') });
    await act(async () => rowButton(renderer, 'ob_sow').props.onClick());
    const field = () => renderer.root.findByType('textarea');
    await act(async () => field().props.onChange({ target: { value: 'Yes, that works.' } }));
    // The list is live: the new mail takes the place of the old one under the draft.
    newest = 'm_2';
    await act(async () => renderer.update(<NeedsYouView {...props} items={list('m_2')} />));
    await act(async () => buttonNamed(renderer, 'Send reply').props.onClick());
    expect(sent).toEqual(['m_1']);
    expect(h.replies).toEqual([]);
    const alert = renderer.root.findAll((node) => node.type === 'div' && node.props.role === 'alert')[0];
    expect(alert.children).toContain(NEWER_MAIL);
    expect(field().props.value).toBe('Yes, that works.');
    // The user read the sentence and the new mail. Now the reply goes out.
    await act(async () => buttonNamed(renderer, 'Send reply').props.onClick());
    expect(sent).toEqual(['m_1', 'm_2']);
    expect(h.replies).toEqual([{ id: 'ob_sow', body: 'Yes, that works.' }]);
  });

  test('Retry sends the words on the screen, and a newer mail offers no Retry', async () => {
    const h = harness();
    const sent: string[] = [];
    let answer = 'The server is busy.';
    const props = {
      ...h.props,
      onSendReply: async (obligation: ObligationView, body: string) => {
        sent.push(body);
        if (answer) throw new Error(answer);
        return h.props.onSendReply(obligation, body);
      },
    };
    const renderer = await mount(props);
    await act(async () => rowButton(renderer, 'ob_sow').props.onClick());
    const write = (value: string) =>
      act(async () => renderer.root.findByType('textarea').props.onChange({ target: { value } }));
    await write('Yes to all of it.');
    await act(async () => buttonNamed(renderer, 'Send reply').props.onClick());
    await write('Not this week.');
    await act(async () => buttonNamed(renderer, 'Retry').props.onClick());
    expect(sent).toEqual(['Yes to all of it.', 'Not this week.']);
    answer = NEWER_MAIL;
    await act(async () => buttonNamed(renderer, 'Retry').props.onClick());
    expect(renderer.root.findAll((node) => node.children.includes(NEWER_MAIL)).length).toBeGreaterThan(0);
    expect(renderer.root.findAll((node) => node.children.includes('Retry'))).toHaveLength(0);
    expect(h.replies).toEqual([]);
  });

  test('Done closes at once with Undo; Undo brings the row back; a reply says no reply was sent', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_sow').props.onClick());
    await act(async () => buttonNamed(renderer, 'Done').props.onClick());
    expect(h.actions).toEqual([{ id: 'ob_sow', action: { action: 'done' } }]);
    expect(h.toasts[0]).toMatchObject({ kind: 'undo', title: 'Done', description: 'No reply sent.' });
    // The row moved to Closed today with its reason, and the next row is open in the detail.
    const closedHead = renderer.root
      .findByProps({ 'aria-label': 'Closed today' })
      .find((node) => node.type === 'button' && node.props['aria-expanded'] === false);
    await act(async () => closedHead.props.onClick());
    const closedRow = renderer.root.findAll(
      (node) => node.type === 'li' && node.props['data-needs-you-row'] === 'ob_sow',
    )[0];
    expect(renderToStaticMarkup(closedRow.props.children)).toContain('Done, no reply sent');
    expect(renderer.root.findByProps({ 'aria-label': 'Details' }).props.className).not.toContain('hidden');
    await act(async () => h.undo?.());
    expect(h.actions[1]).toEqual({ id: 'ob_sow', action: { action: 'undo' } });
    const back = renderer.root.findAll(
      (node) => node.type === 'li' && node.props['data-needs-you-row'] === 'ob_sow',
    )[0];
    expect(renderToStaticMarkup(back.props.children)).toContain('Fri');
  });

  test('Later offers three times and snoozes until the chosen one', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_nda').props.onClick());
    // The menu content renders in a portal, so the test calls the detail's Later handler.
    const detail = renderer.root.find(
      (node) => typeof node.props.onLater === 'function' && Array.isArray(node.props.laterOptions),
    );
    const options = detail.props.laterOptions as { id: string; until: number }[];
    expect(options).toHaveLength(3);
    expect(new Set(options.map((option) => option.until)).size).toBe(3);
    await act(async () => detail.props.onLater(options[1]));
    expect(h.actions[0]).toEqual({ id: 'ob_nda', action: { action: 'later', until: options[1].until } });
    expect(h.toasts[0]).toMatchObject({ title: 'Put off' });
  });

  test('Not mine dismisses', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_nda').props.onClick());
    await act(async () => buttonNamed(renderer, 'Not mine').props.onClick());
    expect(h.actions[0]).toEqual({ id: 'ob_nda', action: { action: 'not_mine' } });
    expect(h.toasts[0]).toMatchObject({ title: 'Not mine' });
  });

  test('a code shows large, copies to the clipboard, and says Copied', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_code_now').props.onClick());
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    const html = renderToStaticMarkup(section.props.children);
    expect(html).toContain('text-[44px]');
    expect(html).toContain('Expires in');
    expect(html).toContain('Pushed at once, in quiet hours too.');
    expect(html).not.toContain('>Later<');
    await act(async () => buttonNamed(renderer, 'Copy code').props.onClick());
    expect(h.copied).toEqual(['482913']);
    expect(buttonNamed(renderer, 'Copied')).toBeDefined();
  });

  test('an Albatross question keeps its own action', async () => {
    const opened: unknown[] = [];
    const h = harness({
      onAlbatrossAction: (action) => {
        opened.push(action);
      },
    });
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'question:q_deck').props.onClick());
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    const html = renderToStaticMarkup(section.props.children);
    expect(html).toContain('Which quarter numbers should the deck use?');
    expect(html).toContain('Opening this does not resolve it.');
    expect(html).not.toContain('Not mine');
    await act(async () => buttonNamed(renderer, 'Answer in Albatross').props.onClick());
    expect(opened).toEqual([{ kind: 'work', workId: 'work_q3_deck' }]);
  });

  test('a Slack item shows its source, Open in Slack, its Albatross, and starts there', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_slack_numbers').props.onClick());
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    const html = renderToStaticMarkup(section.props.children);
    const detail = doc(html);
    expect(html).toContain('From Slack');
    expect(html).toContain('#release');
    expect(html).toContain('Priya Raman');
    const link = detail.querySelector('[data-needs-you-open-in="slack"]');
    expect(link?.textContent).toBe('Open in Slack');
    expect(link?.getAttribute('href')).toBe(
      'https://northwind.example.com/slack/archives/C_RELEASE/p1730131320',
    );
    expect(link?.getAttribute('rel')).toBe('noopener noreferrer');
    expect(detail.querySelector('[data-needs-you-work="work_q3_deck"]')?.textContent).toContain(
      'Q3 review deck',
    );
    expect(html).toContain('Open thread');
    // The button names the action. No sentence explains it.
    expect(html).not.toContain('as its input');
    // No draft card: a Slack reply is not a mail reply.
    expect(html).not.toContain('Draft reply');
    await askFor(renderer, 'Send the numbers to the channel.');
    expect(h.started).toEqual(['ob_slack_numbers']);
    expect(h.instructions).toEqual(['Send the numbers to the channel.']);
    expect(h.opened).toEqual(['work_q3_deck']);
    expect(h.toasts[0]).toMatchObject({ kind: 'info', title: 'Started in Albatross' });
    // The row stays open until the run reports the step done.
    expect(
      renderer.root.findAll((node) => node.props['data-needs-you-row'] === 'ob_slack_numbers'),
    ).toHaveLength(1);
  });

  test('an item without an Albatross offers Ask Albatross in the button row, and a new one opens', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_jira_lab212').props.onClick());
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    const html = renderToStaticMarkup(section.props.children);
    expect(html).toContain('From Jira');
    expect(html).toContain('LAB-212');
    expect(html).toContain('Open in Jira');
    expect(html).not.toContain('Open thread');
    expect(html).toContain('Done closes this. Undo for 10 seconds.');
    // The button asks first, with one proposed instruction. Nothing started yet.
    await act(async () => buttonNamed(renderer, 'Ask Albatross to handle it').props.onClick());
    expect(h.started).toEqual([]);
    await act(async () => renderer.root.findByType(DelegateDialog).props.onStart('Fix the title.'));
    expect(h.started).toEqual(['ob_jira_lab212']);
    expect(h.opened).toEqual(['work_new']);
    expect(h.toasts[0]).toMatchObject({ kind: 'info', title: 'Started a new Albatross' });
  });

  test('an invitation shows the event, so Accept, Maybe, and Decline answer at once', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_rsvp').props.onClick());
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    const html = renderToStaticMarkup(section.props.children);
    expect(html).toContain('The event');
    expect(html).toContain('Tomorrow 3:00 PM');
    expect(html).toContain('Harbor Labs follow-up');
    expect(html).toContain('Mira Sato, Lena Fischer, and you.');
    expect(html).toContain('Open in Calendar');
    expect(buttonNamed(renderer, 'Accept')).toBeDefined();
    expect(buttonNamed(renderer, 'Decline')).toBeDefined();
    await act(async () => buttonNamed(renderer, 'Maybe').props.onClick());
    expect(h.actions).toEqual([{ id: 'ob_rsvp', action: { action: 'rsvp', response: 'maybe' } }]);
    // The answer already went to the calendar: no undo window, so a plain toast and no Undo.
    expect(h.toasts).toEqual([
      { kind: 'info', title: 'Answered maybe', description: 'Your answer went to the calendar.' },
    ]);
    expect(h.undo).toBeNull();
  });

  test('a prepare item shows the event, its time, and the people, with Prepare first and Done beside it', async () => {
    const prepare = { ...byId('ob_prepare'), workId: undefined, workTitle: undefined };
    const h = harness({ items: fixture.items.map((item) => (item.id === 'ob_prepare' ? prepare : item)) });
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_prepare').props.onClick());
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    const html = renderToStaticMarkup(section.props.children);
    expect(html).toContain('Board check-in');
    expect(html).toContain('Tomorrow 9:00 AM');
    expect(html).toContain('Rafael Costa, Priya Raman, Noor Haddad, and you.');
    expect(buttonNamed(renderer, 'Prepare').props['data-variant']).toBe('default');
    expect(buttonNamed(renderer, 'Done').props['data-variant']).toBe('ghost');
    await act(async () => buttonNamed(renderer, 'Done').props.onClick());
    expect(h.actions).toEqual([{ id: 'ob_prepare', action: { action: 'done' } }]);
  });

  test('a link that is not https does not open', async () => {
    const unsafe = { ...byId('ob_github_491'), url: 'http://github.example.com/northwind/web/pull/491' };
    const h = harness({ items: fixture.items.map((item) => (item.id === unsafe.id ? unsafe : item)) });
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_github_491').props.onClick());
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    const html = renderToStaticMarkup(section.props.children);
    expect(html).toContain('From GitHub');
    expect(html).not.toContain('data-needs-you-open-in');
    expect(html).not.toContain('Open in GitHub');
  });

  test('a failed action shows its message and keeps the row', async () => {
    const h = harness({
      onObligationAction: async () => {
        throw new Error('The server said no.');
      },
    });
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_nda').props.onClick());
    await act(async () => buttonNamed(renderer, 'Done').props.onClick());
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    expect(renderToStaticMarkup(section.props.children)).toContain('The server said no.');
    expect(h.toasts).toEqual([]);
  });

  test('a failure and its Retry stay with their own item', async () => {
    const h = harness({
      onObligationAction: async () => {
        throw new Error('You are offline.');
      },
    });
    const renderer = await mount(h.props);
    const alerts = () =>
      renderer.root
        .findAll((node) => typeof node.type === 'string' && node.props.role === 'alert')
        .map((node) => node.type);
    const act1 = (id: string, actionId: string) => {
      const row = renderer.root.findAll((node) => node.type === NeedsYouRow && node.props.entry.id === id)[0];
      const action = row.props.actions.find((entry: { id: string }) => entry.id === actionId);
      return row.props.onAction(action);
    };
    // Another item is open in the detail. The failed row says why, and the detail offers no Retry.
    await act(async () => rowButton(renderer, 'ob_sow').props.onClick());
    await act(async () => act1('ob_review', 'done'));
    expect(alerts()).toEqual(['li']);
    expect(buttonNamed(renderer, 'Retry')).toBeUndefined();
    // Its own detail has both.
    await act(async () => act1('ob_sow', 'done'));
    expect(alerts()).toEqual(['div']);
    expect(buttonNamed(renderer, 'Retry')).toBeDefined();
  });

  test('Tab goes from the row that has the focus to its own actions', async () => {
    const renderer = await mount(harness().props);
    const inOrder = () =>
      renderer.root
        .findAll((node) => node.type === NeedsYouRow && node.props.focusable)
        .map((node) => node.props.entry.id);
    const [first] = inOrder();
    await act(async () =>
      rowButton(renderer, first).props.onKeyDown({ key: 'ArrowDown', preventDefault() {}, target: null }),
    );
    expect(inOrder()).toHaveLength(1);
    expect(inOrder()[0]).not.toBe(first);
  });

  test('an open request selects its item', async () => {
    const h = harness({ openRequest: { id: 'ob_flight', at: 1 } });
    const renderer = await mount(h.props);
    const section = renderer.root.findByProps({ 'aria-label': 'Details' });
    expect(renderToStaticMarkup(section.props.children)).toContain('Time-sensitive change');
  });
});

describe('the keys', () => {
  useBrowserGlobals();
  test('e marks the focused row done, l opens Later, Enter opens, Escape goes back', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    const row = rowButton(renderer, 'ob_nda');
    const done = key('e');
    await act(async () => row.props.onKeyDown(done));
    expect(done.prevented).toBe(true);
    expect(h.actions[0]).toEqual({ id: 'ob_nda', action: { action: 'done' } });
    const later = key('l');
    await act(async () => rowButton(renderer, 'ob_sow').props.onKeyDown(later));
    expect(later.prevented).toBe(true);
    expect(renderer.root.findByProps({ 'aria-label': 'Details' }).props.className).not.toContain('hidden');
    const escapeKey = key('Escape');
    await act(async () => renderer.root.findByProps({ 'aria-label': 'Details' }).props.onKeyDown(escapeKey));
    expect(escapeKey.prevented).toBe(true);
    expect(renderer.root.findByProps({ 'aria-label': 'Details' }).props.className).toContain('hidden');
    const enter = key('Enter');
    await act(async () => rowButton(renderer, 'ob_flight').props.onKeyDown(enter));
    expect(enter.prevented).toBe(true);
    // A modifier leaves the key to the browser; a code has no Later.
    const cmd = key('e', { metaKey: true });
    await act(async () => rowButton(renderer, 'ob_flight').props.onKeyDown(cmd));
    expect(cmd.prevented).toBeUndefined();
    const codeLater = key('l');
    await act(async () => rowButton(renderer, 'ob_code_now').props.onKeyDown(codeLater));
    expect(codeLater.prevented).toBeUndefined();
  });

  test('Cmd+Enter in the detail runs the first action; letters do nothing inside the draft', async () => {
    const h = harness();
    const renderer = await mount(h.props);
    await act(async () => rowButton(renderer, 'ob_flight').props.onKeyDown(key('Enter')));
    const details = renderer.root.findByProps({ 'aria-label': 'Details' });
    await act(async () => details.props.onKeyDown(key('Enter', { metaKey: true })));
    expect(h.started).toEqual(['ob_flight']);
    await act(async () => rowButton(renderer, 'ob_sow').props.onKeyDown(key('Enter')));
    const typed = key('e', { target: { tagName: 'TEXTAREA' } });
    await act(async () => renderer.root.findByProps({ 'aria-label': 'Details' }).props.onKeyDown(typed));
    expect(typed.prevented).toBeUndefined();
    expect(h.actions).toEqual([]);
  });

  test('the keys are in the shortcuts sheet, and none collides with a global mail key', () => {
    const labels = SHORTCUTS.filter(([, label]) => label.startsWith('Needs you:'));
    expect(labels.map(([keys]) => keys.join('+'))).toEqual(['j+k', 'enter', 'e', 'l', '⌘/Ctrl+enter', 'esc']);
    // The page handles its keys on the focused row and the detail, and
    // prevents the default, so the global mail handler skips them.
    expect(SHORTCUTS.some(([keys, label]) => keys.includes('n') && !label.startsWith('Needs you:'))).toBe(
      true,
    );
    expect(labels.some(([keys]) => keys.includes('n'))).toBe(false);
  });
});

describe('the bell and the toast', () => {
  test('the bell counts the Now group for a flag user, and attention items for everyone else', () => {
    expect(bellWords(3, true)).toEqual({ title: 'Needs you, 3 now', label: 'Needs you, 3 now' });
    expect(bellWords(0, true)).toEqual({ title: 'Needs you', label: 'Needs you' });
    expect(bellWords(2, false)).toEqual({
      title: 'Notifications',
      label: 'Notifications, 2 items need attention',
    });
    expect(bellWords(0, false).label).toBe('Notifications');
  });

  test('only questions, approvals, and check-ins that need attention join the list', () => {
    const rows = [
      { ...extras[0], kind: 'update' as const },
      { ...extras[0], id: 'closed', attention: false },
      extras[1],
    ];
    expect(needsYouExtras(rows).map((row) => row.id)).toEqual(['checkin:today']);
  });

  test('a new Now item toasts once, an old item that only became overdue does not', () => {
    const fresh = byId('ob_code_now');
    const old = { ...byId('ob_flight'), createdAt: NOW - 60 * 60_000 };
    expect(newArrivals([fresh, old], new Set(), NOW).map((item) => item.id)).toEqual(['ob_code_now']);
    expect(newArrivals([fresh], new Set(['ob_code_now']), NOW)).toEqual([]);
  });

  test('the toast names the asker in the same breath as the ask, with Open and Later; a code shows Copy code', () => {
    expect(arrivalSentence(byId('ob_sow'))).toBe(
      'Dana Whitfield asks you to confirm the revised start date in the SOW by Friday.',
    );
    expect(arrivalSentence({ asker: 'Harbor Air', title: 'SOW moved.' })).toBe('Harbor Air SOW moved.');
    const noop = () => {};
    const reply = renderToStaticMarkup(
      <NeedsYouToast
        obligation={byId('ob_sow')}
        now={NOW}
        timezone={TZ}
        onOpen={noop}
        onLater={noop}
        onCopy={noop}
      />,
    );
    expect(reply).toContain('asks you to confirm the revised start date');
    expect(reply).toContain('>Northwind Legal, due Friday<');
    expect(reply).toContain('>Open<');
    expect(reply).toContain('>Later<');
    const code = renderToStaticMarkup(
      <NeedsYouToast
        obligation={byId('ob_code_now')}
        now={NOW}
        timezone={TZ}
        onOpen={noop}
        onLater={noop}
        onCopy={noop}
      />,
    );
    expect(code).toContain('482 913');
    expect(code).toContain('Copy code');
    expect(code).not.toContain('>Later<');
    // An invitation that starts in one hour has no later time that is still in time.
    const soon = renderToStaticMarkup(
      <NeedsYouToast
        obligation={{ ...byId('ob_sow'), kind: 'rsvp', eventStart: NOW + 60 * 60_000 }}
        now={NOW}
        timezone={TZ}
        onOpen={noop}
        onLater={noop}
        onCopy={noop}
      />,
    );
    expect(soon).toContain('>Open<');
    expect(soon).not.toContain('>Later<');
  });

  test('Later on the toast names the mail that it shows, and says why the server refused it', async () => {
    const sent: unknown[] = [];
    const told: string[] = [];
    const undos: (() => Promise<void>)[] = [];
    const notify: NeedsYouNotifier = {
      undo: ({ title, description, onUndo }) => {
        told.push(`${title}: ${description}`);
        undos.push(onUndo);
      },
      info: (message) => void told.push(message),
      error: (message) => void told.push(message),
    };
    const answer = (status: number, body: unknown) =>
      (async (_url: string, init?: RequestInit) => {
        sent.push(JSON.parse(String(init?.body)));
        return Response.json(body, { status });
      }) as unknown as typeof fetch;
    const item = { ...byId('ob_sow'), messageId: 'm1' };
    const option = { id: 'tomorrow_morning', label: 'Tomorrow', until: NOW + 1 } as const;
    await putOffArrival(item, option, notify, answer(200, { obligation: item, undoUntil: NOW + 5 }));
    await undos[0]();
    expect(sent).toEqual([{ action: 'later', until: NOW + 1, messageId: 'm1' }, { action: 'undo' }]);
    await putOffArrival(item, option, notify, answer(409, { error: NEWER_MAIL_TO_CLOSE }));
    expect(told).toEqual(['Later: Back tomorrow.', NEWER_MAIL_TO_CLOSE]);
    expect(undos).toHaveLength(1);
  });

  test('the source thread comes from the fields, or from the source key', () => {
    expect(mailThreadOf(byId('ob_sow'))).toEqual({ accountId: 'acct_alex', threadId: 'thr_dana_sow' });
    expect(mailThreadOf({ sourceKey: 'mail:acct:thread:with:colons' })).toEqual({
      accountId: 'acct',
      threadId: 'thread:with:colons',
    });
    expect(mailThreadOf({ sourceKey: 'slack:x' })).toBeNull();
  });
});

describe('an approval on the page', () => {
  useBrowserGlobals();
  const approval = needsYouApprovalFixture(NOW) as unknown as NotificationItem;
  const entry: NeedsYouEntry<NotificationItem> = { type: 'albatross', id: approval.id, item: approval };
  const withApproval = (over: Partial<NeedsYouViewProps> = {}) =>
    harness({ extras: [approval, ...extras], ...over }).props;
  const rowOf = (renderer: ReactTestRenderer) =>
    renderer.root.findAll(
      (node) => node.type === 'li' && node.props['data-needs-you-row'] === approval.id,
    )[0];
  const textOf = (node: ReactTestInstance | string): string =>
    typeof node === 'string' ? node : node.children.map(textOf).join('');
  const buttonsOf = (node: ReactTestInstance) =>
    node.findAllByType('button').map((button) => {
      const { children } = button.props;
      return typeof children === 'string' ? children : '';
    });

  afterEach(() => {
    useApprovalDecisions.setState({ decisions: {}, call: useApprovalDecisions.getInitialState().call });
  });

  test('the row says what goes out and to whom, without addresses', () => {
    const line = rowWords(entry, NOW, TZ, {
      state: 'waiting',
      canDecide: true,
      word: 'Your turn',
      tone: 'plain',
      line: null,
    });
    expect(line.name).toBe('Send the invite: Q3 review kickoff');
    expect(line.line).toBe('To Dana Reyes, Priya Shah. Starts Nov 3, 2026, 2:00 PM.');
    expect(line.place).toBe('');
    expect(line.due.text).toBe('Your turn');
  });

  test('Approve and Decline are on the row, Approve first, and the row keeps its state word', async () => {
    const renderer = await mount(withApproval());
    expect(buttonsOf(rowOf(renderer)).filter(Boolean)).toEqual(['Approve', 'Decline']);
    await act(async () => renderer.unmount());
  });

  test('Approve from the row sends the tool call and the row says what happened', async () => {
    const calls: string[] = [];
    useApprovalDecisions.setState({
      call: async (name: string) => {
        calls.push(name);
        return { ok: true, followUp: { action: 'continued' } };
      },
    });
    const renderer = await mount(withApproval());
    const pill = rowOf(renderer)
      .findAllByType('button')
      .find((button) => button.props.children === 'Approve') as ReactTestInstance;
    let stopped = false;
    await act(async () =>
      pill.props.onClick({
        stopPropagation() {
          stopped = true;
        },
      }),
    );
    expect(stopped).toBe(true);
    expect(calls).toEqual(['albatross_approve_action']);
    expect(textOf(rowOf(renderer))).toContain(
      'Approved. The invite went out. Albatross goes on with the next part.',
    );
    expect(buttonsOf(rowOf(renderer)).filter(Boolean)).toEqual([]);
    await act(async () => renderer.unmount());
  });

  test('a claiming row offers no press on the row or in the detail', async () => {
    const claiming = {
      ...approval,
      approval: { ...(approval.approval as NonNullable<typeof approval.approval>), status: 'claiming' },
    };
    const renderer = await mount(
      withApproval({ extras: [claiming, ...extras], openRequest: { id: claiming.id, at: 1 } }),
    );
    expect(buttonsOf(rowOf(renderer)).filter(Boolean)).toEqual([]);
    const detail = renderer.root.findByProps({ 'aria-label': 'Details' });
    expect(detail.findAll((node) => node.type === 'button' && node.props.children === 'Approve')).toEqual([]);
    await act(async () => renderer.unmount());
  });

  test('the detail shows who gets it before the control, and a failure shows the real message', async () => {
    useApprovalDecisions.setState({
      call: async () => {
        throw new Error('This was already declined.');
      },
    });
    const renderer = await mount(withApproval({ openRequest: { id: approval.id, at: 1 } }));
    const detail = () => renderer.root.findByProps({ 'aria-label': 'Details' });
    const words = () =>
      detail()
        .findAll((node) => node.type === 'p')
        .map((node) => node.children.filter((child) => typeof child === 'string').join(''));
    expect(words()[0]).toContain('Dana Reyes <dana@northwindlegal.example.com>');
    expect(words()).toContain('It goes out only after you approve it.');
    await act(async () => buttonNamed(renderer, 'Decline').props.onClick({ stopPropagation() {} }));
    const alert = detail().findAll((node) => node.type === 'p' && node.props.role === 'alert');
    expect(alert[0].children).toEqual(['This was already declined.']);
    // The row can try again.
    expect(buttonNamed(renderer, 'Approve')).toBeTruthy();
    await act(async () => renderer.unmount());
  });

  test('Cmd+Enter in the detail is Approve, and the live queue dropping the row keeps its words', async () => {
    const calls: string[] = [];
    useApprovalDecisions.setState({
      call: async (name: string) => {
        calls.push(name);
        return { ok: true, followUp: { action: 'none' } };
      },
    });
    const props = withApproval({ openRequest: { id: approval.id, at: 1 } });
    const renderer = await mount(props);
    const detail = renderer.root.findByProps({ 'aria-label': 'Details' });
    await act(async () => detail.props.onKeyDown(key('Enter', { metaKey: true })));
    expect(calls).toEqual(['albatross_approve_action']);
    // The server removes it: the page keeps the row and leaves the count alone.
    await act(async () => {
      renderer.update(<NeedsYouView {...props} extras={extras} />);
    });
    expect(rowOf(renderer)).toBeTruthy();
    expect(textOf(rowOf(renderer))).toContain('Approved. The invite went out.');
    // The count leaves the decided row out: the fixture's three items are in Now.
    expect(textOf(renderer.root.findByType('header'))).toContain('3 now');
    await act(async () => renderer.unmount());
  });

  test('the note leaves after the decision, and the quiet link stays', async () => {
    useApprovalDecisions.setState({
      decisions: { [approval.approval?.id as string]: { state: 'declined', at: Date.now() } },
    });
    const renderer = await mount(withApproval({ openRequest: { id: approval.id, at: 1 } }));
    const detail = renderer.root.findByProps({ 'aria-label': 'Details' });
    const words = detail
      .findAll((node) => node.type === 'p')
      .map((node) => node.children.filter((child) => typeof child === 'string').join(''));
    expect(words).toContain('Declined. Nothing went out.');
    expect(words).not.toContain('It goes out only after you approve it.');
    expect(buttonNamed(renderer, 'Open the Albatross')).toBeTruthy();
    await act(async () => renderer.unmount());
  });
});
