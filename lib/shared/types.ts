import type { AlbatrossDailyReportContext } from '../albatross/daily-report';
import type { BriefEditionBudget } from '../brief/budget';
import type { EditorialPlan } from '../brief/editorial';
import type { WeeklyReviewSection } from '../brief/weekly-document';
import type { JevAssessment, JevBriefDigest } from '../jev/contract';
import type { BriefNeedsYouRegion } from '../obligations/contract';
import type { BriefComposition } from './brief-composition';
import type { BriefDocumentV2 } from './brief-document';
import type { TriageHandoffV1 } from './triage-handoff';

export type AccountEmail = string;
export type AccountProvider = 'google' | 'microsoft' | 'icloud' | 'imap';

export interface Account {
  accountId: string;
  email: AccountEmail;
  provider: AccountProvider;
  authed: boolean;
  primary?: boolean;
  displayName?: string;
  services?: string[];
}

export interface Thread {
  _id: string; // gmail thread id (same as latest message id in some APIs)
  account: AccountEmail;
  subject: string;
  fromAddress: string;
  lastDate: number;
  snippet: string;
  labels: string[];
  unread: boolean;
  starred?: boolean;
  summary?: string | null;
  summaryAt?: number | null;
  // The model that produced `summary` (e.g. 'claude-haiku-4-5-20251001'), so a
  // cached summary still shows what generated it rather than a generic label.
  summaryModel?: string | null;
  triage?: {
    priority: 1 | 2 | 3;
    action: string;
    reason: string;
    at: number;
  } | null;
  smartCategory?: SmartCategory | null;
  jev?: JevAssessment | null;
  jevStatus?: string;
  jevLastBriefRevision?: string;
  jevLastBriefChangeId?: string;
  searchRank?: number;
  searchRelevance?: number;
  searchOrder?: 'recent' | 'relevance';
  readState?: {
    openedAt?: number;
    lastMarkedReadAt?: number;
  } | null;
  gmailLabelSync?: {
    labelsApplied: string[];
    pendingLabels: string[];
    lastAppliedAt?: number;
  } | null;
  cachedAt: number;
}

export interface Attachment {
  filename: string;
  mimeType: string;
  size: number;
  attachmentId: string;
}

export interface Message {
  _id: string; // gmail message id
  threadId: string;
  account: AccountEmail;
  subject: string;
  from: string;
  to: string;
  cc: string;
  bcc: string;
  date: number;
  snippet: string;
  textBody: string;
  htmlBody: string;
  labels: string[];
  // Provider-agnostic read state from the API (labels like 'UNREAD' are a
  // Gmail-only signal and must not be the sole source).
  unread?: boolean;
  // Provider star/flag state. Carried so a refresh never clears a star.
  starred?: boolean;
  attachments: Attachment[];
  headers: Record<string, string>;
  cachedAt: number;
}

export interface ChatMessage {
  _id?: string;
  account: AccountEmail;
  threadId: string;
  role: 'user' | 'assistant' | 'system';
  content: string;
  ts: number;
}

export interface Memory {
  _id?: string;
  email: string;
  notes: string;
  updatedAt: number;
}

export interface AuditEntry {
  _id?: string;
  ts: number;
  tool: string;
  userId?: string | null;
  account: AccountEmail | null;
  args: Record<string, unknown>;
  // `rejected`: the handler returned `ok: false`, so the call did not do the work.
  result: 'ok' | 'rejected' | 'error';
  detail?: string;
  agent: 'user' | 'ai' | 'codex';
}

export interface Pref {
  _id: string;
  value: string;
}

export interface Snooze {
  _id?: string;
  account: AccountEmail;
  messageId: string;
  threadId: string;
  untilTs: number;
  createdAt: number;
}

export interface Draft {
  _id?: string;
  account: AccountEmail;
  threadId?: string;
  inReplyToMessageId?: string;
  to: string;
  cc?: string;
  bcc?: string;
  subject: string;
  body: string;
  html?: string;
  scheduledFor?: number;
  /** Files that go with the draft (docs/albatross-goal-runs.md G3). */
  attachments?: DraftAttachment[];
  updatedAt: number;
}

/**
 * A saved file that goes with a draft. The server reads the bytes from storage
 * at send time; it never fetches a URL for a draft attachment.
 */
export interface DraftAttachment {
  source: 'file';
  fileId: string;
  /** office: a Word, Excel, or PowerPoint file. upload: a saved file (a PDF). albatross: an Albatross document. */
  provider: 'office' | 'upload' | 'albatross';
  /** pdf converts through the document server at send time. */
  format: 'pdf' | 'native';
  name: string;
  size?: number;
  contentType?: string;
  /**
   * True when saved details from Passwords and IDs fill into this file at send
   * time (a filled PDF with sealed fields). The stored file holds no value.
   */
  sealed?: boolean;
  /** Plain words about what the recipient will not get: empty blanks, or a workbook's charts. */
  warning?: string;
}

export interface LabelRecord {
  id: string;
  name: string;
  type?: 'system' | 'user';
  messagesTotal?: number;
  threadsTotal?: number;
}

export type Priority = 1 | 2 | 3;
export type TriageAction = 'reply' | 'read' | 'archive' | 'delegate' | 'wait';

// The Albatross surfaces. `tasks` stays routable so a saved board link still
// opens, but it left the rail — the board is an optional lens, not a peer of
// the surfaces above it.
export const PRIMARY_VIEWS = [
  'today',
  'agents',
  'albatrosses',
  'mail',
  'calendar',
  'files',
  'areas',
  'activity',
  'notifications',
  'chat',
  'tasks',
] as const;

export type PrimaryView = (typeof PRIMARY_VIEWS)[number];

// Views from earlier shapes of the product. Every one maps forward so a saved
// URL or a persisted store value never renders a blank pane, and never silently
// lands the user on a different surface than the one they asked for.
export const LEGACY_PRIMARY_VIEWS: Record<string, PrimaryView> = {
  daily_report: 'today',
  intents: 'albatrosses',
  unassigned: 'albatrosses',
  plans: 'albatrosses',
  work: 'albatrosses',
  inbox: 'mail',
};

export function isPrimaryView(view: unknown): view is PrimaryView {
  return typeof view === 'string' && (PRIMARY_VIEWS as readonly string[]).includes(view);
}

export function migratePrimaryView(view: unknown): PrimaryView | null {
  if (isPrimaryView(view)) return view;
  // `in` walks the prototype chain, so `?view=constructor` would resolve to a
  // function and `?view=__proto__` to an object. The value comes from the query
  // string, so only the table's own keys count.
  if (typeof view === 'string' && Object.hasOwn(LEGACY_PRIMARY_VIEWS, view)) {
    return LEGACY_PRIMARY_VIEWS[view];
  }
  return null;
}

export function primaryViewFromSearch(search: string): PrimaryView | null {
  return migratePrimaryView(new URLSearchParams(search).get('view'));
}

/** `?work=<id>` opens one Albatross directly. */
export function workIdFromSearch(search: string): string | null {
  return new URLSearchParams(search).get('work') || null;
}

/** `?area=<id>` opens one Area directly. */
export function areaIdFromSearch(search: string): string | null {
  return new URLSearchParams(search).get('area') || null;
}

/** The service worker sends this to an open tab when the user clicks a Needs you notification. */
export const NEEDS_YOU_PUSH_MESSAGE = 'albatross:open-link';

/** `?obligation=<id>` opens one item on the Needs you page. */
export function obligationIdFromSearch(search: string): string | null {
  return new URLSearchParams(search).get('obligation') || null;
}

export function persistedPrimaryViewFromStorage(raw: string | null): PrimaryView | null {
  if (!raw) return null;
  try {
    const parsed = JSON.parse(raw);
    return migratePrimaryView(parsed?.state?.primaryView);
  } catch {
    return null;
  }
}

export function hasPersistedPrimaryViewValue(raw: string | null): boolean {
  return persistedPrimaryViewFromStorage(raw) !== null;
}

export function normalizePrimaryView(view: unknown): PrimaryView {
  return migratePrimaryView(view) ?? 'today';
}

export function resolveInitialPrimaryView(
  currentView: unknown,
  initialView?: PrimaryView,
  hasSavedPrimaryView = true,
): PrimaryView {
  const normalizedCurrent = normalizePrimaryView(currentView);
  if (!initialView || hasSavedPrimaryView) return normalizedCurrent;
  return normalizePrimaryView(initialView);
}

export type SmartCategoryId =
  | 'main'
  | 'needs_reply'
  | 'codes'
  | 'orders'
  | 'finance_admin'
  | 'noise'
  | 'review';

// Daily-report lanes, ordered by descending priority for the lane clamp:
// reply_owed > follow_up_owed > new_people > time_sensitive > tracked > fyi > bulk.
export type ReportLane =
  | 'reply_owed'
  | 'follow_up_owed'
  | 'new_people'
  | 'time_sensitive'
  | 'tracked'
  | 'fyi'
  | 'bulk';

export interface SmartCategory {
  primary: SmartCategoryId;
  secondary: SmartCategoryId[];
  customLabels?: string[];
  confidence: number;
  reason: string;
  needsAttention: boolean;
  suggestedAction: 'reply' | 'read' | 'archive' | 'label' | 'snooze' | 'wait' | 'none';
  isHumanLike: boolean;
  isAutomated: boolean;
  allowNoReplyInMain: boolean;
  bulkSignals?: string[];
  ruleHits?: string[];
  signals: string[];
  classifiedAt: number;
  model?: string;
  // Set when the user's newest matching rule moved this mail into a custom
  // label. Filed mail lives only in that label's view: `primary` keeps the
  // classifier's judgment, but no built-in category lists the thread.
  filedUnder?: string;
}

export interface SmartLabelDefinition {
  _id: string;
  name: string;
  slug: string;
  description: string;
  enabled: boolean;
  sidebarVisible: boolean;
  icon?: string;
  color?: string;
  gmailLabelName: string;
  aiMode: 'metadata_snippet';
  positiveExamples: string[];
  negativeExamples: string[];
  candidateQuery?: string;
  createdBy: 'user' | 'agent' | 'system';
  createdAt: number;
  updatedAt: number;
}

export interface SmartRule {
  _id: string;
  name: string;
  enabled: boolean;
  scope: 'thread' | 'sender' | 'domain' | 'subject_pattern' | 'header';
  match: string;
  effect: 'never_main' | 'always_noise' | 'always_category' | 'always_custom_label' | 'never_custom_label';
  category?: SmartCategoryId;
  customLabelId?: string;
  reason?: string;
  source: 'quick_fix' | 'agent' | 'settings';
  createdAt: number;
  updatedAt: number;
}

export interface SmartCorrection {
  _id: string;
  account: string;
  threadId: string;
  fromEmail?: string;
  fromDomain?: string;
  subject?: string;
  previousCategory?: SmartCategoryId;
  newCategory?: SmartCategoryId;
  customLabelId?: string;
  ruleId?: string;
  action: 'never_main' | 'always_noise' | 'move_to' | 'create_label_from_this' | 'undo';
  createdAt: number;
}

export type TrackedThreadStatus = 'open' | 'waiting' | 'due_soon' | 'resolved' | 'snoozed' | 'dismissed';

export interface TrackedThread {
  _id: string;
  account: AccountEmail;
  threadId: string;
  subject: string;
  participants: string[];
  status: TrackedThreadStatus;
  reason: string;
  openLoops: string[];
  nextAction?: string;
  dueAt?: number | null;
  snoozedUntil?: number | null;
  importance: 1 | 2 | 3;
  source: 'manual' | 'ai' | 'report' | 'correction';
  aiSuggestedResolved?: boolean;
  createdAt: number;
  updatedAt: number;
  resolvedAt?: number | null;
}

export interface ThreadInsight {
  briefEligible?: boolean;
  needsAction?: boolean;
  meaningfulChange?: boolean;
  jev?: JevAssessment;
  _id: string;
  account: AccountEmail;
  threadId: string;
  subject: string;
  summary: string;
  people: string[];
  commitments: Array<{
    text: string;
    dueAt?: number | null;
    confidence: number;
  }>;
  openLoops: string[];
  needsReply: boolean;
  waitingOnSomeone: boolean;
  suggestedTrack: boolean;
  suggestedCategory: SmartCategoryId;
  reason: string;
  // A specific recommended move. Generic lane labels such as "Reply" are
  // repaired deterministically before the insight reaches a brief.
  nextAction?: string;
  // Deterministic safety-floor signals (Stage 1 of the report pipeline).
  replyOwed: boolean;
  followUpOwed: boolean;
  isNewSender: boolean;
  isPersonal: boolean;
  isImportant: boolean;
  isPriorCorrespondent: boolean;
  // True when the floor guarantees this thread is never hidden in the bulk tail.
  floorProtected: boolean;
  // Final lane after the floor + (promote-only) LLM clamp.
  lane: ReportLane;
  // Human-readable provenance pills, e.g. ['reply_owed', 'category_personal'].
  surfacedBecause: string[];
  // Why a non-protected thread was demoted into the bulk tail (null when shown).
  demotionReason?: string | null;
  generatedAt: number;
  model?: string;
}

export interface DailyReportItem {
  // Overflow items in a stored edition keep only the digest (see dailyReportForStorage).
  jev?: JevAssessment | JevBriefDigest;
  account: AccountEmail;
  threadId: string;
  subject: string;
  people: string[];
  whyItMatters: string;
  nextAction?: string;
  openLoops?: string[];
  dueAt?: number | null;
  unread: boolean;
  trackedThreadId?: string;
  surfacedBecause?: string[];
  demotionReason?: string | null;
  isNewSender?: boolean;
  lane?: ReportLane;
  // Timestamp of the newest message — drives the "received N days ago" framing.
  receivedAt?: number | null;
  // Budget brief fields (2026-09-03). The score is deterministic and computed
  // before any model call. `budgetLane` is the lane the item was selected into.
  // `line` is the model's one line for the item (max 20 words); it may be empty.
  score?: number;
  budgetLane?: BriefBudgetLane;
  line?: string;
  // The display name of the newest sender, for renderers that show the item
  // before hydration completes.
  sender?: string;
  // When this thread first entered a brief edition (brief round 2026-09-22).
  // Carried from the previous edition so the letter can say "Day 3".
  firstSurfacedAt?: number | null;
  // The counterparty's address, for "Less from this sender" (FEATURES item 8).
  senderEmail?: string;
  // The thread was in the inbox when the edition was written. The live
  // edition drops it once it leaves the inbox (archived, moved, or trashed).
  inInbox?: boolean;
}

export type BriefBudgetLane = 'answer' | 'today' | 'know';

// What moved since the previous edition (brief round 2026-09-22): completed
// work and the operations the agent applied while no surface was open.
export interface DailyReportSinceLastEdition {
  previousGeneratedAt: number | null;
  completions: Array<{
    artifactKind: string;
    artifactId: string;
    title: string;
    areaId?: string;
    completedAt: number;
  }>;
  agentActions: Array<{
    tool: string;
    surface: string;
    summary: string;
    createdAt: number;
    // The operations log row, for Undo (FEATURES item 7). Absent on editions
    // written before 2026-09-26.
    operationId?: string;
    undoable?: boolean;
    reason?: string;
    status?: string;
  }>;
}

// The model-written prose of a budget brief. Everything else in the edition is
// deterministic.
export interface DailyReportProse {
  // The opening paragraph, at most four sentences.
  lede: string;
  // The forward look, at most four sentences, with concrete weekday names.
  weekAhead: string;
  // The look back, at most three sentences: the check-in, what completed, and
  // what the agent did since the previous edition (brief round 2026-09-22).
  yesterday?: string;
  // Which model wrote the prose, or 'local' for the deterministic fallback.
  model: string;
}

export interface DailyReportTaskItem {
  cardId: string;
  boardId: string;
  columnId: string;
  boardTitle?: string;
  columnName?: string;
  title: string;
  description?: string;
  dueAt?: number | null;
  completedAt?: number | null;
  priority?: 'low' | 'medium' | 'high';
  labels?: string[];
  assignees?: string[];
  sourceTitle?: string;
  sourceUrl?: string;
  source?: {
    kind?: string;
    accountId?: string;
    threadId?: string;
    messageId?: string;
    calendarId?: string;
    eventId?: string;
    providerEventId?: string;
    url?: string;
    htmlLink?: string;
    title?: string;
  };
  sourceThreadId?: string;
  sourceCalendarEventId?: string;
  sourceAccountId?: string;
  scope: 'week' | 'month';
}

export interface DailyReportCalendarItem {
  account: AccountEmail;
  eventId: string;
  calendarId?: string;
  calendarName?: string;
  title: string;
  startAt: number;
  endAt: number;
  allDay?: boolean;
  location?: string;
  htmlLink?: string;
  description?: string;
  scope: 'week' | 'month';
}

export interface DailyReportMcpItem {
  server: 'github' | 'bitbucket' | 'jira' | 'slack' | 'granola';
  externalId?: string;
  kind: string;
  title: string;
  state?: string | null;
  author?: string | null;
  url?: string | null;
  updatedAt?: number | null;
  // Relevance inputs (brief round 2026-09-22).
  assignedToUser?: boolean;
  /**
   * Open or done, when the source says so apart from the state name. A Jira
   * workflow can name its states freely ("Approved", "Released").
   */
  stateCategory?: 'open' | 'done';
  repository?: string | null;
  summary?: string | null;
}

export const DAILY_REPORT_ARTIFACT_ERROR_STAGES = [
  'ai_availability',
  'document_v2',
  'week_artifact',
  'month_artifact',
  'month_enrichment',
] as const;

export const MAX_ARTIFACT_ERRORS = 8;
export const MAX_ARTIFACT_ERROR_MESSAGE_CHARS = 1200;

export type DailyReportArtifactErrorStage = (typeof DAILY_REPORT_ARTIFACT_ERROR_STAGES)[number];

export interface DailyReportArtifactError {
  stage: DailyReportArtifactErrorStage;
  message: string;
  at: number;
}

/** The edition kinds the brief writes. The scheduler sends morning and, on
 * Sunday, the weekly review (FEATURES item 9). */
export type BriefEditionKind = 'morning' | 'manual' | 'weekly';

export interface DailyReportWorthKnowing {
  title: string;
  line: string;
}

export interface DailyReport {
  _id: string;
  // 'evening' appears only on editions stored in June 2026. Nothing writes it
  // now, but history still renders those editions.
  kind: BriefEditionKind | 'evening';
  generatedAt: number;
  // A weekend edition: lede, answer, today with the calendar, and the week
  // ahead only (lib/brief/schedule.ts).
  light?: boolean;
  // The first edition after the first mailbox connected (FEATURES item 4).
  first?: boolean;
  // Progressive generation: 'partial' editions stream lanes in as threads are
  // analyzed; 'ready' is the finished edition. Absent on pre-existing docs.
  status?: 'partial' | 'ready';
  progress?: { stage: string; done: number; total: number };
  // A readable edition that waits for another writer attempt (brief jobs).
  retrying?: boolean;
  accounts: AccountEmail[];
  title: string;
  narrative: string;
  // Canonical, source-grounded SBAR index for this edition. Brief documents
  // rank and render these records; source systems still own mutable state.
  handoffs?: TriageHandoffV1[];
  // The self-contained HTML artifact for this edition. AI artifacts may be
  // model-authored full HTML; deterministic artifacts are rendered from
  // `composition`. The app owns sandboxing and the action bridge.
  html?: string;
  // Validated editorial plan used by deterministic brief renderers. The model
  // may author this JSON, but the app owns the rendering.
  composition?: BriefComposition;
  // Native cross-platform composition document. Stored beside legacy HTML
  // during rollout so older web/iOS clients retain a deterministic fallback.
  document?: BriefDocumentV2;
  // The live Today page: at most two short facts that the list and the calendar
  // do not say. Absent on older editions and for users outside the live page.
  worthKnowing?: DailyReportWorthKnowing[];
  // One authored arrangement, replayed against refreshed content on live reads.
  editorial?: { plan: EditorialPlan; mode: 'generated' | 'fallback' };
  // Generation phase for the artifact: 'composing' while the agent writes the
  // first (week) HTML, 'enriching' while the broader month pass runs in the
  // background over an already-rendered edition, 'rendered' once final.
  artifactStatus?: 'composing' | 'enriching' | 'rendered' | 'ready';
  // Whether the artifact came from the model or the deterministic structured
  // fallback.
  artifactSource?: 'ai' | 'deterministic' | 'document-v2';
  // Failures from the artifact generation pipeline. These are intentionally
  // separate from source-gathering `errors` so the UI can explain exactly why
  // the full AI artifact is unavailable.
  artifactErrors?: DailyReportArtifactError[];
  // Source services used to compose this brief, normalized to ids such as
  // gmail, outlook, github, slack. Used for the branded footer.
  services?: string[];
  // The source feeds checked before this edition (`mail:<accountId>`,
  // `calendar:<accountId>`, `mcp:<connectionId>`). The masthead source line
  // marks which sources the edition read (FEATURES item 18).
  sourceChecks?: Array<{ source: string; status: 'checked' | 'unavailable' }>;
  // The plan tier that sized this edition's item budget.
  tier?: 'free' | 'pro' | 'team';
  // Writer time, model cost, tokens, and fallback of this edition, summed over
  // its attempts (FEATURES item 5; lib/brief/budget.ts).
  budget?: BriefEditionBudget;
  // When the edition went out by email (FEATURES item 6). Set once.
  emailedAt?: number;
  // Model-written prose for the budget brief (2026-09-03).
  prose?: DailyReportProse;
  sections: {
    // Legacy lanes. Editions written from 2026-09-03 keep replyOwed,
    // followUpOwed, timeSensitive, and tracked for old readers and the handoff
    // index. newPeople, fyi, and bulkTail are written empty; their count lives
    // in stats.noise.
    replyOwed: DailyReportItem[];
    followUpOwed: DailyReportItem[];
    newPeople: DailyReportItem[];
    timeSensitive: DailyReportItem[];
    tracked: DailyReportItem[];
    fyi: DailyReportItem[];
    bulkTail: DailyReportItem[];
    // Budget lanes. `know` holds at most 3, and the three lanes
    // together hold at most the tier budget. Absent on editions older than
    // 2026-09-03.
    answer?: DailyReportItem[];
    today?: DailyReportItem[];
    know?: DailyReportItem[];
    overflow?: DailyReportItem[];
    // Threads the user waits on that earned no lane (brief round 2026-09-22).
    waiting?: DailyReportItem[];
    tasks?: DailyReportTaskItem[];
    calendar?: DailyReportCalendarItem[];
    mcp?: DailyReportMcpItem[];
    albatross?: AlbatrossDailyReportContext;
    since?: DailyReportSinceLastEdition;
    // The weekly review edition (FEATURES item 9; lib/brief/weekly.ts).
    weekly?: WeeklyReviewSection;
    // Needs you (phase 3): the ledger lane of a flag user's edition. It takes
    // the place of `answer` in the document (lib/obligations/brief-region.ts).
    needsYou?: BriefNeedsYouRegion;
    noiseSummary?: string;
  };
  stats: {
    scannedThreads: number;
    trackedThreads: number;
    needsReply: number;
    replyOwed: number;
    dueSoon: number;
    bulkTailCount: number;
    unread: number;
    // Scanned threads that did not earn a place in the brief.
    noise?: number;
    // Mail items the edition selected across the three budget lanes.
    selected?: number;
    overflow?: number;
    openTasks?: number;
    completedTasks?: number;
    calendarEvents?: number;
    albatrossActiveIntents?: number;
    albatrossActiveProjects?: number;
    albatrossQuestions?: number;
  };
  model?: string;
  errors?: string[];
}

export interface SmartCategoryStat {
  _id: string;
  account: AccountEmail | '__all__';
  category: string;
  total: number;
  unread: number;
  needsAttention: number;
  tracked: number;
  computedAt: number;
  approximate: boolean;
}
