/**
 * Live reads and item actions of the fictional account. The rules are the real ones
 * (`recommend`); the store is this page. Nothing goes to an account or a server.
 */

import type { ScheduleEvent } from '../../components/needs-you/TodaySchedule';
import { type AgentDesk, type MailAgent, needsReview } from '../../lib/mail/agents';
import type {
  NeedsYouSnapshot,
  ObligationAction,
  ObligationActionResponse,
  ObligationView,
} from '../../lib/obligations/contract';
import { CLOSED_STATES, UNDO_WINDOW_MS } from '../../lib/obligations/contract';
import { type AgendaEvent, recommend } from '../../lib/obligations/recommend';
import type { RowEvidence } from '../../lib/obligations/rules';

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const start = Date.now();
const at = (hour: number, days = 0) => {
  const date = new Date(start + days * DAY);
  date.setHours(hour, 0, 0, 0);
  return date.getTime();
};
const timezone = Intl.DateTimeFormat().resolvedOptions().timeZone;

type Row = { view: ObligationView; evidence?: RowEvidence };

function row(
  view: Partial<ObligationView> & Pick<ObligationView, 'id' | 'kind' | 'title' | 'asker'>,
  evidence?: RowEvidence,
): Row {
  const sent = view.createdAt ?? start - 3 * HOUR;
  return {
    view: {
      state: 'open',
      source: 'mail',
      sourceKey: `mail:fixture:${view.threadId ?? view.id}`,
      accountId: 'fixture',
      due: 'none',
      pushLevel: 'none',
      probability: 0.94,
      createdAt: sent,
      updatedAt: sent,
      ...view,
    },
    evidence,
  };
}

/** Every person and company is invented. The names agree with `previewCapabilities`. */
let rows: Row[] = [
  row(
    {
      id: 'reply',
      kind: 'reply',
      title: 'Can you confirm the photography dates by 5 PM today?',
      asker: 'Maya Reed',
      askerAddress: 'maya@example.test',
      excerpt: 'The studio holds the two dates until 5 PM today. After that they go to another client.',
      threadId: 'thread-0',
      messageId: 'message-1',
      due: 'today',
      dueAt: at(17),
      draftReady: true,
    },
    {
      dueText: 'by 5 PM today',
      dueWholeDay: false,
      reason: 'After that they go to another client.',
      reasonAt: start - 3 * HOUR,
      reasonMessageId: 'message-1',
      asks: 1,
      named: true,
    },
  ),
  row(
    {
      id: 'payment',
      kind: 'change',
      title: 'Your payment of $36.00 could not be processed.',
      asker: 'Lumen Hosting',
      askerAddress: 'billing@lumen.example',
      threadId: 'thread-2',
      messageId: 'message-1',
      due: 'soon',
      dueAt: at(18, 2),
      createdAt: start - 8 * HOUR,
    },
    {
      problem: 'finance',
      reason: 'The site goes offline when the balance stays open.',
      reasonAt: start - 8 * HOUR,
      reasonMessageId: 'message-1',
    },
  ),
  row(
    {
      id: 'slack',
      kind: 'reply',
      title: 'Which logo goes on the sign?',
      asker: 'Theo Park',
      source: 'slack',
      sourceKey: 'slack:C1:1',
      sourceLabel: '#launch',
      url: 'https://slack.example.test/archives/C1/p1',
      due: 'today',
      createdAt: start - 50 * MINUTE,
    },
    { asks: 2, named: true },
  ),
  row(
    {
      id: 'review',
      kind: 'action',
      title: 'Review: Move the invoice export to the new queue',
      asker: 'Priya Raman',
      source: 'github',
      sourceKey: 'github:northwind/web#491',
      sourceLabel: 'northwind/web #491',
      url: 'https://github.example.test/northwind/web/pull/491',
      due: 'soon',
      createdAt: start - 20 * HOUR,
    },
    { state: 'review_requested', named: true },
  ),
  row({
    id: 'invite',
    kind: 'rsvp',
    title: 'Answer the invitation: Copy review',
    asker: 'Maya Reed',
    source: 'calendar',
    sourceKey: 'calendar:fixture:copy-review',
    sourceLabel: 'Copy review',
    eventId: 'copy-review',
    eventStart: at(11, 1),
    due: 'soon',
    dueAt: at(11, 1),
  }),
  row(
    {
      id: 'quotes',
      kind: 'action',
      title: 'Collect three quotes for the printer',
      asker: 'Studio North',
      askerAddress: 'office@studio-north.example',
      threadId: 'thread-1',
      messageId: 'message-1',
      due: 'soon',
      dueAt: at(17, 3),
      createdAt: start - 26 * HOUR,
    },
    { promise: true, named: true },
  ),
  row({
    id: 'waiting',
    kind: 'waiting',
    title: 'The signed lease',
    asker: 'Harbor Lane Rentals',
    askerAddress: 'desk@harbor-lane.example',
    threadId: 'thread-4',
    messageId: 'message-1',
    createdAt: start - 4 * DAY,
  }),
];

export const previewDay: ScheduleEvent[] = [
  {
    id: 'fixture:planning',
    accountId: 'fixture',
    calendarId: 'preview-calendar',
    title: 'North House planning',
    startAt: at(10),
    endAt: at(11),
    location: 'Studio',
  },
  {
    id: 'fixture:review',
    accountId: 'fixture',
    calendarId: 'preview-calendar',
    title: 'Studio design review',
    startAt: at(14),
    endAt: at(15),
    joinUrl: 'https://meet.example.test/studio',
  },
];

const agenda: AgendaEvent[] = previewDay.map((event) => ({
  id: event.id,
  title: event.title,
  startAt: event.startAt,
  endAt: event.endAt,
  people: ['maya@example.test'],
  held: true,
}));

function snapshot(): NeedsYouSnapshot {
  const now = Date.now();
  const picks = recommend({
    items: rows.map(({ view, evidence }) => ({ view, evidence, sourceAt: view.createdAt })),
    events: agenda,
    signals: {},
    now,
    timezone,
  });
  return {
    enabled: true,
    timezone,
    items: rows.map(({ view }) => {
      const recommendation = picks.get(view.id);
      return recommendation ? { ...view, why: recommendation.why ?? view.why, recommendation } : view;
    }),
  };
}

const agent = (over: Partial<MailAgent> & Pick<MailAgent, '_id' | 'name' | 'instruction'>): MailAgent => ({
  accountId: 'fixture',
  sender: '',
  subject: '',
  action: 'reply',
  fields: [],
  status: 'active',
  updatedAt: start - 2 * HOUR,
  ...over,
});

const desk: AgentDesk = {
  accounts: [{ accountId: 'fixture', email: 'alex@example.test' }],
  agents: [
    agent({
      _id: 'agent-rates',
      name: 'Rate questions',
      sender: 'studio-north.example',
      instruction: 'Answer rate questions with the current price list. Ask me before a discount.',
    }),
    agent({
      _id: 'agent-receipts',
      name: 'Receipts',
      subject: 'receipt',
      action: 'track',
      instruction: 'Note the vendor, the total, and the date.',
      fields: ['Vendor', 'Total', 'Date'],
    }),
  ],
  items: [
    {
      _id: 'desk-1',
      accountId: 'fixture',
      agentId: 'agent-rates',
      threadId: 'thread-6',
      messageId: 'message-1',
      sender: 'Studio North',
      subject: 'Rate for two studio days',
      receivedAt: start - 90 * MINUTE,
      updatedAt: start - 80 * MINUTE,
      status: 'ready',
      summary: 'They ask for the price of two days in January.',
      text: 'Hi,\n\nTwo studio days are $900 in January. Shall I hold January 14 and 15?\n\nAlex',
    },
    {
      _id: 'desk-2',
      accountId: 'fixture',
      agentId: 'agent-receipts',
      threadId: 'thread-8',
      messageId: 'message-1',
      sender: 'Bramble Press',
      subject: 'Your receipt',
      receivedAt: start - 20 * HOUR,
      updatedAt: start - 20 * HOUR,
      status: 'tracked',
      summary: 'Paper samples, paid by card.',
      values: ['Bramble Press', '$48.00', 'Dec 24'],
    },
  ],
  paused: false,
  more: false,
};

const card = (cardId: string, columnId: string, title: string, over: Record<string, unknown> = {}) => ({
  cardId,
  boardId: 'board-1',
  columnId,
  title,
  order: Number(cardId.slice(-1)) * 1024,
  ...over,
});
const board = {
  boardId: 'board-1',
  title: 'Studio',
  role: 'owner',
  publicToken: null,
  ownerEmail: 'alex@example.test',
  columns: ['To do', 'In progress', 'Done'].map((name, index) => ({
    columnId: `column-${index}`,
    name,
    order: (index + 1) * 1024,
  })),
  cards: [
    card('card-1', 'column-0', 'Collect three quotes for the printer', {
      dueAt: at(17, 3),
      priority: 'high',
    }),
    card('card-2', 'column-0', 'Send the shot list to Maya', { dueAt: at(12, 1) }),
    card('card-3', 'column-1', 'Write the North House proposal', { labels: ['North House'] }),
    card('card-4', 'column-2', 'Book the train tickets', { completedAt: start - DAY }),
  ],
  members: [],
};

const listeners = new Set<() => void>();
const published: Record<string, unknown> = {
  'obligations:needsYou': snapshot(),
  'calendarData:myDayEvents': previewDay,
  'mailAgents:attention': { ...desk, items: desk.items.filter((item) => needsReview(item.status)) },
  'mailAgents:desk': desk,
  'mailAgents:count': 1,
  'boards:listMyBoards': [
    {
      boardId: 'board-1',
      title: board.title,
      isDefault: true,
      owned: true,
      hasPublicLink: false,
      updatedAt: start,
    },
  ],
  'boards:getBoard': board,
  'albatrossWork:listProjectsWithProgress': [],
  'albatrossStepRuns:openHandoffs': [],
  'albatrossNotifications:liveCenter': { notifications: [] },
  'albatrossNotifications:currentCheckin': null,
  'albatrossWorkV2:livePendingQuestions': [],
  'albatrossWorkV2:railNeedsYouCount': { needsYou: 0 },
  'albatrossWorkV2:allWork': [],
  'albatrossWork:listApprovals': [],
  'albatrossThreads:activity': { runs: {}, threads: {} },
  'albatross:railAreas': [
    { _id: 'area-studio', name: 'North House', kind: 'work', priority: 1 },
    { _id: 'area-home', name: 'Home', kind: 'personal', priority: 2 },
  ],
  'operations:liveRecent': [
    {
      _id: 'op-1',
      agent: 'ai',
      tool: 'archive_threads',
      summary: 'Archived 6 receipts',
      inverse: { kind: 'unarchive' },
      status: 'applied',
      createdAt: start - 40 * MINUTE,
    },
    {
      _id: 'op-2',
      agent: 'user',
      tool: 'calendar_create_event',
      summary: 'Added “Studio design review” to the calendar',
      inverse: { kind: 'delete_event' },
      status: 'applied',
      createdAt: start - 26 * HOUR,
    },
  ],
};

/** What `useQuery` of the preview reads. A name without data stays undefined, as a slow read does. */
export const previewLive = {
  read: (name: string) => published[name],
  subscribe(listener: () => void) {
    listeners.add(listener);
    return () => void listeners.delete(listener);
  },
};

function change(id: string, update: (view: ObligationView) => ObligationView) {
  rows = rows.map((entry) => (entry.view.id === id ? { ...entry, view: update(entry.view) } : entry));
  published['obligations:needsYou'] = snapshot();
  for (const listener of listeners) listener();
}

/** `POST /api/obligations/[id]` of the preview. Undefined for an unknown item. */
export function actOnPreviewItem(id: string, action: ObligationAction): ObligationActionResponse | undefined {
  const now = Date.now();
  if (!rows.some(({ view }) => view.id === id)) return undefined;
  change(id, (view) => {
    const base = { ...view, updatedAt: now };
    switch (action.action) {
      case 'done':
        return { ...base, state: 'done', closedAt: now, closeReason: 'user_done' };
      case 'not_mine':
        return { ...base, state: 'dismissed', closedAt: now, closeReason: 'not_mine' };
      case 'later':
        return { ...base, state: 'snoozed', snoozedUntil: action.until };
      case 'rsvp':
        return { ...base, state: 'resolved', closedAt: now, closeReason: 'event_passed' };
      case 'undo':
        return {
          ...base,
          state: 'open',
          closedAt: undefined,
          closeReason: undefined,
          snoozedUntil: undefined,
        };
    }
  });
  const obligation = rows.find(({ view }) => view.id === id)?.view as ObligationView;
  return CLOSED_STATES.includes(obligation.state)
    ? { obligation, undoUntil: now + UNDO_WINDOW_MS }
    : { obligation };
}

export const previewDraft = {
  draft: {
    to: ['maya@example.test'],
    cc: [],
    subject: 'Re: Photography dates',
    body: 'Hi Maya,\n\nBoth dates work for us. Please hold them and I will send the shot list tomorrow.\n\nAlex',
  },
};
