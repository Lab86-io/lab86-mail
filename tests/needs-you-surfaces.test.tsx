import { afterAll, afterEach, beforeAll, describe, expect, setSystemTime, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { JSDOM } from 'jsdom';
import type { ReactElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { act, create, type ReactTestInstance, type ReactTestRenderer } from 'react-test-renderer';
import { appItemActionDeps } from '../components/item-actions/deps';
import { ItemActionBar } from '../components/item-actions/ItemActionBar';
import { ItemActions } from '../components/item-actions/ItemActions';
import { answerNote, ConfirmItemDialog, DelegateDialog } from '../components/item-actions/ItemDialogs';
import {
  CALENDAR_NEEDS_YOU_COPY,
  CalendarNeedsYouItems,
  EventNeedsYou,
  EventNeedsYouMark,
} from '../components/needs-you/CalendarNeedsYou';
import { RequestRefused } from '../components/needs-you/data';
import { entryActions } from '../components/needs-you/entryActions';
import { homeHandoffs } from '../components/needs-you/HomeActions';
import { NeedsYouRow } from '../components/needs-you/NeedsYouRow';
import { THREAD_STRIP_COPY, ThreadNeedsYouStrip } from '../components/needs-you/ThreadNeedsYouStrip';
import { TodayLive, TodayNeedsYou, type TodayNeedsYouProps } from '../components/needs-you/TodayNeedsYou';
import { TodaySchedule } from '../components/needs-you/TodaySchedule';
import type { NotificationItem } from '../components/notifications/model';
import { projectNotifications } from '../components/notifications/model';
import { BriefCanvas } from '../components/report/brief-canvas/BriefCanvas';
import { BriefLiveLayer } from '../components/report/live-layer';
import { SHORTCUTS } from '../components/shell/ShortcutsSheet';
import { stepRunFixtures } from '../lib/albatross/step-run-fixtures';
import { interleaveThreadExtras, type ThreadTimelineItem } from '../lib/albatross/thread-contract';
import { applyObligationsToThreadRows, THREAD_ROW_ITEM_WORD } from '../lib/albatross/thread-list-view';
import type { ThreadRow } from '../lib/albatross/threads';
import type { ItemActionId } from '../lib/item-actions/contract';
import { NEEDS_YOU_LANE_ID, withoutNeedsYouLane } from '../lib/obligations/brief-region';
import type { ObligationAction, ObligationView } from '../lib/obligations/contract';
import { NEWER_MAIL, NEWER_MAIL_TO_CLOSE, UNDO_WINDOW_MS } from '../lib/obligations/contract';
import {
  NEEDS_YOU_FIXTURE_NOW,
  NEEDS_YOU_FIXTURE_TIMEZONE,
  NEEDS_YOU_FIXTURE_WORK_ID,
  needsYouEditorialFixture,
  needsYouFixture,
  needsYouLetterFixture,
} from '../lib/obligations/fixtures';
import { groupNeedsYou, laterOptions } from '../lib/obligations/groups';
import { SERIES_NOTE } from '../lib/obligations/labels';
import {
  areaChooserSentence,
  calendarEventKey,
  isOpenObligation,
  mailThreadKey,
  needsYouPages,
  obligationNeedsYouRows,
  obligationsByEvent,
  obligationsByThread,
  obligationsByWork,
  occurrenceObligations,
  owedByWork,
  searchNeedsYouItems,
  TODAY_NEEDS_YOU_CAP,
  tabTitle,
  threadStripWords,
} from '../lib/obligations/surfaces';
import { todayRows } from '../lib/obligations/today-page';

/* Needs you where the owner does the work (docs/research/needs-you-web-2-design-2026-11-02.md). */

const NOW = NEEDS_YOU_FIXTURE_NOW;
const TZ = NEEDS_YOU_FIXTURE_TIMEZONE;
const fixture = needsYouFixture(NOW, TZ);
const extras = fixture.extras as unknown as NotificationItem[];
const byId = (id: string) => fixture.items.find((item) => item.id === id) as ObligationView;
const doc = (html: string) => new JSDOM(html).window.document;
const groups = groupNeedsYou(fixture.items, extras, NOW, TZ);

describe('the Today list rules', () => {
  test('the list keeps the group order, leaves out Waiting and Closed today, and stops at the cap', () => {
    const list = todayRows(groups);
    expect(list.rows.length).toBe(TODAY_NEEDS_YOU_CAP);
    const ids = list.rows.map((row) => row.entry.id);
    // Now first: the code, the moved flight, the Albatross question.
    expect(ids.slice(0, 3)).toEqual(expect.arrayContaining(['ob_code_now', 'ob_flight', 'question:q_deck']));
    expect(ids).not.toContain('ob_lease');
    expect(ids).not.toContain('ob_kickoff');
  });

  test('a short list shows every row', () => {
    expect(todayRows(groups, 100).more).toBe(0);
  });
});

describe('the Today schedule', () => {
  const at = Date.UTC(2026, 9, 28, 18);
  const render = (
    events: { id: string; title: string; startAt: number; endAt: number; allDay?: boolean }[],
  ) =>
    renderToStaticMarkup(<TodaySchedule events={events} now={at} timezone={TZ} onOpen={() => undefined} />);

  test('an all-day event is not a day with nothing scheduled', () => {
    const allDay = render([
      { id: 'a', title: 'Offsite', startAt: at - 3_600_000, endAt: at + 3_600_000, allDay: true },
    ]);
    expect(allDay).toContain('Offsite');
    expect(allDay).not.toContain('Nothing is scheduled today.');
    expect(render([])).toContain('Nothing is scheduled today.');
  });
});

describe('the lookups', () => {
  test('open and expired-snooze items count as open; closed and snoozed-ahead ones do not', () => {
    expect(isOpenObligation(byId('ob_sow'), NOW)).toBe(true);
    expect(isOpenObligation(byId('ob_kickoff'), NOW)).toBe(false);
    expect(isOpenObligation({ ...byId('ob_sow'), state: 'snoozed', snoozedUntil: NOW + 1 }, NOW)).toBe(false);
    expect(isOpenObligation({ ...byId('ob_sow'), state: 'snoozed', snoozedUntil: NOW - 1 }, NOW)).toBe(true);
  });

  test('mail threads map to their open items, codes and closed items stay out', () => {
    const map = obligationsByThread(fixture.items, NOW);
    expect(map.get(mailThreadKey('acct_alex', 'thr_dana_sow'))?.map((item) => item.id)).toEqual(['ob_sow']);
    expect(map.has(mailThreadKey('acct_alex', 'thr_bank_code_2'))).toBe(false);
    expect(map.has(mailThreadKey('acct_alex', 'thr_tomas_kickoff'))).toBe(false);
    expect(map.has('slack:T01:C_RELEASE:1730131320')).toBe(false);
  });

  test('a series answer belongs to the occurrence that starts at its time', () => {
    const start = Date.parse('2031-01-02T15:00:00Z');
    const base = fixture.items.find((item) => item.eventId === 'evt_harbor_followup')!;
    const rsvp = {
      ...base,
      id: 'ob_series',
      kind: 'rsvp' as const,
      accountId: 'a',
      eventId: 'master',
      eventStart: start,
    };
    const prepare = {
      ...base,
      id: 'ob_prepare',
      kind: 'prepare' as const,
      accountId: 'a',
      eventId: 'inst_1',
      eventStart: start,
    };
    const byEvent = obligationsByEvent([rsvp, prepare], NOW);
    const at = (id: string, startDate: string) =>
      occurrenceObligations(byEvent, { accountId: 'a', id, masterEventId: 'master', startDate }).map(
        (item) => item.id,
      );
    expect(at('inst_1', '2031-01-02T15:00:00Z')).toEqual(['ob_series', 'ob_prepare']);
    expect(at('inst_2', '2031-01-09T15:00:00Z')).toEqual([]);
    expect(occurrenceObligations(byEvent, { id: 'inst_1' })).toEqual([]);
    expect(occurrenceObligations(byEvent, { accountId: 'a', id: 'inst_1' }).map((item) => item.id)).toEqual([
      'ob_prepare',
    ]);
  });

  test('events map to their rsvp and prepare items; Albatrosses map to their open items', () => {
    const events = obligationsByEvent(fixture.items, NOW);
    const eventKey = (id: string) => {
      const item = fixture.items.find((entry) => entry.eventId === id);
      return calendarEventKey(String(item?.accountId), id);
    };
    expect(events.get(eventKey('evt_harbor_followup'))?.[0].kind).toBe('rsvp');
    expect(events.get(eventKey('evt_board_checkin'))?.[0].kind).toBe('prepare');
    // Another account can hold an event with the same id: its items stay apart.
    const twin = { ...fixture.items.find((entry) => entry.eventId === 'evt_harbor_followup')! };
    const split = obligationsByEvent(
      [...fixture.items, { ...twin, id: 'ob_twin', accountId: 'acct_other' }],
      NOW,
    );
    expect(split.get(calendarEventKey('acct_other', 'evt_harbor_followup'))?.map((item) => item.id)).toEqual([
      'ob_twin',
    ]);
    expect(split.get(eventKey('evt_harbor_followup'))?.map((item) => item.id)).not.toContain('ob_twin');
    const works = obligationsByWork(fixture.items, NOW);
    const deck = works.get(NEEDS_YOU_FIXTURE_WORK_ID)?.map((item) => item.id) ?? [];
    expect(deck).toContain('ob_slack_numbers');
    expect(deck).toContain('ob_prepare');
    // Closed today: not open.
    expect(deck).not.toContain('ob_numbers');
    // Oldest first.
    expect(deck[0]).toBe('ob_prepare');
  });

  test('the reader strip leads with the first item and counts the rest', () => {
    expect(threadStripWords([])).toBeNull();
    expect(threadStripWords([byId('ob_sow'), byId('ob_nda')])).toEqual({ lead: byId('ob_sow'), others: 1 });
  });
});

describe('the areas', () => {
  test('ledger items of the area Albatrosses become rows with Open thread; other items stay out', () => {
    const rows = obligationNeedsYouRows(
      obligationsByWork(fixture.items, NOW),
      [NEEDS_YOU_FIXTURE_WORK_ID, 'work_other'],
      new Map([[NEEDS_YOU_FIXTURE_WORK_ID, 'Q3 review deck']]),
    );
    expect(rows.map((row) => row.obligationId)).toEqual(['ob_prepare', 'ob_slack_numbers']);
    expect(rows[1]).toMatchObject({
      id: 'obligation:ob_slack_numbers',
      kind: 'obligation',
      workId: NEEDS_YOU_FIXTURE_WORK_ID,
      detail: 'Priya Raman, in Q3 review deck',
    });
    expect(obligationNeedsYouRows(new Map(), ['w'])).toEqual([]);
  });

  test('the chooser sentence says what it counts', () => {
    expect(areaChooserSentence(0)).toBe('');
    expect(areaChooserSentence(1)).toBe('1 plan or task needs you across your areas.');
    expect(areaChooserSentence(3)).toBe('3 plans and tasks need you across your areas.');
    const source = readFileSync('components/albatross/AreaHome.tsx', 'utf8');
    expect(source).toContain('areaChooserSentence(needsYou)');
    expect(source).toContain('obligationNeedsYouRows(');
    expect(source).toContain("row.kind === 'obligation' && row.workId");
  });

  test('an item that waits on someone else stays out of what the user owes', () => {
    const owed = byId('ob_flight');
    const waits = fixture.items.find((item) => item.kind === 'waiting')!;
    const byWork = owedByWork(
      [
        { ...owed, workId: 'w1' },
        { ...waits, workId: 'w1' },
      ],
      NOW,
    );
    expect(byWork.get('w1')?.map((item) => item.id)).toEqual([owed.id]);
  });

  test('the generated brief and the artifact of an area show the ledger rows too', () => {
    const source = readFileSync('components/albatross/AreaHome.tsx', 'utf8');
    expect(source.match(/brief=\{withLedger\(/g)).toHaveLength(2);
    expect(source).toContain('<NeedsYouSection rows={ledgerRows} bounded={ledgerBounded} />');
    expect(source).toContain('max-h-[45%] shrink-0 overflow-y-auto');
  });
});

describe('the thread rail rows', () => {
  const row = (over: Partial<ThreadRow>): ThreadRow => ({
    workId: 'w1',
    title: 'Q3 review deck',
    areaName: null,
    status: 'idle',
    statusLabel: 'Open',
    preview: 'Nothing is in motion.',
    stepTitle: null,
    nextLabel: null,
    blanks: [],
    needsYou: false,
    working: false,
    latestRunId: null,
    workingRunId: null,
    runStartedAt: null,
    lastActivityAt: NOW - 3_600_000,
    seenAt: null,
    unread: false,
    closed: false,
    ...over,
  });
  const items = new Map([['w1', [{ title: 'Asks for the Q3 numbers.', createdAt: NOW - 60_000 }]]]);

  test('an idle thread with an open item joins Needs you with "Your turn" and the item title', () => {
    const [out] = applyObligationsToThreadRows([row({})], items);
    expect(out.needsYou).toBe(true);
    expect(out.status).toBe('your_turn');
    expect(out.statusLabel).toBe(THREAD_ROW_ITEM_WORD);
    expect(out.preview).toBe('Asks for the Q3 numbers.');
    expect(out.lastActivityAt).toBe(NOW - 60_000);
  });

  test('a thread that already waits, works, or is closed keeps its words', () => {
    const waits = row({ status: 'needs_answer', statusLabel: 'Needs an answer', needsYou: true });
    expect(applyObligationsToThreadRows([waits], items)[0].statusLabel).toBe('Needs an answer');
    const works = row({ status: 'in_progress', statusLabel: 'In progress', working: true });
    expect(applyObligationsToThreadRows([works], items)[0]).toMatchObject({
      statusLabel: 'In progress',
      needsYou: false,
    });
    const closed = row({ closed: true });
    expect(applyObligationsToThreadRows([closed], items)[0]).toBe(closed);
    expect(applyObligationsToThreadRows([row({ workId: 'w2' })], items)[0].needsYou).toBe(false);
    expect(applyObligationsToThreadRows([row({})], new Map())[0].needsYou).toBe(false);
  });

  test('the rail and the hop keys read the same rows from the shared snapshot', () => {
    const rail = readFileSync('components/albatross/ThreadRail.tsx', 'utf8');
    expect(rail).toContain('useNeedsYouSnapshot()');
    expect(rail).toContain('applyObligationsToThreadRows(rawRows, owedByWork(snapshot.items, nowMs))');
    const thread = readFileSync('components/albatross/WorkThread.tsx', 'utf8');
    expect(thread).toContain('useThreadRowsWithItems(useThreadRows(awakeWorks), railNowMs)');
  });

  test('a row that an item promotes takes its place by time among the rows that need the user', () => {
    const older = row({ workId: 'older', needsYou: true, status: 'your_turn', lastActivityAt: 100 });
    const idle = row({ workId: 'idle', lastActivityAt: 50 });
    const out = applyObligationsToThreadRows(
      [older, idle],
      new Map([['idle', [{ title: 'New item', createdAt: 200 }]]]),
    );
    expect(out.map((item) => item.workId)).toEqual(['idle', 'older']);
  });
});

describe('the thread extras', () => {
  type Message = { id: string };
  const timeline: ThreadTimelineItem<Message>[] = [
    { kind: 'message', at: null, message: { id: 'old' } },
    { kind: 'message', at: 100, message: { id: 'a' } },
    { kind: 'message', at: 300, message: { id: 'b' } },
  ];

  test('extras sit between the items by time; earlier ones after the timeless items; later ones last', () => {
    const out = interleaveThreadExtras(timeline, [
      { id: 'x3', at: 500 },
      { id: 'x1', at: 50 },
      { id: 'x2', at: 300 },
    ]);
    expect(
      out.map((item) =>
        item.kind === 'extra'
          ? `extra:${item.extra.id}`
          : `${item.kind}:${(item as { message: Message }).message.id}`,
      ),
    ).toEqual(['message:old', 'extra:x1', 'message:a', 'message:b', 'extra:x2', 'extra:x3']);
    expect(interleaveThreadExtras(timeline, [])).toEqual(timeline);
  });

  test('the thread passes its items as extras, and the chat renders them in place', () => {
    const thread = readFileSync('components/albatross/WorkThread.tsx', 'utf8');
    expect(thread).toContain('extras: obligationExtras');
    expect(thread).not.toContain('<ThreadObligations');
    const chat = readFileSync('components/shell/AIBar.tsx', 'utf8');
    expect(chat).toContain('interleaveThreadExtras(timeline, thread?.extras ?? [])');
    expect(chat).toContain('data-timeline-extra');
  });
});

describe('the stored lane hides under the live list', () => {
  test('the letter loses the needs-you region and nothing else', () => {
    const letter = needsYouLetterFixture();
    const out = withoutNeedsYouLane(letter);
    expect(out.regions.map((region) => region.id)).toEqual(
      letter.regions.map((region) => region.id).filter((id) => id !== NEEDS_YOU_LANE_ID),
    );
    expect(withoutNeedsYouLane(out)).toBe(out);
  });

  test('the editorial edition loses the lane module wherever the writer placed it', () => {
    const editorial = needsYouEditorialFixture();
    const before = JSON.stringify(editorial);
    expect(before).toContain('"title":"Needs you"');
    const out = withoutNeedsYouLane(editorial);
    expect(JSON.stringify(out)).not.toContain('"title":"Needs you"');
    expect(out.regions.length).toBeGreaterThan(0);
  });

  test('the brief canvas renders the live layer under the masthead and hides the lane for the current edition', () => {
    const queryClient = new QueryClient({ defaultOptions: { queries: { retry: false } } });
    const render = (live: boolean) =>
      renderToStaticMarkup(
        <QueryClientProvider client={queryClient}>
          <BriefLiveLayer.Provider value={{ node: <p data-live-list>Live</p>, hideNeedsYou: true }}>
            <BriefCanvas value={needsYouLetterFixture()} liveSections={live} />
          </BriefLiveLayer.Provider>
        </QueryClientProvider>,
      );
    const current = doc(render(true));
    expect(current.querySelector('[data-brief-live-layer] [data-live-list]')).not.toBeNull();
    expect(current.querySelector('[data-brief-region="needs-you"]')).toBeNull();
    // An old edition: the stored lane stays, and the live list does not show.
    const old = doc(render(false));
    expect(old.querySelector('[data-brief-live-layer]')).toBeNull();
    expect(old.querySelector('[data-brief-region="needs-you"]')).not.toBeNull();
  });

  test('a split or a grid that loses the lane keeps a valid shape, and other trees stay as they are', () => {
    const text = (value: string) => ({ kind: 'text', role: 'body', text: value }) as any;
    const lane = { kind: 'group', title: 'Needs you', children: [text('row')] } as any;
    const base = needsYouLetterFixture();
    const withTrees = (trees: Record<string, unknown>) => ({
      ...base,
      regions: Object.entries(trees).map(([id, tree]) => ({ ...base.regions[0], id, tree })),
    });
    const out = withoutNeedsYouLane(
      withTrees({
        leaf: text('stays'),
        kept: { kind: 'stack', children: [text('a'), text('b')] },
        split: { kind: 'split', children: [lane, text('alone')] },
        grid: { kind: 'grid', children: [lane, text('alone')] },
        stack: { kind: 'stack', children: [lane, text('stays'), text('too')] },
        gone: { kind: 'stack', children: [lane] },
      }) as any,
    );
    const tree = (id: string) => out.regions.find((region) => region.id === id)?.tree as any;
    expect(tree('leaf').kind).toBe('text');
    expect(tree('kept').children).toHaveLength(2);
    expect(tree('split')).toEqual(text('alone'));
    expect(tree('grid')).toEqual(text('alone'));
    expect(tree('stack').children).toHaveLength(2);
    expect(out.regions.map((region) => region.id)).not.toContain('gone');
  });

  test('Today mounts the layer around the brief', () => {
    const today = readFileSync('components/report/Today.tsx', 'utf8');
    expect(today).toContain('<TodayNeedsYouLayer>');
  });
});

describe('the routes to the page', () => {
  test('g n is in the sheet and the binding', () => {
    expect(SHORTCUTS).toContainEqual([['g', 'n'], 'Go to Needs you']);
    const binding = readFileSync('components/shell/ShortcutsBinding.tsx', 'utf8');
    expect(binding).toMatch(
      /e\.key === 'n'\) \{\s+e\.preventDefault\(\);\s+setPrimaryView\('notifications'\)/,
    );
  });

  test('the palette finds open items by title, asker, or place, never a code', () => {
    const entries = groups.flatMap((group) => group.entries);
    expect(searchNeedsYouItems(entries, 'Q3 numbers').map((hit) => hit.obligationId)).toContain(
      'ob_slack_numbers',
    );
    expect(searchNeedsYouItems(entries, 'northwind bank')).toEqual([]);
    expect(searchNeedsYouItems(entries, '#release')[0]).toMatchObject({
      id: 'needs-you:ob_slack_numbers',
      detail: 'Priya Raman, #release',
    });
    expect(searchNeedsYouItems(entries, '')).toEqual([]);
    expect(searchNeedsYouItems(entries, 'a', 2).length).toBeLessThanOrEqual(2);
    const palette = readFileSync('components/palette/CommandPalette.tsx', 'utf8');
    expect(palette).toContain('searchNeedsYouItems(');
    expect(palette).toContain('heading="Needs you"');
  });

  test('the page entry takes the name a flag user knows', () => {
    const pages = [
      { id: 'page:notifications', title: 'Notifications', detail: 'x' },
      { id: 'page:mail', title: 'Mail', detail: 'y' },
    ];
    expect(needsYouPages(pages, false)).toEqual(pages);
    expect(needsYouPages(pages, true)[0]).toMatchObject({ title: 'Needs you' });
    expect(needsYouPages(pages, true)[1]).toEqual(pages[1]);
  });

  test('the tab title carries the Now count', () => {
    expect(tabTitle('Albatross', 0)).toBe('Albatross');
    expect(tabTitle('Albatross', 3)).toBe('(3) Albatross');
    expect(readFileSync('components/needs-you/RailNeedsYouRow.tsx', 'utf8')).toContain(
      'useNeedsYouTabTitle(',
    );
  });
});

// ---- Components ------------------------------------------------------------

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

function todayProps(overrides: Partial<TodayNeedsYouProps> = {}) {
  const actions: { id: string; action: ObligationAction }[] = [];
  const opened: string[] = [];
  const replies: string[] = [];
  const props: TodayNeedsYouProps = {
    items: fixture.items,
    extras,
    timezone: TZ,
    now: NOW,
    post: async (obligation, action) => {
      actions.push({ id: obligation.id, action });
      const at = NOW + 60_000;
      const next: ObligationView =
        action.action === 'undo'
          ? { ...byId(obligation.id), updatedAt: at }
          : action.action === 'later'
            ? { ...obligation, state: 'snoozed', snoozedUntil: action.until, updatedAt: at }
            : { ...obligation, state: 'done', closedAt: at, closeReason: 'user_done', updatedAt: at };
      return {
        obligation: next,
        undoUntil: action.action === 'undo' ? undefined : Date.now() + UNDO_WINDOW_MS,
      };
    },
    loadDraft: async (obligation) => ({ draft: fixture.drafts[obligation.id] }),
    sendReply: async (obligation, body) => {
      replies.push(body);
      return {
        obligation: { ...obligation, state: 'done', closeReason: 'sent_reply', updatedAt: NOW + 60_000 },
        undoUntil: Date.now() + UNDO_WINDOW_MS,
      };
    },
    startAlbatross: async (obligation) => ({ workId: 'w', created: false, obligation }),
    copyText: async () => undefined,
    onOpenItem: (id) => {
      opened.push(id);
    },
    onOpenWork: () => undefined,
    onAlbatrossAction: () => undefined,
    ...overrides,
  };
  return { props, actions, opened, replies };
}

describe('the Today list', () => {
  const page = doc(renderToStaticMarkup(<TodayNeedsYou {...todayProps().props} />));

  test('it shows the capped rows with their actions in view, the count, and the way to the rest', () => {
    const head = page.querySelector('[data-today-needs-you] h2')?.textContent ?? '';
    expect(head).toBe('Needs you');
    expect(page.querySelectorAll('[data-needs-you-row]').length).toBe(TODAY_NEEDS_YOU_CAP);
    const texts = [...page.querySelectorAll('[data-needs-you-row] button')].map((node) => node.textContent);
    expect(texts).toContain('Copy code');
    // Every row has one action in view and a menu for the rest. No row is only information.
    for (const row of page.querySelectorAll('[data-needs-you-row]')) {
      const id = row.getAttribute('data-needs-you-row');
      expect(`${id}: ${row.querySelectorAll('[data-item-action]').length}`).toBe(`${id}: 1`);
    }
    // The code never goes into a label that a screen reader keeps.
    expect(
      page.querySelector('[data-needs-you-row="ob_code_now"] [data-item-more]')?.getAttribute('aria-label'),
    ).toBe('More actions for sign-in code');
    expect(page.querySelector('[data-today-more]')?.textContent).toBe('View all');
    // No group labels, no code value outside the code row.
    expect(page.querySelector('h2 + ul h2')).toBeNull();
  });

  test('show only the approval controls and keep the row available for context', () => {
    const approvals = projectNotifications({
      notifications: [],
      questions: [],
      checkin: null,
      approvals: [{ _id: 'x', title: 'Send estimate', status: 'pending', intentId: 'w' }],
    }).attention;
    const props = todayProps({ items: [], extras: approvals }).props;
    const result = doc(renderToStaticMarkup(<TodayLive {...props} events={[]} onOpenCalendar={() => {}} />));
    expect(result.querySelector('[data-today-note]')).toBeNull();
    const buttons = [...result.querySelectorAll('[data-needs-you-row] button')];
    expect(buttons[0].textContent).toContain('Send estimate');
    // The two decisions, then the menu with the rest.
    expect(buttons.slice(1).map((node) => node.textContent)).toEqual(['Approve', 'Decline', '']);
    expect(buttons.at(-1)?.hasAttribute('data-item-more')).toBe(true);
    expect(buttons.some((node) => node.getAttribute('tabindex') === '-1')).toBe(false);
  });

  test('match only the exact handoff target and preserve active work and separate decisions', () => {
    const runs = stepRunFixtures(NOW);
    const steps = [runs.approve, runs.needsAnswer, runs.readyDraft].map((run) => ({
      workId: 'w',
      workTitle: 'Trip',
      run,
    }));
    const pending = [
      { ...extras[0], id: 'approval:approval_fixture', kind: 'approval' as const },
      { ...extras[0], id: 'question:question_fixture', kind: 'question' as const },
    ];
    expect(homeHandoffs(steps, pending).map((row) => row.runId)).toEqual([runs.readyDraft.id]);
    expect(homeHandoffs(steps, [{ ...pending[1], id: 'question:other' }])).toHaveLength(3);
    expect(homeHandoffs(steps, [{ ...pending[0], attention: false }])).toHaveLength(3);
  });

  test('it takes no space when nothing is open', () => {
    const closedOnly = fixture.items.filter((item) => item.state !== 'open');
    expect(
      renderToStaticMarkup(<TodayNeedsYou {...todayProps({ items: closedOnly, extras: [] }).props} />),
    ).toBe('');
  });
});

describe('the Today list acts in place', () => {
  useBrowserGlobals();
  beforeAll(() => {
    setSystemTime(new Date(NOW));
  });
  afterAll(() => {
    setSystemTime();
  });
  // Four items: a code, a moved flight, a review, and a reply with a draft. All fit under the cap.
  const few = ['ob_code_now', 'ob_flight', 'ob_review', 'ob_sow'].map(byId);
  const mounted: ReactTestRenderer[] = [];
  const mount = async (props: TodayNeedsYouProps) => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(<TodayNeedsYou {...props} />);
    });
    mounted.push(renderer);
    return renderer;
  };
  // A row holds a menu. Its cleanup needs the browser globals, so it runs before they leave.
  afterEach(async () => {
    await act(async () => {
      for (const renderer of mounted.splice(0)) renderer.unmount();
    });
  });
  const rowOf = (renderer: ReactTestRenderer, id: string) =>
    renderer.root.findAll((node) => node.type === 'li' && node.props['data-needs-you-row'] === id)[0];
  const textOf = (node: ReactTestInstance | string): string =>
    typeof node === 'string' ? node : node.children.map(textOf).join('');
  const button = (renderer: ReactTestRenderer, id: string, label: string) =>
    rowOf(renderer, id).findAll((node) => node.type === 'button' && textOf(node) === label)[0];
  const undoOf = (renderer: ReactTestRenderer, id: string) =>
    rowOf(renderer, id).findAll(
      (node) => node.type === 'button' && node.props['data-item-result-action'] !== undefined,
    );
  const wordOf = (renderer: ReactTestRenderer, id: string) =>
    rowOf(renderer, id)
      .findAll((node) => node.type === 'span' && node.props.role === 'status')
      .map(textOf);

  // Radix portals are closed under the test renderer, so the tests call the
  // handler that the menu of the row calls, with the action that it shows.
  const menuAction = (renderer: ReactTestRenderer, id: string, actionId: ItemActionId, option = 0) => {
    const row = renderer.root.findAll((node) => node.type === NeedsYouRow && node.props.entry.id === id)[0];
    const action = row.props.actions.find((item: { id: string }) => item.id === actionId);
    return action ? () => row.props.onAction(action, action.options?.[option]) : undefined;
  };
  /** The whole path of "Ask Albatross to handle it": the menu, then the press in the dialog. */
  const delegate = async (renderer: ReactTestRenderer, id: string) => {
    await act(async () => menuAction(renderer, id, 'ask')?.());
    await act(async () => {
      await renderer.root.findByType(DelegateDialog).props.onStart('Handle it.');
    });
  };
  const press = async (run: (() => void) | undefined) =>
    act(async () => {
      run?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });

  test('one prepared reply replaces the duplicate action and leaves manual reply and the source available', async () => {
    let opened = 0;
    const replyTo = { accountId: 'acct', threadId: 't1', messageId: 'm1' };
    const { props } = todayProps({
      items: [{ ...byId('ob_sow'), draftReady: true, ...replyTo }],
      extras: [],
      homeActions: [
        {
          id: 'd',
          kind: 'decision',
          title: 'Draft',
          detail: '',
          replyTo,
          verb: 'Review reply',
          open: () => {},
          act: () => {
            opened++;
          },
        },
      ],
    });
    const renderer = await mount(props);
    expect(
      renderer.root.findAll((node) => node.type === 'div' && node.props['data-home-action']),
    ).toHaveLength(0);
    button(renderer, 'ob_sow', 'Review reply').props.onClick({ stopPropagation() {} });
    expect(opened).toBe(1);
    expect(menuAction(renderer, 'ob_sow', 'open_draft')).toBeFunction();
    expect(menuAction(renderer, 'ob_sow', 'ask')).toBeFunction();
  });

  test('Check impact stays on Home after queuing and opens the existing Work on the next tap', async () => {
    const opened: string[] = [];
    let starts = 0;
    const { props } = todayProps({
      items: [byId('ob_flight')],
      extras: [],
      startAlbatross: async (item) => {
        starts++;
        return {
          workId: 'w',
          created: true,
          runId: 'run',
          obligation: { ...item, workId: 'w', updatedAt: NOW + 1000 },
        };
      },
      onOpenWork: (id) => opened.push(id),
    });
    const renderer = await mount(props);
    await act(async () => {
      button(renderer, 'ob_flight', 'Check impact').props.onClick({ stopPropagation() {} });
    });
    expect(starts).toBe(1);
    expect(opened).toEqual([]);
    await act(async () => {
      button(renderer, 'ob_flight', 'Open work').props.onClick({ stopPropagation() {} });
    });
    expect(opened).toEqual(['w']);
    expect(starts).toBe(1);
  });

  test('preparing one item does not swallow the next action or move its error', async () => {
    const started: string[] = [];
    const pending = Promise.withResolvers<never>();
    const { props } = todayProps({
      items: [byId('ob_flight'), byId('ob_sow')],
      extras: [],
      startAlbatross: async (item) => {
        started.push(item.id);
        if (item.id === 'ob_flight') return pending.promise;
        return {
          workId: 'w',
          created: true,
          runId: 'run',
          obligation: { ...item, workId: 'w', updatedAt: NOW + 1000 },
        };
      },
    });
    const renderer = await mount(props);
    await act(async () => {
      button(renderer, 'ob_flight', 'Check impact').props.onClick({ stopPropagation() {} });
    });
    expect(button(renderer, 'ob_flight', 'Check impact').props.disabled).toBe(true);
    await delegate(renderer, 'ob_sow');
    expect(started).toEqual(['ob_flight', 'ob_sow']);
    await act(async () => pending.reject(new Error('Could not queue the flight')));
    const alerts = renderer.root.findAll((node) => node.type === 'p' && node.props.role === 'alert');
    expect(alerts).toHaveLength(1);
    expect(alerts[0].parent?.findByProps({ 'data-needs-you-row': 'ob_flight' })).toBeDefined();
    expect(menuAction(renderer, 'ob_sow', 'open_work')).toBeFunction();
  });

  test('a later action replaces only its own preparation failure and leaves Undo clean', async () => {
    const { props } = todayProps({
      items: [byId('ob_flight'), byId('ob_sow')],
      extras: [],
      startAlbatross: async () => {
        throw new Error('Offline');
      },
    });
    const post = props.post!;
    let shouldFail = true;
    const renderer = await mount({
      ...props,
      post: async (item, action) => {
        if (shouldFail) throw new Error('Could not mark done.');
        return post(item, action);
      },
    });
    const alerts = () =>
      renderer.root
        .findAll((node) => node.type === 'p' && node.props.role === 'alert')
        .map((node) => node.props.children);
    const check = () => button(renderer, 'ob_flight', 'Check impact').props.onClick({ stopPropagation() {} });
    await act(async () => check());
    await delegate(renderer, 'ob_sow');
    const failed = 'Couldn’t start work. Try again.';
    expect(alerts()).toEqual([failed, failed]);
    await act(async () => menuAction(renderer, 'ob_flight', 'done')?.());
    expect(alerts()).toContain('Could not mark done.');
    expect(alerts()).toContain(failed);
    await act(async () => check());
    shouldFail = false;
    await act(async () => menuAction(renderer, 'ob_flight', 'done')?.());
    expect(alerts()).toEqual([failed]);
    expect(undoOf(renderer, 'ob_flight')).toHaveLength(1);
  });

  test('an answer to an invitation shows the exact event first, then closes with no Undo', async () => {
    const { props, actions } = todayProps({ items: [byId('ob_rsvp')], extras: [] });
    const renderer = await mount(props);
    await press(() => button(renderer, 'ob_rsvp', 'Accept').props.onClick({ stopPropagation() {} }));
    // The press asks. Nothing went to the calendar yet.
    expect(actions).toEqual([]);
    const dialog = renderer.root.findByType(ConfirmItemDialog);
    expect(dialog.props.item.title).toBe(byId('ob_rsvp').title);
    // The item of a series stands for each date, and it does not say if there is a series.
    expect(answerNote(dialog.props.item)).toEndWith(SERIES_NOTE);
    expect(answerNote({ from: 'Dana Osei', email: 'dana@northwind.example' })).toBe(
      'Dana Osei (dana@northwind.example) and the calendar get your answer at once. It has no Undo.',
    );
    await press(() => dialog.props.onConfirm());
    expect(renderer.root.findAllByType(ConfirmItemDialog)).toHaveLength(0);
    expect(actions).toEqual([{ id: 'ob_rsvp', action: { action: 'rsvp', response: 'yes' } }]);
    expect(wordOf(renderer, 'ob_rsvp')).toEqual(['Accepted']);
    expect(undoOf(renderer, 'ob_rsvp')).toHaveLength(0);
  });

  test('an answer that fails keeps the dialog open with the reason and the row in place', async () => {
    const { props } = todayProps({
      items: [byId('ob_rsvp')],
      extras: [],
      post: async () => {
        throw new Error('The calendar is offline.');
      },
    });
    const renderer = await mount(props);
    await press(menuAction(renderer, 'ob_rsvp', 'decline'));
    await press(() => renderer.root.findByType(ConfirmItemDialog).props.onConfirm());
    const dialog = renderer.root.findByType(ConfirmItemDialog);
    expect(dialog.props).toMatchObject({ busy: false, error: 'The calendar is offline.' });
    expect(menuAction(renderer, 'ob_rsvp', 'accept')).toBeFunction();
  });

  test('Ask Albatross proposes one instruction and starts only after the press', async () => {
    const started: [string, string | undefined][] = [];
    const { props } = todayProps({
      items: [byId('ob_flight')],
      extras: [],
      startAlbatross: async (item, instruction) => {
        started.push([item.id, instruction]);
        return {
          workId: 'w',
          created: true,
          runId: 'run',
          obligation: { ...item, workId: 'w', updatedAt: NOW + 1000 },
        };
      },
    });
    const renderer = await mount(props);
    await press(menuAction(renderer, 'ob_flight', 'ask'));
    expect(started).toEqual([]);
    await act(async () => {
      await renderer.root.findByType(DelegateDialog).props.onStart('Find a later train.');
    });
    expect(started).toEqual([['ob_flight', 'Find a later train.']]);
    expect(menuAction(renderer, 'ob_flight', 'open_work')).toBeFunction();
  });

  test('a change that fails puts the row back with the reason, although Done showed at once', async () => {
    const answer = Promise.withResolvers<never>();
    const { props } = todayProps({ items: [byId('ob_flight')], extras: [], post: () => answer.promise });
    const renderer = await mount(props);
    await act(async () => {
      menuAction(renderer, 'ob_flight', 'done')?.();
    });
    expect(wordOf(renderer, 'ob_flight')).toEqual(['Done']);
    await act(async () => answer.reject(new Error('The server said no.')));
    expect(wordOf(renderer, 'ob_flight')).toEqual([]);
    expect(menuAction(renderer, 'ob_flight', 'done')).toBeFunction();
    const alert = renderer.root.findAll((node) => node.type === 'p' && node.props.role === 'alert')[0];
    expect(alert?.props.children).toBe('The server said no.');
  });

  test('a failed copy does not say Copied', async () => {
    const { props } = todayProps({ items: few, extras: [] });
    const renderer = await mount({
      ...props,
      copyText: async () => {
        throw new Error('denied');
      },
    });
    await act(async () => {
      button(renderer, 'ob_code_now', 'Copy code').props.onClick({ stopPropagation() {} });
      await Promise.resolve();
    });
    expect(button(renderer, 'ob_code_now', 'Copied')).toBeUndefined();
  });

  test('the count holds the rows of the list, not the items that wait on others', async () => {
    const waiting = fixture.items.find((item) => item.kind === 'waiting');
    expect(waiting).toBeDefined();
    const { props } = todayProps({ items: [byId('ob_flight'), waiting!], extras: [] });
    const renderer = await mount(props);
    expect(
      renderer.root.findAll((node) => node.props['data-needs-you-row'] !== undefined && node.type === 'li'),
    ).toHaveLength(1);
  });

  test('Done on a row of notices closes each notice of the sender, and Undo brings them all back', async () => {
    const notice = (id: string, createdAt: number): ObligationView => ({
      ...byId('ob_card'),
      id,
      kind: 'change',
      asker: 'Lumen Hosting',
      sourceKey: `mail:acct:${id}`,
      createdAt,
      updatedAt: createdAt,
    });
    const items = [notice('n1', NOW - 1000), notice('n2', NOW - 2000), notice('n3', NOW - 3000)];
    const { props, actions } = todayProps({
      items,
      extras: [],
      post: async (obligation, action) => ({
        obligation:
          action.action === 'undo'
            ? { ...obligation, state: 'open', updatedAt: NOW + 120_000 }
            : {
                ...obligation,
                state: 'done',
                closedAt: NOW,
                closeReason: 'user_done',
                updatedAt: NOW + 60_000,
              },
        undoUntil: action.action === 'undo' ? undefined : Date.now() + UNDO_WINDOW_MS,
      }),
    });
    const logged: string[] = [];
    const post = props.post!;
    const renderer = await mount({
      ...props,
      post: async (obligation, action) => {
        logged.push(`${action.action}:${obligation.id}`);
        return post(obligation, action);
      },
    });
    expect(actions).toEqual([]);
    expect(
      renderer.root.findAll((node) => node.type === 'li' && node.props['data-needs-you-row']),
    ).toHaveLength(1);
    await act(async () => {
      menuAction(renderer, 'n1', 'done')?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(logged.sort()).toEqual(['done:n1', 'done:n2', 'done:n3']);
    const undo = undoOf(renderer, 'n1')[0];
    await act(async () => {
      undo.props.onClick({ stopPropagation() {} });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(logged.filter((entry) => entry.startsWith('undo')).sort()).toEqual([
      'undo:n1',
      'undo:n2',
      'undo:n3',
    ]);
  });

  test('an Undo before the first answer leaves the other notices of the sender alone', async () => {
    const notice = (id: string, createdAt: number): ObligationView => ({
      ...byId('ob_card'),
      id,
      kind: 'change',
      asker: 'Lumen Hosting',
      sourceKey: `mail:acct:${id}`,
      createdAt,
      updatedAt: createdAt,
    });
    const first = Promise.withResolvers<void>();
    const logged: string[] = [];
    const { props } = todayProps({
      items: [notice('n1', NOW - 1000), notice('n2', NOW - 2000), notice('n3', NOW - 3000)],
      extras: [],
      post: async (obligation, action) => {
        logged.push(`${action.action}:${obligation.id}`);
        if (action.action === 'undo')
          return { obligation: { ...obligation, state: 'open', updatedAt: NOW + 120_000 } };
        await first.promise;
        return {
          obligation: { ...obligation, state: 'done', closedAt: NOW, updatedAt: NOW + 60_000 },
          undoUntil: Date.now() + UNDO_WINDOW_MS,
        };
      },
    });
    const renderer = await mount(props);
    await act(async () => menuAction(renderer, 'n1', 'done')?.());
    await act(async () => undoOf(renderer, 'n1')[0].props.onClick({ stopPropagation() {} }));
    expect(logged).toEqual(['done:n1']);
    await act(async () => {
      first.resolve();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    // The lead comes back. The other two never closed, so nothing asks to undo them.
    expect(logged).toEqual(['done:n1', 'undo:n1']);
    expect(undoOf(renderer, 'n1')).toHaveLength(0);
  });

  test('a lead notice that fails leaves the other notices of its sender open', async () => {
    const notice = (id: string, createdAt: number): ObligationView => ({
      ...byId('ob_card'),
      id,
      kind: 'change',
      asker: 'Lumen Hosting',
      sourceKey: `mail:acct:${id}`,
      createdAt,
      updatedAt: createdAt,
    });
    const logged: string[] = [];
    const { props } = todayProps({
      items: [notice('n1', NOW - 1000), notice('n2', NOW - 2000)],
      extras: [],
      post: async (obligation) => {
        logged.push(obligation.id);
        throw new Error('down');
      },
    });
    const renderer = await mount(props);
    await act(async () => {
      menuAction(renderer, 'n1', 'done')?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(logged).toEqual(['n1']);
    const alert = renderer.root.findAll((node) => node.type === 'p' && node.props.role === 'alert')[0];
    expect(alert?.props.children).toBe('down');
  });

  test('Done closes the row at once, keeps it in place with Undo, and Undo brings it back', async () => {
    const { props, actions } = todayProps({ items: few, extras: [] });
    const renderer = await mount(props);
    await act(async () => {
      menuAction(renderer, 'ob_review', 'done')?.();
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(actions).toEqual([{ id: 'ob_review', action: { action: 'done' } }]);
    const undo = undoOf(renderer, 'ob_review')[0];
    expect(undo).toBeDefined();
    expect(wordOf(renderer, 'ob_review')).toEqual(['Done']);
    await act(async () => {
      undo.props.onClick({ stopPropagation() {} });
      await new Promise((resolve) => setTimeout(resolve, 0));
    });
    expect(actions.at(-1)).toEqual({ id: 'ob_review', action: { action: 'undo' } });
    expect(menuAction(renderer, 'ob_review', 'done')).toBeDefined();
  });

  test('Undo of a sent reply reaches the server, also after a Done that failed', async () => {
    const asked: string[] = [];
    const { props } = todayProps({
      items: few,
      extras: [],
      post: async (obligation, action) => {
        asked.push(action.action);
        if (action.action === 'done') throw new Error('down');
        return { obligation: { ...obligation, state: 'open', updatedAt: NOW + 120_000 } };
      },
      sendReply: async (obligation) => ({
        obligation: { ...obligation, state: 'done', closeReason: 'sent_reply', updatedAt: NOW + 60_000 },
        undoUntil: Date.now() + UNDO_WINDOW_MS,
      }),
    });
    const renderer = await mount(props);
    await press(menuAction(renderer, 'ob_sow', 'done'));
    await press(() => button(renderer, 'ob_sow', 'Reply').props.onClick({ stopPropagation() {} }));
    const send = renderer.root.find((node) => node.type === 'button' && node.props.children === 'Send reply');
    await press(() => send.props.onClick());
    await press(() => undoOf(renderer, 'ob_sow')[0].props.onClick({ stopPropagation() {} }));
    expect(asked).toEqual(['done', 'undo']);
  });

  test('Undo after a lost answer reaches the server; after a refusal there is nothing to undo', async () => {
    for (const [failure, expected] of [
      [new Error('Could not save this change.'), ['done', 'undo']],
      [new RequestRefused('This item is already closed.'), ['done']],
    ] as const) {
      const asked: string[] = [];
      let answer!: () => void;
      const waits = new Promise<void>((resolve) => {
        answer = resolve;
      });
      const { props } = todayProps({
        items: few,
        extras: [],
        post: async (obligation, action) => {
          asked.push(action.action);
          if (action.action === 'undo')
            return { obligation: { ...obligation, state: 'open', updatedAt: NOW + 120_000 } };
          await waits;
          throw failure;
        },
      });
      const renderer = await mount(props);
      await press(menuAction(renderer, 'ob_review', 'done'));
      await press(() => undoOf(renderer, 'ob_review')[0].props.onClick({ stopPropagation() {} }));
      expect(asked).toEqual(['done']);
      await press(answer);
      expect(asked).toEqual([...expected]);
      expect(menuAction(renderer, 'ob_review', 'done')).toBeDefined();
    }
  });

  test('when neither answer arrives, the row says that the change is not certain', async () => {
    let answer!: () => void;
    const waits = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const { props } = todayProps({
      items: few,
      extras: [],
      post: async (_obligation, action) => {
        if (action.action === 'done') await waits;
        throw new Error('Could not save this change.');
      },
    });
    const renderer = await mount(props);
    await press(menuAction(renderer, 'ob_review', 'done'));
    await press(() => undoOf(renderer, 'ob_review')[0].props.onClick({ stopPropagation() {} }));
    await press(answer);
    const alerts = renderer.root.findAll((node) => node.type === 'p' && node.props.role === 'alert');
    expect(alerts.map((node) => node.props.children)).toEqual([
      'The connection failed, so this change is not certain. Check the item again.',
    ]);
  });

  test('Remind me puts the row off through the row menu and says so with Undo', async () => {
    const { props, actions } = todayProps({ items: few, extras: [] });
    const renderer = await mount(props);
    await press(menuAction(renderer, 'ob_flight', 'remind'));
    expect(actions[0]).toEqual({
      id: 'ob_flight',
      action: { action: 'later', until: laterOptions(NOW, TZ)[0].until },
    });
    expect(wordOf(renderer, 'ob_flight')).toEqual(['Put off']);
    expect(undoOf(renderer, 'ob_flight')).toHaveLength(1);
  });

  test('the source opens the addressed thread while the reply draft stays editable across collapse', async () => {
    const opened: string[] = [];
    const reply = {
      ...byId('ob_sow'),
      source: 'mail' as const,
      accountId: 'a',
      threadId: 't',
      due: 'none' as const,
      dueAt: undefined,
    };
    const { props } = todayProps({
      items: [
        ...Array.from({ length: 7 }, (_, i) => ({
          ...byId('ob_review'),
          id: String(i),
          due: 'today' as const,
        })),
        reply,
      ],
      extras: [],
      onOpenMail: (account, thread) => opened.push([account, thread].join('/')),
    });
    const renderer = await mount(props);
    const more = renderer.root.find((node) => node.type === 'button' && node.props['data-today-more']);
    await act(async () => {
      more.props.onClick();
    });
    await act(async () => {
      rowOf(renderer, 'ob_sow').findAllByType('button')[0].props.onClick();
    });
    expect(opened).toEqual(['a/t']);
    await act(async () => {
      button(renderer, 'ob_sow', 'Reply').props.onClick({ stopPropagation() {} });
    });
    await act(async () => {
      renderer.root.findByType('textarea').props.onChange({ target: { value: 'Keep this draft' } });
    });
    await act(async () => {
      more.props.onClick();
    });
    expect(renderer.root.findByType('textarea').props.value).toBe('Keep this draft');
  });

  test('Reply opens the prepared draft under the row and Send reply sends it', async () => {
    const { props, replies } = todayProps({ items: few, extras: [] });
    const renderer = await mount(props);
    await act(async () => {
      button(renderer, 'ob_sow', 'Reply').props.onClick({ stopPropagation() {} });
    });
    const card = renderer.root.findAll((node) => node.props['data-today-reply'] === 'ob_sow')[0];
    expect(card).toBeDefined();
    const field = card.findAll((node) => node.type === 'textarea')[0];
    expect(field.props.value).toContain('November 16');
    const send = card.findAll((node) => node.type === 'button' && node.props.children === 'Send reply')[0];
    await act(async () => {
      send.props.onClick();
    });
    expect(replies.length).toBe(1);
    expect(renderer.root.findAll((node) => node.props['data-today-reply'] === 'ob_sow').length).toBe(0);
    expect(undoOf(renderer, 'ob_sow')).toHaveLength(1);
  });

  test('a reply names the mail that was on the screen when it opened, and a newer mail stops it once', async () => {
    const sent: (string | undefined)[] = [];
    const list = (messageId: string) => few.map((item) => ({ ...item, messageId }));
    const { props } = todayProps({
      items: list('m_1'),
      extras: [],
      sendReply: async (obligation) => {
        sent.push(obligation.messageId);
        if (obligation.messageId !== 'm_2') throw new Error(NEWER_MAIL);
        return { obligation: { ...obligation, state: 'done', closeReason: 'sent_reply' } };
      },
    });
    const renderer = await mount(props);
    await act(async () => {
      button(renderer, 'ob_sow', 'Reply').props.onClick({ stopPropagation() {} });
    });
    await act(async () => renderer.update(<TodayNeedsYou {...props} items={list('m_2')} />));
    const send = () =>
      renderer.root.find((node) => node.type === 'button' && node.props.children === 'Send reply');
    await act(async () => send().props.onClick());
    expect(sent).toEqual(['m_1']);
    expect(renderer.root.findAll((node) => node.children.includes(NEWER_MAIL)).length).toBeGreaterThan(0);
    await act(async () => send().props.onClick());
    expect(sent).toEqual(['m_1', 'm_2']);
  });

  test('the row opens its item and View all expands the queue in place', async () => {
    const { props, opened } = todayProps({ items: few, extras: [] });
    const renderer = await mount(props);
    await act(async () => {
      rowOf(renderer, 'ob_sow')
        .findAll((node) => node.type === 'button')[0]
        .props.onClick();
    });
    expect(opened).toEqual(['ob_sow']);
    const full = await mount(todayProps({ onOpenItem: (id) => opened.push(id) }).props);
    const foot = full.root.findAll(
      (node) => node.type === 'button' && node.props['data-today-more'] !== undefined,
    )[0];
    await act(async () => {
      foot.props.onClick();
    });
    expect(opened).toEqual(['ob_sow']);
    expect(foot.props['aria-expanded']).toBe(true);
    const count = () =>
      full.root.findAll((node) => node.type === 'li' && node.props['data-needs-you-row']).length;
    expect(count()).toBeGreaterThan(TODAY_NEEDS_YOU_CAP);
    await act(async () => {
      foot.props.onClick();
    });
    expect(foot.props['aria-expanded']).toBe(false);
  });

  test('one list prioritizes urgent mail, makes room for both reviews and work, and keeps actions distinct', async () => {
    const calls: string[] = [];
    const homeActions = Array.from({ length: 8 }, (_, i) => ({
      id: `decision:${i}`,
      kind: 'decision' as const,
      title: `Quote ${i}`,
      detail: 'Price changed',
      verb: 'Review reply',
      act: () => {
        calls.push(`review:${i}`);
      },
      open: () => {
        calls.push(`mail:${i}`);
      },
    }));
    const renderer = await mount(
      todayProps({
        items: [byId('ob_code_now')],
        extras: [],
        homeActions: [
          ...homeActions,
          {
            id: 'handoff:1',
            kind: 'handoff',
            title: 'Invoice',
            detail: 'Two files',
            verb: 'Open files',
            open: () => {
              calls.push('work');
            },
            act: () => {
              calls.push('files');
            },
          },
        ],
      }).props,
    );
    const list = renderer.root;
    const buttons = () => list.findAll((node) => node.type === 'button');
    expect(buttons()[0].props['data-today-more']).toBe(true);
    expect(buttons()[1].parent?.props['data-needs-you-row']).toBe('ob_code_now');
    const click = async (label: string) =>
      act(async () => {
        buttons()
          .find((node) => node.props['aria-label'] === label)
          ?.props.onClick({ stopPropagation() {} });
      });
    await click('Open files: Invoice');
    await click('Review reply: Quote 7');
    expect(calls).toEqual(['files']);
    await act(async () => {
      buttons()[0].props.onClick();
    });
    await click('Review reply: Quote 7');
    expect(calls).toEqual(['files', 'review:7']);
  });
});

describe('the reader strip', () => {
  const dana = [byId('ob_sow')];
  const html = renderToStaticMarkup(
    <ThreadNeedsYouStrip items={dana} now={NOW} timezone={TZ} onDraftReply={() => {}} />,
  );
  const page = doc(html);

  test('it says what the user owes, why, and offers its best action and a menu', () => {
    const strip = page.querySelector('[data-thread-needs-you="ob_sow"]');
    expect(strip).not.toBeNull();
    expect(strip?.textContent).toContain(THREAD_STRIP_COPY.kicker);
    expect(strip?.textContent).toContain(byId('ob_sow').title);
    expect(strip?.textContent).toContain(byId('ob_sow').why as string);
    const labels = [...(strip?.querySelectorAll('button') ?? [])].map((node) => node.textContent);
    expect(labels).toEqual(['Reply', '']);
    expect(strip?.querySelector('[data-item-more]')?.getAttribute('aria-label')).toBe(
      `More actions for ${byId('ob_sow').title}`,
    );
    // No icon before the words of a button.
    expect(strip?.querySelector('[data-item-action] svg')).toBeNull();
  });

  test('a thread without an open item has no strip; a closed item does not count', () => {
    expect(
      renderToStaticMarkup(
        <ThreadNeedsYouStrip items={[byId('ob_kickoff')]} now={NOW} timezone={TZ} onDraftReply={() => {}} />,
      ),
    ).toBe('');
  });

  test('the reader mounts the strip under the title bar and the inbox marks the row from one map', () => {
    const reader = readFileSync('components/thread/ThreadView.tsx', 'utf8');
    expect(reader).toContain('<ThreadNeedsYou accountId={account || null} threadId={threadId} />');
    const inbox = readFileSync('components/inbox/Inbox.tsx', 'utf8');
    expect(inbox).toContain('const needsYouMarks = useNeedsYouThreadMarks();');
    expect(inbox).toContain('needsYou={needsYouMarks.get(mailThreadKey(rowAccount, it._id))}');
    expect(inbox).toContain('data-needs-you-mark');
  });
});

describe('a change that fails outside the lists', () => {
  useBrowserGlobals();
  const mounted: ReactTestRenderer[] = [];
  const mount = async (element: ReactElement) => {
    let renderer!: ReactTestRenderer;
    await act(async () => {
      renderer = create(element);
    });
    mounted.push(renderer);
    return renderer;
  };
  afterEach(async () => {
    await act(async () => {
      for (const renderer of mounted.splice(0)) renderer.unmount();
    });
  });
  const alerts = (renderer: ReactTestRenderer) =>
    renderer.root
      .findAll((node) => node.type === 'p' && node.props.role === 'alert')
      .map((node) => node.props.children);
  const controls = (renderer: ReactTestRenderer) => renderer.root.findAllByType(ItemActions);
  const refuse = async () => {
    throw new RequestRefused(NEWER_MAIL_TO_CLOSE);
  };

  test('the strip goes at once, comes back, and says why', async () => {
    let answer!: () => void;
    const waits = new Promise<void>((resolve) => {
      answer = resolve;
    });
    const renderer = await mount(
      <ThreadNeedsYouStrip
        items={[byId('ob_sow')]}
        now={NOW}
        timezone={TZ}
        onDraftReply={() => {}}
        post={async () => {
          await waits;
          return refuse();
        }}
      />,
    );
    let done: unknown;
    await act(async () => {
      done = controls(renderer)[0].props.handlers.done({});
    });
    // The prediction takes the strip away, and its controls with it.
    expect(renderer.toJSON()).toBeNull();
    await act(async () => {
      answer();
      await done;
    });
    expect(controls(renderer)).toHaveLength(1);
    expect(alerts(renderer)).toEqual([NEWER_MAIL_TO_CLOSE]);
  });

  test('the event dialog says why for each kind of item, one time', async () => {
    const item = { ...byId('ob_prepare'), workId: undefined };
    const renderer = await mount(
      <CalendarNeedsYouItems items={[item]} now={NOW} timezone={TZ} post={refuse}>
        <EventNeedsYou event={{ accountId: String(item.accountId), id: String(item.eventId) }} />
      </CalendarNeedsYouItems>,
    );
    await act(async () => {
      await controls(renderer)[0].props.handlers.done({});
    });
    expect(controls(renderer)).toHaveLength(1);
    expect(alerts(renderer)).toEqual([NEWER_MAIL_TO_CLOSE]);
  });

  test('the result of an action goes with its mail: a newer mail of the same item gets its own actions', async () => {
    const deps = { ...appItemActionDeps, now: () => NOW, startObligation: async () => ({ workId: 'w1' }) };
    const strip = (patch: Partial<ObligationView>) => (
      <ThreadNeedsYouStrip
        items={[{ ...byId('ob_sow'), ...patch }]}
        now={NOW}
        timezone={TZ}
        onDraftReply={() => {}}
        deps={deps}
      />
    );
    const renderer = await mount(strip({ messageId: 'm1' }));
    const bars = () => renderer.root.findAllByType(ItemActionBar);
    const { actions, onRun } = bars()[0].props;
    await act(async () => onRun(actions.find((action: { id: string }) => action.id === 'ask')));
    await act(async () => {
      await renderer.root.findByType(DelegateDialog).props.onStart('Handle it.');
    });
    // The word of the start and the way to its work take the place of the buttons.
    expect(bars()).toHaveLength(0);
    // A change that is not a new mail, for example a prepared draft, keeps them.
    await act(async () => renderer.update(strip({ messageId: 'm1', updatedAt: NOW + 1 })));
    expect(bars()).toHaveLength(0);
    await act(async () => renderer.update(strip({ messageId: 'm2', updatedAt: NOW + 2 })));
    expect(bars()).toHaveLength(1);
  });
});

describe('the calendar', () => {
  const ACCOUNT = String(fixture.items.find((item) => item.eventId === 'evt_harbor_followup')?.accountId);
  const html = renderToStaticMarkup(
    <CalendarNeedsYouItems items={fixture.items} now={NOW} timezone={TZ}>
      <EventNeedsYouMark event={{ accountId: ACCOUNT, id: 'evt_harbor_followup' }} />
      <EventNeedsYouMark event={{ accountId: ACCOUNT, id: 'evt_plain' }} />
      <EventNeedsYou event={{ accountId: ACCOUNT, id: 'evt_harbor_followup' }} />
      <EventNeedsYou event={{ accountId: ACCOUNT, id: 'evt_board_checkin' }} />
    </CalendarNeedsYouItems>,
  );
  const page = doc(html);

  test('an event with an item gets one mark; the dialog shows the three answers for an invitation and the best action for preparation', () => {
    expect(page.querySelectorAll('[data-needs-you-event-mark]').length).toBe(1);
    const rsvp = page.querySelector('[data-event-obligation="ob_rsvp"]');
    const labels = [...(rsvp?.querySelectorAll('button') ?? [])].map((node) => node.textContent);
    expect(labels).toEqual(['Accept', 'Maybe', 'Decline', '']);
    expect(rsvp?.textContent).toContain(CALENDAR_NEEDS_YOU_COPY.rsvpNote);
    const prepare = page.querySelector('[data-event-obligation="ob_prepare"]');
    // This meeting already has an Albatross that prepares it.
    expect([...(prepare?.querySelectorAll('button') ?? [])].map((node) => node.textContent)).toEqual([
      'Open work',
      '',
    ]);
  });

  test('the surface, the dialog, and the block are wired', () => {
    expect(readFileSync('components/calendar/CalendarSurface.tsx', 'utf8')).toContain(
      '<CalendarNeedsYouProvider>',
    );
    expect(readFileSync('components/calendar/engine/event-details-dialog.tsx', 'utf8')).toContain(
      '<EventNeedsYou event={event} />',
    );
    expect(readFileSync('components/calendar/engine/event-block.tsx', 'utf8')).toContain(
      '<EventNeedsYouMark event={event} />',
    );
  });
});

describe('the palette', () => {
  test('the Needs you read sits outside the search state, so a failure keeps what the user typed', () => {
    const source = readFileSync('components/palette/CommandPalette.tsx', 'utf8');
    expect(source).toContain('<NeedsYouGate fallback={null}>');
    expect(source).toContain('<NeedsYouFeed onData={setNeedsYou} />');
  });
});

describe('the row grammar', () => {
  test('the page row shows its best action and its menu at once, and the due day stays in view', () => {
    const entry = { type: 'obligation' as const, id: 'ob_sow', obligation: byId('ob_sow') };
    const html = renderToStaticMarkup(
      <ul>
        <NeedsYouRow
          entry={entry}
          now={NOW}
          timezone={TZ}
          selected={false}
          focusable
          onOpen={() => {}}
          onKeyDown={() => {}}
          actions={entryActions(entry, { now: NOW, timezone: TZ })}
          onAction={() => {}}
          registerRef={() => {}}
        />
      </ul>,
    );
    const page = doc(html);
    expect(page.querySelector('[data-item-action]')?.textContent).toBe('Reply');
    expect(page.querySelector('[data-item-more]')).not.toBeNull();
    expect(page.querySelector('[data-needs-you-due]')?.textContent).toBe('Due Friday');
    expect(html).not.toContain('group-hover:invisible');
    expect(html).not.toContain(' · ');
  });
});
