import { z } from 'zod';
import {
  OBLIGATION_CLOSE_REASONS,
  OBLIGATION_DUES,
  OBLIGATION_KINDS,
  OBLIGATION_SOURCES,
  OBLIGATION_STATES,
  PUSH_LEVELS,
} from '../../obligations/contract';

const identifier = z.string().trim().min(1).max(240);
const optionalIdentifier = identifier.optional();
const isoTimestamp = z.iso.datetime({ offset: true });

export const MobileDomainSchema = z.enum([
  'accounts',
  'mail',
  'calendar',
  'tasks',
  'today',
  'work',
  'assistant',
  'activity',
]);

export type MobileDomain = z.infer<typeof MobileDomainSchema>;

// The Daily Brief edition kinds a client must decode (FEATURES item 9). The
// scheduler writes `morning` and, on Sunday, `weekly`; the user writes
// `manual`; `evening` exists only on editions stored in June 2026.
export const BriefEditionKindSchema = z.enum(['morning', 'manual', 'weekly', 'evening']);
export type BriefEditionKindV1 = z.infer<typeof BriefEditionKindSchema>;

// A small Today summary for widgets (FEATURES item 19):
// GET /api/mobile/v1/today/summary. Every field reads the latest edition after
// the live read drops handled items, except `nextMeeting`, which reads the
// calendar now. `leadLine` is never empty: without an edition it says so.
export const TodaySummarySchema = z
  .object({
    version: z.literal(1),
    reportID: optionalIdentifier,
    kind: BriefEditionKindSchema.optional(),
    generatedAt: isoTimestamp.optional(),
    leadLine: z.string().min(1).max(500),
    nextMove: z
      .object({
        title: z.string().min(1).max(500),
        detail: z.string().max(500).optional(),
        refKind: z.enum(['thread', 'task']),
        refID: identifier,
        accountID: optionalIdentifier,
      })
      .strict()
      .optional(),
    nextMeeting: z
      .object({
        eventID: identifier,
        accountID: optionalIdentifier,
        title: z.string().min(1).max(500),
        startAt: isoTimestamp,
        endAt: isoTimestamp,
        location: z.string().max(500).optional(),
      })
      .strict()
      .optional(),
    // Sources that need a reconnect or failed to sync (see get_brief_sources).
    sourcesNeedingAttention: z.number().int().nonnegative(),
    serverTime: isoTimestamp,
  })
  .strict();
export type TodaySummary = z.infer<typeof TodaySummarySchema>;

// What Albatross can do for this user now, the most useful first
// (lib/capabilities): GET /api/mobile/v1/capabilities. `group` and `missing`
// are open strings, so a new kind never breaks an installed app. A row has a
// `prompt` for Ask or an `href` for a place in the app. Not `ready` means
// that the user must connect `missing` first; `href` opens that place.
export const CapabilityListItemSchema = z
  .object({
    id: identifier,
    group: z.string().min(1).max(40),
    title: z.string().min(1).max(80),
    detail: z.string().min(1).max(200),
    button: z.string().min(1).max(40),
    ready: z.boolean(),
    missing: z.array(z.string().max(40)).max(10),
    // The words for a suggestion row. `personal`: about one of the user's items.
    label: z.string().min(1).max(200),
    personal: z.boolean(),
    prompt: z.string().min(1).max(500).optional(),
    href: z.string().min(1).max(500).optional(),
  })
  .strict();
export const CapabilityListSchema = z
  .object({
    version: z.literal(1),
    items: z.array(CapabilityListItemSchema).max(60),
    serverTime: isoTimestamp,
  })
  .strict();
export type CapabilityList = z.infer<typeof CapabilityListSchema>;

export const ProviderSchema = z.enum(['google', 'microsoft', 'icloud', 'imap']);

export const ProviderCapabilitySetSchema = z
  .object({
    mail: z.boolean(),
    calendar: z.boolean(),
    contacts: z.boolean(),
    folders: z.boolean(),
    labels: z.boolean(),
    drafts: z.boolean(),
    scheduledSend: z.boolean(),
    push: z.boolean(),
    search: z.boolean(),
    unsupportedReason: z.string().max(500).optional(),
  })
  .strict();

export type ProviderCapabilitySet = z.infer<typeof ProviderCapabilitySetSchema>;

export const MobileAccountSchema = z
  .object({
    id: identifier,
    email: z.email(),
    provider: ProviderSchema,
    status: z.enum(['connected', 'disconnected', 'error']),
    displayName: z.string().max(120).optional(),
    scopes: z.array(z.string().max(240)).max(100),
    capabilities: ProviderCapabilitySetSchema,
    sync: z
      .object({
        status: z.enum(['idle', 'backfilling', 'syncing', 'ready', 'error']),
        corpusReady: z.boolean(),
        itemsSynced: z.number().int().nonnegative().optional(),
        lastSyncedAt: z.number().int().nonnegative().optional(),
        error: z.string().max(500).optional(),
      })
      .strict(),
  })
  .strict();

export const MobileNotificationSettingsSchema = z
  .object({
    nativePushEnabled: z.boolean(),
    newMailPushEnabled: z.boolean(),
    eventSuggestionPushEnabled: z.boolean(),
    eveningCheckinEnabled: z.boolean(),
  })
  .strict();

export const MobileCursorsSchema = z
  .object({
    accounts: z.string(),
    mail: z.string(),
    calendar: z.string(),
    tasks: z.string(),
    today: z.string(),
    work: z.string(),
    assistant: z.string(),
    activity: z.string(),
  })
  .strict();

export const MobileBootstrapSchema = z
  .object({
    version: z.literal(1),
    user: z
      .object({
        id: identifier,
        email: z.string().max(320),
        name: z.string().max(240),
        imageURL: z.url().optional(),
      })
      .strict(),
    accounts: z.array(MobileAccountSchema),
    featureFlags: z.record(z.string(), z.boolean()),
    notificationSettings: MobileNotificationSettingsSchema,
    cursors: MobileCursorsSchema,
    serverTime: isoTimestamp,
  })
  .strict();

// The change a command records with its receipt. The server keeps it with a
// domain revision (mobileSyncChanges); no client reads it back, so it is not
// part of the published contract.
const syncChangeBase = {
  entityID: identifier,
  revision: z.number().int().nonnegative(),
  operation: z.literal('upsert'),
};

export const MailThreadSyncChangeSchema = z
  .object({
    ...syncChangeBase,
    domain: z.literal('mail'),
    entityKind: z.literal('thread'),
    payload: z
      .object({
        accountID: identifier,
        archived: z.boolean().optional(),
        trashed: z.boolean().optional(),
        unread: z.boolean().optional(),
        // Epoch ms when a snoozed thread resurfaces. Clearing is a separate
        // literal flag (not null) so generated clients that fold JSON null
        // into absence keep the tri-state.
        snoozedUntil: z.number().int().nonnegative().optional(),
        snoozeCleared: z.literal(true).optional(),
      })
      .strict(),
  })
  .strict();

export const MailMessageSyncChangeSchema = z
  .object({
    ...syncChangeBase,
    domain: z.literal('mail'),
    entityKind: z.literal('message'),
    payload: z
      .object({
        accountID: identifier,
        unread: z.boolean().optional(),
        starred: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();

export const CalendarEventSyncChangeSchema = z
  .object({
    ...syncChangeBase,
    domain: z.literal('calendar'),
    entityKind: z.literal('event'),
    payload: z.object({ accountID: identifier, eventID: identifier }).strict(),
  })
  .strict();

export const TaskSyncChangeSchema = z
  .object({
    ...syncChangeBase,
    domain: z.literal('tasks'),
    entityKind: z.literal('task'),
    payload: z
      .object({
        cardID: identifier,
        completed: z.boolean().optional(),
      })
      .strict(),
  })
  .strict();

// The horizon of one Work: now, later, or someday. Epoch ms, like every
// other server-owned timestamp in a sync payload.
export const WorkHorizonSchema = z
  .object({
    kind: z.enum(['now', 'later', 'someday']),
    notBefore: z.number().int().nonnegative().optional(),
    by: z.number().int().nonnegative().optional(),
    label: z.string().trim().min(1).max(120).optional(),
    wokeAt: z.number().int().nonnegative().optional(),
  })
  .strict();

export type WorkHorizon = z.infer<typeof WorkHorizonSchema>;

export const WorkHorizonSyncChangeSchema = z
  .object({
    ...syncChangeBase,
    domain: z.literal('work'),
    entityKind: z.literal('workHorizon'),
    payload: z
      .object({
        workID: identifier,
        horizon: WorkHorizonSchema.optional(),
        // Explicit clear (mirrors `snoozeCleared`): the Work is back on "now".
        horizonCleared: z.literal(true).optional(),
      })
      .strict(),
  })
  .strict();

// Shape-owned data on one Work. Mirrors the validators in `convex/schema.ts`.
// Epoch ms, like every other server-owned timestamp in a sync payload.
export const WorkShapeSchema = z.enum([
  'quick',
  'list',
  'project',
  'practice',
  'decision',
  'monitor',
  'recurring',
]);
export type WorkShape = z.infer<typeof WorkShapeSchema>;

export const WorkListItemSchema = z
  .object({
    id: identifier,
    text: z.string().min(1).max(500),
    done: z.boolean(),
    addedAt: z.number().int().nonnegative(),
    doneAt: z.number().int().nonnegative().optional(),
  })
  .strict();

export const WorkMetricSchema = z
  .object({
    name: z.string().min(1).max(80),
    unit: z.string().max(24),
    target: z.number().optional(),
    direction: z.enum(['down', 'up']).optional(),
  })
  .strict();

export const WorkMetricEntrySchema = z
  .object({
    id: identifier,
    at: z.number().int().nonnegative(),
    value: z.number(),
    // Optional, not nullable: the Swift generator drops anyOf[x, null] fields.
    note: z.string().max(500).optional(),
  })
  .strict();

export const WorkMetricSummarySchema = z
  .object({
    // Optional, not nullable: the Swift generator drops anyOf[x, null] fields.
    latest: z.number().optional(),
    latestAt: z.number().int().nonnegative().optional(),
    count: z.number().int().nonnegative(),
    weeksWithEntry: z.number().int().nonnegative(),
  })
  .strict();

export const WorkMilestoneSchema = z
  .object({
    id: identifier,
    title: z.string().min(1).max(200),
    done: z.boolean(),
    doneAt: z.number().int().nonnegative().optional(),
    order: z.number().int().nonnegative(),
  })
  .strict();

// A shape-owned field of one Work changed. The payload carries only the
// fields the command touched: the shape word, the whole item list, the
// whole milestone rail, or the metric with its newest entry and summary.
export const WorkShapeSyncChangeSchema = z
  .object({
    ...syncChangeBase,
    domain: z.literal('work'),
    entityKind: z.literal('workShape'),
    payload: z
      .object({
        workID: identifier,
        shape: WorkShapeSchema.optional(),
        listItems: z.array(WorkListItemSchema).max(500).optional(),
        milestones: z.array(WorkMilestoneSchema).max(60).optional(),
        metric: WorkMetricSchema.optional(),
        metricEntry: WorkMetricEntrySchema.optional(),
        metricSummary: WorkMetricSummarySchema.optional(),
      })
      .strict(),
  })
  .strict();

export const ApprovalSyncChangeSchema = z
  .object({
    ...syncChangeBase,
    domain: z.literal('activity'),
    entityKind: z.literal('approval'),
    payload: z.object({ approvalID: identifier, commandKind: identifier }).strict(),
  })
  .strict();

export const MobileSyncChangeVariantSchemas = {
  MailThreadSyncChange: MailThreadSyncChangeSchema,
  MailMessageSyncChange: MailMessageSyncChangeSchema,
  CalendarEventSyncChange: CalendarEventSyncChangeSchema,
  TaskSyncChange: TaskSyncChangeSchema,
  WorkHorizonSyncChange: WorkHorizonSyncChangeSchema,
  WorkShapeSyncChange: WorkShapeSyncChangeSchema,
  ApprovalSyncChange: ApprovalSyncChangeSchema,
} as const;

export const SyncChangeSchema = z.discriminatedUnion('entityKind', [
  MobileSyncChangeVariantSchemas.MailThreadSyncChange,
  MobileSyncChangeVariantSchemas.MailMessageSyncChange,
  MobileSyncChangeVariantSchemas.CalendarEventSyncChange,
  MobileSyncChangeVariantSchemas.TaskSyncChange,
  MobileSyncChangeVariantSchemas.WorkHorizonSyncChange,
  MobileSyncChangeVariantSchemas.WorkShapeSyncChange,
  MobileSyncChangeVariantSchemas.ApprovalSyncChange,
]);

export type MobileSyncChange = z.infer<typeof SyncChangeSchema>;

type MobileSyncExecutionFor<Change> = Change extends {
  domain: infer Domain;
  entityKind: infer EntityKind;
  entityID: string;
  payload: infer Payload;
}
  ? {
      syncDomain: Domain;
      entityKind: EntityKind;
      entityID: string;
      syncPayload: Payload;
    }
  : never;

export type MobileSyncExecution = MobileSyncExecutionFor<MobileSyncChange>;

// Typed paged mail reads. Summaries come from the synced Convex corpus
// (lastDate-cursor pages); detail reads reuse the corpus-first get_thread
// path, so a fully-hydrated thread is a pure local read server-side.
export const MailThreadSummarySchema = z
  .object({
    id: identifier,
    accountID: identifier,
    subject: z.string().max(2_000),
    fromHeader: z.string().max(1_000),
    senderEmail: z.string().max(320).optional(),
    snippet: z.string().max(500),
    lastMessageAt: z.number().int().nonnegative(),
    unread: z.boolean(),
    starred: z.boolean(),
    labels: z.array(z.string().max(240)).max(200),
    messageCount: z.number().int().nonnegative(),
    smartCategory: z.string().max(240).optional(),
    // Secondary built-in categories (for example `orders` on a Main thread)
    // and the custom label ids the thread carries. Clients use them to show
    // a thread in the same category views as the web.
    smartSecondary: z.array(z.string().max(80)).max(16).optional(),
    smartLabels: z.array(z.string().max(240)).max(50).optional(),
  })
  .strict();

export const MailThreadPageSchema = z
  .object({
    items: z.array(MailThreadSummarySchema),
    nextCursor: z.string().optional(),
    hasMore: z.boolean(),
    serverTime: isoTimestamp,
  })
  .strict();

const mobileCommandBase = {
  idempotencyKey: identifier,
  baseRevision: z.number().int().nonnegative().optional(),
  clientCreatedAt: isoTimestamp,
};

const mailThreadPayload = z
  .object({
    accountID: identifier,
    threadID: identifier,
  })
  .strict();

// Mark unread, star, and unstar change one message. A list row knows only
// its thread, so `messageID` is optional: without it the server changes the
// newest message of the thread.
const mailThreadMessagePayload = z
  .object({
    accountID: identifier,
    threadID: identifier,
    messageID: optionalIdentifier,
  })
  .strict();

const attendeeSchema = z
  .object({
    email: z.email(),
    name: z.string().max(160).optional(),
  })
  .strict();

const calendarCreatePayload = z
  .object({
    accountID: identifier,
    calendarID: optionalIdentifier,
    title: z.string().trim().min(1).max(500),
    startAt: isoTimestamp,
    endAt: isoTimestamp,
    allDay: z.boolean(),
    description: z.string().max(20_000).optional(),
    location: z.string().max(1_000).optional(),
    attendees: z.array(attendeeSchema).max(200),
    recurrence: z.array(z.string().max(1_000)).max(50).optional(),
    busy: z.boolean(),
  })
  .strict();

// Snooze acts on the whole thread. `messageID` is optional: the Snoozed list
// does not always know the message a snooze started from.
const mailSnoozePayload = z
  .object({
    accountID: identifier,
    threadID: identifier,
    messageID: optionalIdentifier,
    untilAt: isoTimestamp,
  })
  .strict();

const mailUnsnoozePayload = z
  .object({
    accountID: identifier,
    threadID: identifier,
    messageID: optionalIdentifier,
  })
  .strict();

export const MailArchiveCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('mail.archive'), payload: mailThreadPayload })
  .strict();
export const MailTrashCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('mail.trash'), payload: mailThreadPayload })
  .strict();
export const MailMarkReadCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('mail.markRead'), payload: mailThreadPayload })
  .strict();
export const MailMarkUnreadCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('mail.markUnread'), payload: mailThreadMessagePayload })
  .strict();
export const MailStarCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('mail.star'), payload: mailThreadMessagePayload })
  .strict();
export const MailUnstarCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('mail.unstar'), payload: mailThreadMessagePayload })
  .strict();
export const MailSnoozeCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('mail.snooze'), payload: mailSnoozePayload })
  .strict();
export const MailUnsnoozeCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('mail.unsnooze'), payload: mailUnsnoozePayload })
  .strict();
export const MailRestoreCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('mail.restore'), payload: mailThreadPayload })
  .strict();
export const CalendarCreateCommandSchema = z
  .object({ ...mobileCommandBase, kind: z.literal('calendar.create'), payload: calendarCreatePayload })
  .strict();
export const TaskSetCompletedCommandSchema = z
  .object({
    ...mobileCommandBase,
    kind: z.literal('task.setCompleted'),
    payload: z.object({ cardID: identifier, completed: z.boolean() }).strict(),
  })
  .strict();
// Set or clear the horizon of one Work. Dates are ISO timestamps, like every
// other client-written time in a command. Exactly one of `horizon` and
// `horizonCleared` is present.
export const WorkSetHorizonCommandSchema = z
  .object({
    ...mobileCommandBase,
    kind: z.literal('work.setHorizon'),
    payload: z
      .object({
        workID: identifier,
        horizon: z
          .object({
            kind: z.enum(['now', 'later', 'someday']),
            notBeforeAt: isoTimestamp.optional(),
            byAt: isoTimestamp.optional(),
            label: z.string().trim().min(1).max(120).optional(),
          })
          .strict()
          .optional(),
        horizonCleared: z.literal(true).optional(),
      })
      .strict()
      .superRefine((value, ctx) => {
        if (Boolean(value.horizon) === Boolean(value.horizonCleared)) {
          ctx.addIssue({ code: 'custom', message: 'Provide horizon or horizonCleared, not both.' });
        }
      }),
  })
  .strict();
// Shape commands. Each one is a user touch on the Work. The receipt carries a
// `workShape` sync change with the fields the command changed.
export const WorkListAddCommandSchema = z
  .object({
    ...mobileCommandBase,
    kind: z.literal('work.listAdd'),
    payload: z.object({ workID: identifier, text: z.string().trim().min(1).max(500) }).strict(),
  })
  .strict();
export const WorkListToggleCommandSchema = z
  .object({
    ...mobileCommandBase,
    kind: z.literal('work.listToggle'),
    payload: z.object({ workID: identifier, itemID: identifier }).strict(),
  })
  .strict();
export const WorkListRemoveCommandSchema = z
  .object({
    ...mobileCommandBase,
    kind: z.literal('work.listRemove'),
    payload: z.object({ workID: identifier, itemID: identifier }).strict(),
  })
  .strict();
// `at` is an ISO timestamp, like every other client-written time in a
// command. Absent means now.
export const WorkMetricLogCommandSchema = z
  .object({
    ...mobileCommandBase,
    kind: z.literal('work.metricLog'),
    payload: z
      .object({
        workID: identifier,
        value: z.number().finite(),
        at: isoTimestamp.optional(),
        note: z.string().trim().min(1).max(500).optional(),
      })
      .strict(),
  })
  .strict();
export const WorkMilestoneToggleCommandSchema = z
  .object({
    ...mobileCommandBase,
    kind: z.literal('work.milestoneToggle'),
    payload: z.object({ workID: identifier, milestoneID: identifier }).strict(),
  })
  .strict();
export const WorkSetShapeCommandSchema = z
  .object({
    ...mobileCommandBase,
    kind: z.literal('work.setShape'),
    payload: z.object({ workID: identifier, shape: WorkShapeSchema }).strict(),
  })
  .strict();
export const MobileCommandVariantSchemas = {
  MailArchiveCommand: MailArchiveCommandSchema,
  MailTrashCommand: MailTrashCommandSchema,
  MailMarkReadCommand: MailMarkReadCommandSchema,
  MailMarkUnreadCommand: MailMarkUnreadCommandSchema,
  MailStarCommand: MailStarCommandSchema,
  MailUnstarCommand: MailUnstarCommandSchema,
  MailSnoozeCommand: MailSnoozeCommandSchema,
  MailUnsnoozeCommand: MailUnsnoozeCommandSchema,
  MailRestoreCommand: MailRestoreCommandSchema,
  CalendarCreateCommand: CalendarCreateCommandSchema,
  TaskSetCompletedCommand: TaskSetCompletedCommandSchema,
  WorkSetHorizonCommand: WorkSetHorizonCommandSchema,
  WorkListAddCommand: WorkListAddCommandSchema,
  WorkListToggleCommand: WorkListToggleCommandSchema,
  WorkListRemoveCommand: WorkListRemoveCommandSchema,
  WorkMetricLogCommand: WorkMetricLogCommandSchema,
  WorkMilestoneToggleCommand: WorkMilestoneToggleCommandSchema,
  WorkSetShapeCommand: WorkSetShapeCommandSchema,
} as const;

const commandSchemas = Object.values(MobileCommandVariantSchemas) as [
  typeof MailArchiveCommandSchema,
  typeof MailTrashCommandSchema,
  typeof MailMarkReadCommandSchema,
  typeof MailMarkUnreadCommandSchema,
  typeof MailStarCommandSchema,
  typeof MailUnstarCommandSchema,
  typeof MailSnoozeCommandSchema,
  typeof MailUnsnoozeCommandSchema,
  typeof MailRestoreCommandSchema,
  typeof CalendarCreateCommandSchema,
  typeof TaskSetCompletedCommandSchema,
  typeof WorkSetHorizonCommandSchema,
  typeof WorkListAddCommandSchema,
  typeof WorkListToggleCommandSchema,
  typeof WorkListRemoveCommandSchema,
  typeof WorkMetricLogCommandSchema,
  typeof WorkMilestoneToggleCommandSchema,
  typeof WorkSetShapeCommandSchema,
];

export const MobileCommandSchema = z.discriminatedUnion('kind', commandSchemas);
export type MobileCommand = z.infer<typeof MobileCommandSchema>;
export type MobileCommandKind = MobileCommand['kind'];

export const RecoverableMobileErrorSchema = z
  .object({
    code: z.string().min(1).max(100),
    message: z.string().min(1).max(1_000),
    retryable: z.boolean(),
  })
  .strict();

export const CommandReceiptSchema = z
  .object({
    commandID: identifier,
    status: z.enum(['queued', 'applied', 'needsApproval', 'conflicted', 'failed']),
    entityRevision: z.number().int().nonnegative().optional(),
    operationID: optionalIdentifier,
    approvalID: optionalIdentifier,
    undoExpiresAt: isoTimestamp.optional(),
    recoverableError: RecoverableMobileErrorSchema.optional(),
  })
  .strict();

export type CommandReceipt = z.infer<typeof CommandReceiptSchema>;

export const MobileErrorEnvelopeSchema = z
  .object({
    ok: z.literal(false),
    requestID: identifier,
    error: RecoverableMobileErrorSchema,
  })
  .strict();

// The Ask / Hold bar. A receipt carries no data, so the route is a query:
// `POST /api/mobile/v1/assistant/route` with `{ text }`. A model failure or
// timeout returns `ask` with confidence 0.
export const AssistantRouteRequestSchema = z.object({ text: z.string().trim().min(1).max(2_000) }).strict();

export const AssistantRouteVerdictSchema = z
  .object({
    route: z.enum(['ask', 'hold']),
    confidence: z.number().min(0).max(1),
  })
  .strict();

export type AssistantRouteVerdict = z.infer<typeof AssistantRouteVerdictSchema>;

// Recipient search for the To, Cc, and Bcc fields:
// GET /api/mobile/v1/contacts/recipients?q=&fromAccountID=&limit=&exclude=.
// One item for each person; the first item is a complete typed address when
// `q` is one. `highlights` are UTF-16 offsets into `name` or `email`.
export const RecipientHighlightSchema = z
  .object({
    field: z.enum(['name', 'email']),
    start: z.number().int().nonnegative(),
    length: z.number().int().positive(),
  })
  .strict();

export const RecipientSuggestionSchema = z
  .object({
    id: z.string().min(3).max(320),
    email: z.string().min(3).max(320),
    name: z.string().max(200).optional(),
    alternateEmails: z.array(z.string().max(320)).max(5).optional(),
    savedContact: z.boolean(),
    directory: z.boolean(),
    sources: z.array(z.enum(['addressBook', 'inbox', 'domain', 'mail', 'typed'])).max(5),
    company: z.string().max(200).optional(),
    jobTitle: z.string().max(200).optional(),
    photoURL: z.url().max(2_048).optional(),
    lastContactedAt: z.number().int().nonnegative().optional(),
    sentCount: z.number().int().nonnegative(),
    receivedCount: z.number().int().nonnegative(),
    highlights: z.array(RecipientHighlightSchema).max(4),
    score: z.number(),
  })
  .strict();
export type RecipientSuggestionV1 = z.infer<typeof RecipientSuggestionSchema>;

export const RecipientSuggestionPageSchema = z
  .object({
    version: z.literal(1),
    query: z.string().max(200),
    items: z.array(RecipientSuggestionSchema).max(10),
    serverTime: isoTimestamp,
  })
  .strict();

// Contact sync state for each mailbox: GET /api/mobile/v1/contacts/status.
// `needsReconnect` means the grant lacks a contact scope; the fix is the
// usual mailbox connect flow for the same provider.
export const ContactSourceStatusSchema = z
  .object({
    source: z.enum(['addressBook', 'inbox', 'domain']),
    state: z.enum(['ok', 'missingScope', 'unsupported', 'capped', 'error']),
    count: z.number().int().nonnegative().optional(),
  })
  .strict();

export const ContactAccountStatusSchema = z
  .object({
    accountID: identifier,
    email: z.string().max(320),
    provider: ProviderSchema,
    state: z.enum(['ready', 'syncing', 'pending', 'needsReconnect', 'unsupported', 'error', 'paused']),
    needsReconnect: z.boolean(),
    contactCount: z.number().int().nonnegative(),
    lastSyncedAt: z.number().int().nonnegative().optional(),
    sources: z.array(ContactSourceStatusSchema).max(3),
    message: z.string().max(300).optional(),
  })
  .strict();
export type ContactAccountStatusV1 = z.infer<typeof ContactAccountStatusSchema>;

export const ContactStatusPageSchema = z
  .object({
    version: z.literal(1),
    accounts: z.array(ContactAccountStatusSchema).max(100),
    serverTime: isoTimestamp,
  })
  .strict();

// POST /api/mobile/v1/contacts/resync: one contact pass for one mailbox now.
export const ContactResyncRequestSchema = z.object({ accountID: identifier }).strict();
export const ContactResyncReceiptSchema = z.object({ accountID: identifier, started: z.boolean() }).strict();

// The addresses one mailbox can send from:
// GET /api/mobile/v1/accounts/{accountID}/send-as?messageID=&threadID=.
// A direct Google mailbox lists its Gmail "Send mail as" addresses; another
// mailbox lists only its own address (`aliasesSupported` false). Only a
// `usable` address can go in the `fromAddress` field of POST /api/compose.
// `defaultAddress` is the address to select first: with `messageID` or
// `threadID` (a reply or a forward), the user's address that the original
// was sent to; else Gmail's default send-as address. `partial` is true when
// the Gmail list did not load: `identities` then holds only the mailbox
// address. Signatures stay Albatross signatures; `hasProviderSignature`
// only tells that Gmail has one.
export const MobileSendAsIdentitySchema = z
  .object({
    email: z.string().min(3).max(320),
    displayName: z.string().max(240).optional(),
    isPrimary: z.boolean(),
    isDefault: z.boolean(),
    verificationStatus: z.enum(['accepted', 'pending', 'unknown']),
    replyTo: z.string().max(320).optional(),
    hasProviderSignature: z.boolean(),
    usable: z.boolean(),
  })
  .strict();
export type MobileSendAsIdentityV1 = z.infer<typeof MobileSendAsIdentitySchema>;

export const MobileSendAsPageSchema = z
  .object({
    version: z.literal(1),
    accountID: identifier,
    aliasesSupported: z.boolean(),
    partial: z.boolean(),
    identities: z.array(MobileSendAsIdentitySchema).min(1).max(100),
    defaultAddress: z.string().min(3).max(320),
    serverTime: isoTimestamp,
  })
  .strict();
export type MobileSendAsPageV1 = z.infer<typeof MobileSendAsPageSchema>;

// POST /api/compose is the multipart send form that web and native share
// (it is not a v1 path). `fromAddress` is an optional text field of that
// form: a usable address from MobileSendAsPage. Without it the server uses
// the same default as `defaultAddress`. A refused address gets HTTP 400
// with `{ ok: false, error, code }`, where `code` is a ComposeFromErrorCode.
// Scheduled and held (undo) sends keep the address.
export const ComposeFromFieldsSchema = z
  .object({
    account: identifier,
    fromAddress: z
      .string()
      .trim()
      .min(3)
      .max(320)
      .regex(/^[^\s@<>,;"]+@[^\s@<>,;"]+$/)
      .optional(),
  })
  .strict();

export const ComposeFromErrorCodeSchema = z.enum(['from_unknown', 'from_unverified', 'from_unsupported']);

// Needs you (docs/needs-you-phases-2-5.md, phase 5). The JSON is the shape of
// lib/obligations/contract.ts, field for field; the routes are
// app/api/mobile/v1/needs-you/**. Times are epoch milliseconds. Response
// objects drop keys that are not in the schema, so a strict decoder stays
// safe when the server adds a field.
const epochMs = z.number().int().nonnegative();
export const ObligationKindSchema = z.enum(OBLIGATION_KINDS);
export const ObligationStateSchema = z.enum(OBLIGATION_STATES);
export const ObligationSourceSchema = z.enum(OBLIGATION_SOURCES);
export const ObligationDueSchema = z.enum(OBLIGATION_DUES);
export const ObligationPushLevelSchema = z.enum(PUSH_LEVELS);
export const ObligationCloseReasonSchema = z.enum(OBLIGATION_CLOSE_REASONS);

// The recommendation of an open item (docs/recommendations.md). The kinds and
// the place are plain strings: a build that does not know a new value reads it
// and falls back to the item itself.
export const RecommendationFactSchema = z.object({
  kind: z.string().min(1),
  text: z.string(),
  source: z.string().min(1),
  sourceKey: z.string().min(1),
  messageId: z.string().min(1).optional(),
  eventId: z.string().min(1).optional(),
  at: epochMs.optional(),
});

export const RecommendedStepSchema = z.object({
  kind: z.string().min(1),
  label: z.string().min(1),
  prepared: z.boolean(),
  accountId: optionalIdentifier,
  threadId: z.string().min(1).optional(),
  messageId: z.string().min(1).optional(),
  eventId: z.string().min(1).optional(),
  workId: optionalIdentifier,
  url: z.string().optional(),
});

export const RecommendationSchema = z.object({
  what: z.string(),
  why: z.string().optional(),
  fact: RecommendationFactSchema.optional(),
  due: z.object({ at: epochMs, wholeDay: z.boolean(), fact: RecommendationFactSchema }).optional(),
  confidence: z.number(),
  place: z.string().min(1),
  rank: z.number().int(),
  step: RecommendedStepSchema,
  related: z.array(identifier),
});

export const ObligationViewSchema = z.object({
  id: identifier,
  kind: ObligationKindSchema,
  state: ObligationStateSchema,
  source: ObligationSourceSchema,
  sourceKey: z.string().min(1),
  sourceLabel: z.string().optional(),
  url: z.string().optional(),
  accountId: optionalIdentifier,
  threadId: z.string().min(1).optional(),
  messageId: z.string().min(1).optional(),
  title: z.string(),
  asker: z.string(),
  askerAddress: z.string().optional(),
  why: z.string().optional(),
  excerpt: z.string().optional(),
  due: ObligationDueSchema,
  dueAt: epochMs.optional(),
  workId: optionalIdentifier,
  workTitle: z.string().optional(),
  eventId: z.string().min(1).optional(),
  eventStart: epochMs.optional(),
  pushLevel: ObligationPushLevelSchema,
  probability: z.number(),
  code: z
    .object({
      value: z.string().min(1),
      issuer: z.string().optional(),
      expiresAt: epochMs.optional(),
    })
    .optional(),
  snoozedUntil: epochMs.optional(),
  draftReady: z.boolean().optional(),
  recommendation: RecommendationSchema.optional(),
  createdAt: epochMs,
  updatedAt: epochMs,
  closedAt: epochMs.optional(),
  closeReason: ObligationCloseReasonSchema.optional(),
});

export const NeedsYouSnapshotSchema = z.object({
  enabled: z.boolean(),
  timezone: z.string().min(1),
  items: z.array(ObligationViewSchema),
});

// The body of POST /api/mobile/v1/needs-you/{id}. `later` needs `until`;
// `rsvp` (calendar invitations) needs `response`. Its `version` is the
// `updatedAt` that the user saw: a changed event answers 409. `messageId` is
// the mail that the user saw, for `done`, `later`, and `not_mine`: when a newer
// one came, the server answers 409 and closes nothing.
export const ObligationActionRequestSchema = z
  .object({
    action: z.enum(['done', 'later', 'not_mine', 'undo', 'rsvp']),
    until: epochMs.optional(),
    response: z.enum(['yes', 'no', 'maybe']).optional(),
    version: epochMs.optional(),
    messageId: z.string().min(1).max(512).optional(),
  })
  .strict();

export const ObligationActionResponseSchema = z.object({
  obligation: ObligationViewSchema,
  undoUntil: epochMs.optional(),
});

export const ObligationDraftResponseSchema = z.object({
  draft: z.object({
    to: z.array(z.string()),
    cc: z.array(z.string()),
    subject: z.string(),
    body: z.string(),
  }),
});

export const ObligationReplyRequestSchema = z
  .object({
    body: z.string().trim().min(1).max(20_000),
    /** The mail that the user read. When a newer one came, the server answers 409 and sends nothing. */
    messageId: z.string().min(1).max(512).optional(),
  })
  .strict();

export const ObligationReplyResponseSchema = z.object({
  obligation: ObligationViewSchema,
  undoUntil: epochMs.optional(),
});

export const ObligationAlbatrossResponseSchema = z.object({
  workId: identifier,
  created: z.boolean(),
  obligation: ObligationViewSchema,
  runId: optionalIdentifier,
});

export const MobileContractV1 = {
  version: 1 as const,
  schemas: {
    ComposeFromErrorCode: ComposeFromErrorCodeSchema,
    ComposeFromFields: ComposeFromFieldsSchema,
    MobileSendAsIdentity: MobileSendAsIdentitySchema,
    MobileSendAsPage: MobileSendAsPageSchema,
    AssistantRouteRequest: AssistantRouteRequestSchema,
    AssistantRouteVerdict: AssistantRouteVerdictSchema,
    BriefEditionKind: BriefEditionKindSchema,
    CapabilityList: CapabilityListSchema,
    CapabilityListItem: CapabilityListItemSchema,
    TodaySummary: TodaySummarySchema,
    CommandReceipt: CommandReceiptSchema,
    ContactAccountStatus: ContactAccountStatusSchema,
    ContactResyncReceipt: ContactResyncReceiptSchema,
    ContactResyncRequest: ContactResyncRequestSchema,
    ContactSourceStatus: ContactSourceStatusSchema,
    ContactStatusPage: ContactStatusPageSchema,
    MailThreadPage: MailThreadPageSchema,
    MailThreadSummary: MailThreadSummarySchema,
    MobileBootstrap: MobileBootstrapSchema,
    MobileCommand: MobileCommandSchema,
    MobileErrorEnvelope: MobileErrorEnvelopeSchema,
    ProviderCapabilitySet: ProviderCapabilitySetSchema,
    RecipientHighlight: RecipientHighlightSchema,
    RecipientSuggestion: RecipientSuggestionSchema,
    RecipientSuggestionPage: RecipientSuggestionPageSchema,
    WorkShape: WorkShapeSchema,
    NeedsYouSnapshot: NeedsYouSnapshotSchema,
    ObligationView: ObligationViewSchema,
    ObligationActionRequest: ObligationActionRequestSchema,
    ObligationActionResponse: ObligationActionResponseSchema,
    ObligationDraftResponse: ObligationDraftResponseSchema,
    ObligationReplyRequest: ObligationReplyRequestSchema,
    ObligationReplyResponse: ObligationReplyResponseSchema,
    ObligationAlbatrossResponse: ObligationAlbatrossResponseSchema,
    ...MobileCommandVariantSchemas,
  },
};
