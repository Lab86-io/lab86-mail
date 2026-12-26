import { APPROVAL_COPY } from '@/lib/albatross/approval-decision';
import { isClosed } from '@/lib/albatross/work-state';
import { migratePrimaryView, type PrimaryView } from '@/lib/shared/types';

export interface NotificationRow {
  _id: string;
  type: string;
  title: string;
  body: string;
  status: string;
  entityKind?: string;
  entityId?: string;
  deepLink: string;
  dedupeKey?: string;
  createdAt: number;
}

export interface PendingQuestion {
  question: { _id: string; prompt: string; reason?: string; createdAt?: number; dedupeKey?: string };
  work: null | { _id: string; title?: string; rawText: string; workState?: string; status?: string };
  project: null | { _id: string; title: string; areaId?: string };
  routine: null | { _id: string; title: string; areaId?: string };
}

export interface PendingApproval {
  _id: string;
  title: string;
  detail?: string;
  intentId?: string;
  status: string;
  kind?: string;
  createdAt?: number;
  staleClaimAt?: number;
}

export type NotificationAction =
  | { kind: 'work'; workId: string; areaId?: string }
  | { kind: 'area'; areaId: string }
  | { kind: 'checkin'; checkinId: string }
  | { kind: 'url'; url: string }
  | { kind: 'view'; view: PrimaryView }
  | { kind: 'today'; reportId?: string }
  | { kind: 'albatrosses' };

export interface NotificationItem {
  id: string;
  kind: 'question' | 'approval' | 'checkin' | 'update';
  title: string;
  body: string;
  /** What the item belongs to. Empty when the title says it. */
  context: string;
  /** The kind in one word, for the Needs you page. */
  source: string;
  createdAt?: number;
  attention: boolean;
  unread: boolean;
  notificationIds: string[];
  unreadNotificationIds: string[];
  action: NotificationAction | null;
  actionLabel: string;
  /** Set on an approval item: what the Approve and Decline control acts on. */
  approval?: { id: string; status: string; kind?: string; staleClaim?: boolean };
}

export interface NotificationProjection {
  attention: NotificationItem[];
  updates: NotificationItem[];
  count: number;
  unreadUpdates: number;
}

/**
 * The row types the notification center shows. Mail rows exist for push
 * delivery, and wake rows become shell nudges. The server reads only these
 * types, so mail cannot push real items out of the bell (WRK-3).
 */
export const CENTER_NOTIFICATION_TYPES = [
  'daily_checkin',
  'work_question',
  'approval',
  'completion_suggestion',
  'event_suggestion',
  'brief_ready',
  'agent_error',
] as const;

export function visibleExecutionNotifications<T extends Pick<NotificationRow, 'type'>>(rows: T[]): T[] {
  // `obligation` rows only carry a Needs you push; the page reads the obligations themselves.
  return rows.filter(
    (row) =>
      row.type !== 'mail_message' &&
      row.type !== 'urgent_mail' &&
      row.type !== 'work_wake' &&
      row.type !== 'obligation',
  );
}

export function notificationAction(row: NotificationRow): NotificationAction | null {
  if (row.entityKind === 'work' && row.entityId) return { kind: 'work', workId: row.entityId };
  if (row.entityKind === 'area' && row.entityId) return { kind: 'area', areaId: row.entityId };
  // Notifications are durable, potentially old data. Never follow arbitrary
  // external URLs or protocols from a notification payload.
  if (
    /^\/(?!\/)/.test(row.deepLink) &&
    ![...row.deepLink].some((character) => character === '\\' || character.charCodeAt(0) < 32)
  ) {
    const link = new URL(row.deepLink, 'https://albatross.invalid');
    // `/brief?id=<reportId>` names one edition of the Daily Brief. The
    // client opens that edition, not the latest one.
    if (link.pathname === '/brief') {
      const reportId = link.searchParams.get('id')?.trim();
      return reportId ? { kind: 'today', reportId } : { kind: 'today' };
    }
    if (link.pathname === '/') {
      const workId = link.searchParams.get('work');
      if (workId) return { kind: 'work', workId };
      const areaId = link.searchParams.get('area');
      if (areaId) return { kind: 'area', areaId };
      const view = migratePrimaryView(link.searchParams.get('view'));
      if (view === 'today' || view === 'albatrosses') return { kind: view };
      if (view) return { kind: 'view', view };
    }
    return { kind: 'url', url: row.deepLink };
  }
  if (row.type === 'brief_ready' && !row.entityKind) return { kind: 'today' };
  return null;
}

const unreadStatus = (status: string) => status === 'queued' || status === 'delivered';

/** One deterministic projection powers both the footer badge and destination. */
export function projectNotifications(input: {
  notifications: NotificationRow[];
  questions: PendingQuestion[];
  approvals: PendingApproval[];
  checkin: null | { _id: string; status: string; localDate: string; createdAt?: number };
}): NotificationProjection {
  const items = new Map<string, NotificationItem>();
  const questionDeliveryIds = new Map<string, string>();
  for (const row of input.questions) {
    const id = `question:${row.question._id}`;
    questionDeliveryIds.set(id, id);
    // Routine scheduling stores the same durable run identity under two
    // prefixes. Match that exact run, never every question in its project.
    if (row.routine && row.question.dedupeKey?.startsWith(`routine-question:${row.routine._id}:`)) {
      questionDeliveryIds.set(
        row.question.dedupeKey.replace(/^routine-question:/, 'routine-notification:'),
        id,
      );
    }
    const closed = !!row.work && isClosed(row.work);
    items.set(id, {
      id,
      kind: 'question',
      title: row.question.prompt,
      body: row.question.reason || '',
      context: `${row.work?.title || row.work?.rawText || row.project?.title || row.routine?.title || 'Albatross'}${closed ? ' · you put this down' : ''}`,
      source: 'Question',
      createdAt: row.question.createdAt,
      attention: !closed,
      unread: false,
      notificationIds: [],
      unreadNotificationIds: [],
      action: row.work
        ? { kind: 'work', workId: row.work._id, areaId: row.routine?.areaId || row.project?.areaId }
        : row.routine?.areaId || row.project?.areaId
          ? { kind: 'area', areaId: (row.routine?.areaId || row.project?.areaId)! }
          : { kind: 'albatrosses' },
      actionLabel: 'Answer',
    });
  }
  for (const row of input.approvals) {
    if (row.status !== 'pending' && row.status !== 'claiming') continue;
    const id = `approval:${row._id}`;
    items.set(id, {
      id,
      kind: 'approval',
      title: row.title,
      // Older rows name no recipient. New rows say what goes out and to whom.
      body: row.detail || APPROVAL_COPY.fallback,
      context: row.status === 'claiming' ? APPROVAL_COPY.approving : 'Waiting for your decision',
      source: 'Approval',
      createdAt: row.createdAt,
      attention: true,
      unread: false,
      notificationIds: [],
      unreadNotificationIds: [],
      action: row.intentId ? { kind: 'work', workId: row.intentId } : { kind: 'albatrosses' },
      actionLabel: 'Open the Albatross',
      approval: {
        id: row._id,
        status: row.status,
        kind: row.kind,
        ...(row.staleClaimAt ? { staleClaim: true } : {}),
      },
    });
  }
  if (input.checkin && ['scheduled', 'open'].includes(input.checkin.status)) {
    const row = input.checkin;
    const day = new Date(`${row.localDate}T12:00:00`);
    const today = day.toDateString() === new Date().toDateString();
    const id = `checkin:${row._id}`;
    items.set(id, {
      id,
      kind: 'checkin',
      title: 'Close the loop on your day',
      body: 'What moved today? What would you like to do tomorrow?',
      // An older check-in says which day the answer is about.
      context: today
        ? ''
        : `For ${day.toLocaleDateString(undefined, { weekday: 'long', month: 'short', day: 'numeric' })}`,
      source: 'Daily check-in',
      createdAt: row.createdAt,
      attention: true,
      unread: false,
      notificationIds: [],
      unreadNotificationIds: [],
      action: { kind: 'checkin', checkinId: row._id },
      actionLabel: 'Check in',
    });
  }
  for (const row of [...visibleExecutionNotifications(input.notifications)].sort(
    (a, b) => b.createdAt - a.createdAt,
  )) {
    if (['dismissed', 'expired', 'acted'].includes(row.status)) continue;
    // Work-level conductor notices can describe independent missed moves or
    // staleness decisions. Only explicit question identity proves a duplicate.
    const relatedId =
      row.type === 'work_question' && row.dedupeKey
        ? questionDeliveryIds.get(row.dedupeKey)
        : row.entityId && row.entityKind === 'checkin'
          ? `checkin:${row.entityId}`
          : row.entityId && row.entityKind === 'approval'
            ? `approval:${row.entityId}`
            : undefined;
    const existing =
      (relatedId && items.get(relatedId)) || items.get(`notification:${row.dedupeKey || row._id}`);
    if (existing) {
      if (!existing.notificationIds.includes(row._id)) existing.notificationIds.push(row._id);
      if (unreadStatus(row.status) && !existing.unreadNotificationIds.includes(row._id)) {
        existing.unreadNotificationIds.push(row._id);
      }
      // Put-down work remains reachable but never demands attention.
      existing.unread =
        existing.unreadNotificationIds.length > 0 && !(existing.kind === 'question' && !existing.attention);
      continue;
    }
    const id = `notification:${row.dedupeKey || row._id}`;
    const action = notificationAction(row);
    items.set(id, {
      id,
      kind: 'update',
      title: row.title,
      body: row.body,
      context: '',
      source: row.type === 'brief_ready' ? 'Brief' : row.type === 'agent_error' ? 'Agent' : 'Update',
      createdAt: row.createdAt,
      attention: false,
      unread: unreadStatus(row.status),
      notificationIds: [row._id],
      unreadNotificationIds: unreadStatus(row.status) ? [row._id] : [],
      action,
      actionLabel: action?.kind === 'today' ? 'Open Today' : 'Open',
    });
  }
  const attention = [...items.values()].filter((row) => row.attention);
  const updates = [...items.values()]
    .filter((row) => !row.attention)
    .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  const unreadUpdates = updates.filter((row) => row.unread).length;
  return { attention, updates, unreadUpdates, count: attention.length + unreadUpdates };
}

export type NotificationFilter = 'all' | 'question' | 'approval' | 'checkin' | 'update';
export interface NotificationViewState {
  filter: NotificationFilter;
  selectedId: string | null;
  scrollTop: number;
}
export const INITIAL_NOTIFICATION_VIEW: NotificationViewState = {
  filter: 'all',
  selectedId: null,
  scrollTop: 0,
};

export function parseNotificationViewState(raw: string | null): NotificationViewState {
  try {
    const value = JSON.parse(raw || 'null');
    if (!value || typeof value !== 'object') return INITIAL_NOTIFICATION_VIEW;
    return {
      filter: ['all', 'question', 'approval', 'checkin', 'update'].includes(value.filter)
        ? value.filter
        : 'all',
      selectedId:
        typeof value.selectedId === 'string' && value.selectedId.length < 600 ? value.selectedId : null,
      scrollTop: Number.isFinite(value.scrollTop) && value.scrollTop >= 0 ? value.scrollTop : 0,
    };
  } catch {
    return INITIAL_NOTIFICATION_VIEW;
  }
}

export function filterNotificationItems(items: NotificationItem[], filter: NotificationFilter) {
  return items.filter((item) => filter === 'all' || item.kind === filter);
}

const NOTIFICATION_FILTERS: ReadonlyArray<{ value: NotificationFilter; label: string }> = [
  { value: 'question', label: 'Questions' },
  { value: 'approval', label: 'Approvals' },
  { value: 'checkin', label: 'Check-ins' },
  { value: 'update', label: 'Updates' },
];

/** The filters that change the list. One kind of item needs no filter. */
export function notificationFilters(
  projection: Pick<NotificationProjection, 'attention' | 'updates'>,
): ReadonlyArray<{ value: NotificationFilter; label: string }> {
  const items = [...projection.attention, ...projection.updates];
  const present = NOTIFICATION_FILTERS.filter((filter) => items.some((item) => item.kind === filter.value));
  return present.length > 1 ? [{ value: 'all', label: 'All' }, ...present] : [];
}
