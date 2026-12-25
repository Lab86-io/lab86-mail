'use client';

// The Area inbox loads independently. Opening the brief mounts its existing
// document, artifact or structured renderer on demand.
// Research references for the Area Brief:
// - Mobbin/Asana project overview (0f8c5ba7, 140afee3, 91b6ac7f): a generated
//   AI summary is the page thesis and coexists with a live state pill + a
//   freshness signal; the absent state offers "Generate summary", never faked.
// - Mobbin/Linear project Updates (ed6163fd): latest update + progress lead the
//   main column; properties/milestones sit in a compact rail. Density from type.
// - Mobbin/Contra project (1968548c, 4785e339): one "Next step" callout with a
//   single action leads; the activity timeline is a quieter supporting band.
// - Mobbin/ClickUp+Asana grouped lists (8b2419a3, 8935ad31): work grouped by
//   momentum with per-group counts.
// - Mobbin/Obvious+Linear (0ff79563, 37054da5): one calm capture line, not a
//   heavy form. Browser: Linear project-overview + agent-updates docs, Notion
//   projects guide (summary-coexists-with-live-work, progressive disclosure).
// Plans have no standalone destination; projects/places are area components.

import {
  useConvexAuth,
  useQuery_experimental as useConvexQuery,
  useMutation,
  usePaginatedQuery,
  useQuery,
} from 'convex/react';
import { ConvexError } from 'convex/values';
import { ArrowRight, ChevronDown, Inbox, MoreHorizontal, RefreshCw, Search, X } from 'lucide-react';
import { Fragment, type ReactNode, useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { toast } from 'sonner';
import { SelectionAssignment } from '@/components/agents/SelectionAssignment';
import { groupWork, type WorkListItem } from '@/components/albatross/AlbatrossesSurface';
import { AlbatrossList, AlbatrossRow } from '@/components/albatross/primitives';
import { InboxThreadRow, type ThreadRow } from '@/components/inbox/Inbox';
import { ItemMenu, mailRowButtons } from '@/components/item-actions/ItemMenu';
import { useNeedsYouSnapshot } from '@/components/needs-you/data';
import { BriefCanvas } from '@/components/report/brief-canvas/BriefCanvas';
import { OptionList } from '@/components/tool-ui/option-list';
import { ProgressTracker } from '@/components/tool-ui/progress-tracker';
import { Avatar } from '@/components/ui/avatar';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuLabel,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu';
import { InputGroup, InputGroupAddon, InputGroupInput } from '@/components/ui/input-group';
import { api } from '@/convex/_generated/api';
import type { Id } from '@/convex/_generated/dataModel';
import { useFrameNonce } from '@/hooks/use-frame-nonce';
import { injectAreaArtifactRuntime, parseAreaArtifactMessage } from '@/lib/albatross/area-artifact-runtime';
import {
  type AreaBriefState,
  type AreaOverviewCountsLike,
  type AreaPlaceRow,
  type AreaPlanRow,
  type AreaProjectRow,
  areaBriefHeadline,
  areaBriefState,
  areaFreshness,
  areaHasNoLinks,
  areaHomeSections,
  areaIndexStatusSummary,
  areaIndexStatusTitle,
  areaInitials,
  areaNeedsYouRows,
  areaOverviewBadges,
  areaOverviewPriority,
  areaOverviewStatus,
  evidenceRollup,
  formatEventTime,
  mergeNeedsYouRows,
  type NeedsYouRow,
  projectProgress,
  projectStateMeta,
  resolveAreaSelection,
  shouldShowEvidenceBand,
  splitBriefRows,
  taskRowMeta,
  workNeedsYouRows,
} from '@/lib/albatross/area-home';
import {
  AREA_MAIL_SELECTION_LIMIT,
  type AreaMailFilter,
  areaMailRowKey,
  areaMailRowVersion,
  filterAreaMailRows,
  selectedVisibleAreaMailRows,
  uniqueAreaMailRows,
} from '@/lib/albatross/area-mail';
import { isBriefArtifactReadyMessage } from '@/lib/albatross/artifact-ready';
import { WORK_STATE_HINT, WORK_STATE_LABEL } from '@/lib/albatross/work-state';
import { callTool } from '@/lib/api-client';
import { useClientStore } from '@/lib/client-state';
import { mailSubject } from '@/lib/item-actions/subjects';
import { createSelectionStarter } from '@/lib/mail/agent-client';
import { areaChooserSentence, obligationNeedsYouRows, owedByWork } from '@/lib/obligations/surfaces';
import { withFrameNonce } from '@/lib/security/frame-nonce';
import type { BriefDocumentV2 } from '@/lib/shared/brief-document';
import {
  categoricalColor,
  emailFromHeader,
  formatDate,
  inboxDateGroupLabel,
  shortFrom,
} from '@/lib/shared/format';
import { postBriefTheme } from '@/lib/theme/brief-theme';
import { cn } from '@/lib/utils';

interface AreaMailRow {
  linkId: string;
  needsReply: boolean;
  providerThreadId: string;
  latestMessageId?: string | null;
  accountId: string;
  subject: string;
  fromAddress: string;
  lastDate: number;
  snippet: string;
  unread: boolean;
  labels: string[];
  starred: boolean;
  messageCount: number;
  smartCategory: unknown | null;
  linkStatus: string;
  confidence: number | null;
  reason: string | null;
}

interface AreaEventRow {
  providerEventId: string;
  accountId: string;
  title: string;
  startAt: number;
  endAt: number;
  allDay: boolean;
  location: string | null;
  linkStatus: string;
  reason: string | null;
}

interface AreaTaskRow {
  cardId: string;
  boardId: string;
  title: string;
  completedAt: number | null;
  dueAt: number | null;
  updatedAt: number;
  linkStatus: string;
  reason: string | null;
}

interface AreaFactRow {
  _id: string;
  kind: string;
  value: string;
  status: string;
}

interface AreaIdentityLike {
  _id: string;
  name: string;
  primaryDomain?: string | null;
  faviconUrl?: string | null;
  imageUrl?: string | null;
}

interface AreaHomeData {
  area: AreaIdentityLike & { kind: string; description?: string };
  livingBrief?: null | {
    status: 'generating' | 'ready' | 'error';
    lede: string;
    summary: string;
    artifactHtml?: string;
    document?: BriefDocumentV2;
    artifactSource?: string;
    basedOnRevision?: string;
    generatedAt?: number;
    error?: string;
  };
  facts: { verified: AreaFactRow[]; candidate: AreaFactRow[] };
  mail: AreaMailRow[];
  events: AreaEventRow[];
  tasks: AreaTaskRow[];
  plans: AreaPlanRow[];
  projects: AreaProjectRow[];
  places: AreaPlaceRow[];
  counts: {
    facts: { verified: number; candidate: number };
    // Mail/events/tasks are bounded previews, not exact totals: `shown` is how
    // many rows came back, `hasMore` whether the area owns more than the cap.
    evidence: {
      mail: { shown: number; hasMore: boolean };
      events: { shown: number; hasMore: boolean };
      tasks: { shown: number; hasMore: boolean };
    };
    links: {
      mailThread: { shown: number; bounded: boolean };
      calendarEvent: { shown: number; bounded: boolean };
      task: { shown: number; bounded: boolean };
      other: { shown: number; bounded: boolean };
    };
    needsYouBounded: boolean;
    plans: number;
    projects: number;
    places: number;
  };
}

interface AreaPulseData {
  areaId: string;
  projects: Array<{
    project: {
      _id: string;
      title: string;
      outcome?: string;
      status: string;
      updatedAt: number;
    };
    routines: Array<{
      _id: string;
      title: string;
      status: string;
      consent: string;
      cadence: string;
      localTime: string;
      nextRunAt: number;
    }>;
    pendingQuestions: Array<{
      _id: string;
      prompt: string;
      reason?: string;
      responseKind?: string;
      options?: Array<{ id: string; label: string; description?: string }>;
    }>;
    taskCount: number;
    completedTaskCount: number;
    todayTasks: Array<{ _id: string; title: string; dueAt?: number }>;
  }>;
}

interface AreaWorkRow {
  _id: string;
  title?: string;
  rawText: string;
  status: string;
  workState?: 'active' | 'waiting' | 'blocked' | 'done' | 'archived';
  agentState?: 'idle' | 'researching' | 'needs_input' | 'applying' | 'error';
  primaryProjectId?: string;
  updatedAt: number;
}

interface AreaIndexStatusData {
  latestRun: {
    runId: string;
    areaId: string | null;
    status: string;
    reason: string | null;
    scanned: number;
    inserted: number;
    matched: number;
    retired: number;
    skipped: number;
    error: string | null;
    startedAt: number | null;
    finishedAt: number | null;
    createdAt: number;
    updatedAt: number;
  } | null;
  mail: {
    total: number;
    ready: number;
    indexing: number;
    errored: number;
    messagesSynced: number;
    mailboxes: Array<{
      accountId: string;
      provider: string;
      status: string;
      corpusReady: boolean;
      messagesSynced: number;
      updatedAt: number;
      error?: string;
    }>;
  };
}

interface AreaOverviewRow {
  _id: string;
  name: string;
  kind: string;
  description?: string;
  externalId?: string | null;
  primaryDomain?: string | null;
  faviconUrl?: string | null;
  imageUrl?: string | null;
  factCounts: { verified: number; candidate: number };
  workCounts?: AreaOverviewCountsLike;
  lastSignalAt?: number | null;
}

const emptyOverviewCounts: AreaOverviewCountsLike = {
  facts: { verified: 0, candidate: 0 },
  mail: 0,
  events: 0,
  tasks: 0,
  plans: 0,
  projects: 0,
  needsYou: 0,
  overdueTasks: 0,
  unreadMail: 0,
  suggestedLinks: 0,
};

// Evidence caps are deliberately low: supporting rows must summarize, never
// become the page's center of gravity (a 17-thread mailbox can't dominate).
const BRIEF_LIMITS = {
  plans: 4,
  mail: 4,
  events: 3,
  projects: 4,
  places: 4,
  tasks: 4,
  candidateFacts: 4,
  verifiedFacts: 4,
};

function useMinuteNow() {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = window.setInterval(() => setNow(Date.now()), 60_000);
    return () => window.clearInterval(timer);
  }, []);
  return now;
}

export type AreaView = 'inbox' | 'brief' | 'albatrosses';

function AreaBriefPane({ home, brief }: { home: AreaHomeData; brief: ReactNode }) {
  return (
    <section aria-label={`${home.area.name} brief`} className="h-full min-w-0 overflow-hidden">
      {brief}
    </section>
  );
}

function AreaInboxButton({ onOpen, compact = false }: { onOpen: () => void; compact?: boolean }) {
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'inline-flex items-center gap-1.5 rounded-ui px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-text-muted)] transition-colors hover:bg-[var(--color-hover-soft)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/45',
        compact && 'px-2 py-0.5 text-[10.5px]',
      )}
    >
      Back to inbox
    </button>
  );
}

export function AreaHome() {
  const selectedAreaId = useClientStore((s) => s.selectedAreaId);
  const setSelectedAreaId = useClientStore((s) => s.setSelectedAreaId);
  const { isAuthenticated } = useConvexAuth();
  const areas = useQuery(api.albatross.listAreasOverview, isAuthenticated ? { status: 'active' } : 'skip') as
    | AreaOverviewRow[]
    | undefined;
  const selection = resolveAreaSelection(selectedAreaId, areas);

  useEffect(() => {
    if (selection.state === 'replaced') {
      setSelectedAreaId(selection.areaId);
    } else if (selection.state === 'missing') {
      setSelectedAreaId(null);
    }
  }, [selection.areaId, selection.state, setSelectedAreaId]);

  if (selection.state === 'loading') {
    return <p className="px-4 py-6 text-[12.5px] text-[var(--color-text-muted)]">Loading area…</p>;
  }

  // Keyed remount per area: section scroll state and fact busy-state must not
  // leak between areas.
  const area = areas?.find((item) => item._id === selection.areaId);
  return area ? <AreaHomeBody key={area._id} area={area} /> : <AreaChooser />;
}

// No area selected: the overview grid doubles as the chooser.
function AreaChooser() {
  const { isAuthenticated } = useConvexAuth();
  const setSelectedAreaId = useClientStore((s) => s.setSelectedAreaId);
  const areas = useQuery(api.albatross.listAreasOverview, isAuthenticated ? { status: 'active' } : 'skip') as
    | AreaOverviewRow[]
    | undefined;
  const ranked = areas
    ? [...areas].sort((a, b) => {
        const score =
          areaOverviewPriority(b.workCounts ?? emptyOverviewCounts) -
          areaOverviewPriority(a.workCounts ?? emptyOverviewCounts);
        return score || a.name.localeCompare(b.name);
      })
    : undefined;
  const totals =
    areas?.reduce(
      (acc, area) => {
        const counts = area.workCounts ?? emptyOverviewCounts;
        acc.needsYou += counts.needsYou;
        acc.plans += counts.plans;
        acc.events += counts.events;
        acc.tasks += counts.tasks;
        return acc;
      },
      { needsYou: 0, plans: 0, events: 0, tasks: 0 },
    ) ?? null;

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-[var(--color-border)] px-4 py-3">
        <h2 className="text-[15px] font-semibold tracking-tight">Areas</h2>

        <ManageLink className="ml-auto" />
      </header>
      {areas === undefined ? (
        <p className="px-4 py-6 text-[12.5px] text-[var(--color-text-muted)]">Loading areas…</p>
      ) : areas.length === 0 ? (
        <div className="px-4 py-8">
          <p className="max-w-md text-[13px] leading-relaxed text-[var(--color-text-muted)]">
            No areas yet. Name the parts of your life you are responsible for, and Albatross starts sorting
            your mail, events and work into them.
          </p>
          <NewAreaField className="mt-4" />
        </div>
      ) : (
        <div className="min-h-0 flex-1 overflow-y-auto">
          <div className="border-b border-[var(--color-border)]/55 px-4 py-3">
            <p className="max-w-3xl text-[13px] leading-relaxed text-[var(--color-text-muted)]">
              {totals && totals.needsYou > 0
                ? areaChooserSentence(totals.needsYou)
                : totals && totals.plans + totals.events + totals.tasks > 0
                  ? `${totals.plans} active ${totals.plans === 1 ? 'plan' : 'plans'} · ${totals.events} ${totals.events === 1 ? 'event' : 'events'} · ${totals.tasks} ${totals.tasks === 1 ? 'task' : 'tasks'} linked to areas.`
                  : 'Your areas are quiet right now.'}
            </p>
          </div>
          <div className="grid auto-rows-min grid-cols-1 gap-3 p-4 sm:grid-cols-2 min-[1200px]:grid-cols-3">
            {(ranked ?? areas).map((area) => (
              <AreaChooserCard key={area._id} area={area} onOpen={() => setSelectedAreaId(area._id)} />
            ))}
          </div>
        </div>
      )}
    </div>
  );
}

function AreaChooserCard({ area, onOpen }: { area: AreaOverviewRow; onOpen: () => void }) {
  const counts = area.workCounts ?? {
    ...emptyOverviewCounts,
    facts: area.factCounts,
  };
  const badges = areaOverviewBadges(counts);
  const score = areaOverviewPriority(counts);
  return (
    <button
      type="button"
      onClick={onOpen}
      className={cn(
        'group flex min-h-[142px] flex-col rounded-lg border bg-[var(--color-bg-elevated)] px-4 py-3 text-left transition-colors hover:bg-[var(--color-bg-muted)]',
        score > 0 ? 'border-[var(--color-border-strong)]' : 'border-[var(--color-border)]',
      )}
    >
      <div className="flex items-center gap-2">
        <AreaMark area={area} />
        <span className="min-w-0 flex-1 truncate text-[13.5px] font-medium">{area.name}</span>
        <Badge variant="outline" className="px-1.5 py-0 text-[10px] capitalize">
          {area.kind}
        </Badge>
      </div>
      <p className="mt-1 text-[12px] font-medium text-[var(--color-text)]">{areaOverviewStatus(counts)}</p>
      {area.description ? (
        <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-[var(--color-text-muted)]">
          {area.description}
        </p>
      ) : (
        <p className="mt-1 line-clamp-2 text-[12px] leading-snug text-[var(--color-text-muted)]">
          Albatross is still learning what belongs here.
        </p>
      )}
      <div className="mt-auto flex flex-wrap gap-1.5 pt-3">
        {badges.map((badge) => (
          <OverviewBadge key={badge.id} label={badge.label} tone={badge.tone} />
        ))}
      </div>
      <span className="mt-3 flex items-center gap-1 text-[11.5px] font-medium text-[var(--color-accent)] opacity-0 transition-opacity group-hover:opacity-100">
        Open inbox <ArrowRight className="size-3" aria-hidden />
      </span>
    </button>
  );
}

function OverviewBadge({ label, tone }: { label: string; tone: 'attention' | 'active' | 'quiet' }) {
  const toneClass =
    tone === 'attention'
      ? 'border-[var(--color-warning)]/35 bg-[var(--color-warning-soft)] text-[var(--color-warning)]'
      : tone === 'active'
        ? 'border-[var(--color-accent)]/30 bg-[var(--color-accent-soft)] text-[var(--color-accent)]'
        : 'border-[var(--color-border)] text-[var(--color-text-muted)]';
  return <span className={cn('rounded border px-1.5 py-0.5 text-[10.5px]', toneClass)}>{label}</span>;
}

// The inbox and brief share one refresh lifecycle for this Area. Switching
// views unmounts the document, but never starts a second automatic edition.
function useAreaBriefRefresh(areaId: string) {
  const requestedInitialArtifact = useRef(false);
  const [artifactRefreshing, setArtifactRefreshing] = useState(false);
  const [artifactRefreshError, setArtifactRefreshError] = useState<string | null>(null);
  const refreshArtifact = useCallback(async () => {
    if (artifactRefreshing) return;
    setArtifactRefreshing(true);
    setArtifactRefreshError(null);
    try {
      const response = await fetch(`/api/albatross/area/${encodeURIComponent(areaId)}/brief`, {
        method: 'POST',
      });
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Area artifact refresh failed.');
    } catch (error) {
      setArtifactRefreshError(error instanceof Error ? error.message : 'Area artifact refresh failed.');
    } finally {
      setArtifactRefreshing(false);
    }
  }, [areaId, artifactRefreshing]);

  return { artifactRefreshing, artifactRefreshError, refreshArtifact, requestedInitialArtifact };
}

// Thin wrapper so "Try again" can force a fresh mount of the querying content
// (re-running the Convex read) without smuggling a bogus arg into the validated
// areaHome query.
function AreaHomeBody({ area }: { area: AreaOverviewRow }) {
  const [retryKey, setRetryKey] = useState(0);
  const [view, setView] = useState<AreaView>('inbox');
  const refresh = useAreaBriefRefresh(area._id);
  const setSelectedAreaId = useClientStore((s) => s.setSelectedAreaId);
  return (
    <div data-area-workbench className="h-full min-w-0">
      <section hidden={view !== 'inbox'} aria-label={`${area.name} inbox`} className="h-full">
        <AreaInbox area={area} onViewChange={setView} />
      </section>
      {view === 'brief' ? (
        <AreaHomeContent
          key={retryKey}
          refresh={refresh}
          areaId={area._id}
          onRetry={() => setRetryKey((n) => n + 1)}
          onOpenInbox={() => setView('inbox')}
        />
      ) : null}
      {view === 'albatrosses' ? (
        <AreaAlbatrosses
          areaId={area._id}
          areaName={area.name}
          onAllAreas={() => setSelectedAreaId(null)}
          onViewChange={setView}
        />
      ) : null}
    </div>
  );
}

function AreaHomeContent({
  refresh,
  areaId,
  onRetry,
  onOpenInbox,
}: {
  refresh: ReturnType<typeof useAreaBriefRefresh>;
  areaId: string;
  onRetry: () => void;
  onOpenInbox: () => void;
}) {
  const { isAuthenticated } = useConvexAuth();
  const setSelectedAreaId = useClientStore((s) => s.setSelectedAreaId);
  const setAiBarOpen = useClientStore((s) => s.setAiBarOpen);
  const setChatScope = useClientStore((s) => s.setChatScope);
  const now = useMinuteNow();
  const [showStructuredFallback, setShowStructuredFallback] = useState(false);
  const { artifactRefreshing, artifactRefreshError, refreshArtifact, requestedInitialArtifact } = refresh;
  // Error-tolerant read: the persisted area id can outlive the area (deleted
  // in Settings) — that must degrade honestly, not crash the surface.
  const result = useConvexQuery({
    query: api.albatross.areaHome,
    args: isAuthenticated ? { areaId: areaId as Id<'areas'> } : 'skip',
  });
  const indexStatus = useQuery(api.albatross.areaIndexStatus, isAuthenticated ? {} : 'skip') as
    | AreaIndexStatusData
    | undefined;
  const workRows = useQuery(
    api.albatrossWorkV2.areaWork,
    isAuthenticated ? { areaId: areaId as Id<'areas'>, includeDone: true } : 'skip',
  ) as AreaWorkRow[] | undefined;
  const pulse = useQuery(
    api.albatrossRoutines.areaPulse,
    isAuthenticated ? { areaId: areaId as Id<'areas'> } : 'skip',
  ) as AreaPulseData | undefined;
  // Needs you ledger items of this area's Albatrosses: the one shared snapshot read.
  const needsYouSnapshot = useNeedsYouSnapshot();

  const loadedHome = result.status === 'success' ? (result.data as AreaHomeData) : null;
  // Existing Area brief records predate full HTML artifacts. Compose the first
  // document on open once, while leaving the explicit refresh control as the
  // force-new-edition path thereafter.
  useEffect(() => {
    if (
      !loadedHome ||
      loadedHome.livingBrief?.artifactHtml ||
      (loadedHome.livingBrief?.document && loadedHome.livingBrief.artifactSource === 'document-v2') ||
      loadedHome.livingBrief?.status === 'generating'
    )
      return;
    if (requestedInitialArtifact.current) return;
    requestedInitialArtifact.current = true;
    void refreshArtifact();
  }, [loadedHome, refreshArtifact, requestedInitialArtifact]);

  useEffect(() => {
    if (
      showStructuredFallback &&
      loadedHome?.livingBrief?.status === 'ready' &&
      loadedHome.livingBrief.artifactHtml
    ) {
      setShowStructuredFallback(false);
    }
  }, [loadedHome, showStructuredFallback]);

  if (result.status === 'error') {
    // Truthful: the query failed to load. We do not know the area was archived,
    // so we never claim it — retry remounts and re-runs, "All areas" escapes.
    return (
      <div className="flex h-full flex-col">
        <header className="flex items-center gap-2.5 border-b border-[var(--color-border)] px-4 py-3">
          <button
            type="button"
            onClick={() => setSelectedAreaId(null)}
            className="text-[12px] text-[var(--color-text-faint)] hover:text-[var(--color-text)] hover:underline"
          >
            Areas
          </button>
        </header>
        <div className="flex flex-1 items-center justify-center p-8">
          <div className="max-w-sm text-center">
            <p className="text-[13.5px] font-medium">This area couldn’t be loaded.</p>
            <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
              Something went wrong fetching it. Your data is safe — try again, or go back to all areas.
            </p>
            <div className="mt-4 flex items-center justify-center gap-2">
              <Button type="button" variant="outline" size="sm" onClick={onRetry}>
                Try again
              </Button>
              <Button type="button" variant="ghost" size="sm" onClick={onOpenInbox}>
                Back to inbox
              </Button>
            </div>
          </div>
        </div>
      </div>
    );
  }
  if (result.status === 'pending') {
    return <AreaHomeSkeleton />;
  }

  const home = result.data as AreaHomeData;

  // The ledger items that belong to an Albatross of this area join the same
  // section, so "Needs you" means one thing here and on the page. The generated
  // brief is the view that most areas open, so it shows them too.
  const ledgerRows = needsYouSnapshot?.enabled
    ? obligationNeedsYouRows(
        owedByWork(needsYouSnapshot.items, now),
        (workRows ?? []).map((row) => String(row._id)),
        new Map((workRows ?? []).map((row) => [String(row._id), String(row.title || '')])),
      )
    : [];
  // The area list reads at most 100 Albatrosses, so an item of an older one can be missing.
  const ledgerBounded = ledgerRows.length > 0 && (workRows?.length ?? 0) >= 100;
  const withLedger = (brief: ReactNode) => (
    <div className="flex h-full min-h-0 flex-col">
      <div className="max-h-[45%] shrink-0 overflow-y-auto">
        <NeedsYouSection rows={ledgerRows} bounded={ledgerBounded} />
      </div>
      <div className="min-h-0 flex-1">{brief}</div>
    </div>
  );

  // The generated document is the selected Area screen. React only supplies
  // the sandbox, theme/action bridge, and small floating host controls. The
  // structured renderer below is retained solely as an explicit recovery view.
  if (
    !artifactRefreshing &&
    home.livingBrief?.status !== 'generating' &&
    home.livingBrief?.document &&
    home.livingBrief.artifactSource === 'document-v2' &&
    !showStructuredFallback
  ) {
    return (
      <AreaBriefPane
        home={home}
        brief={withLedger(
          <div className="relative h-full min-h-0 overflow-hidden bg-[var(--color-bg)] pt-14">
            <BriefCanvas value={home.livingBrief.document} surface="area" hideInactive />
            <div className="pointer-events-none absolute inset-x-0 top-0 z-20 flex items-start justify-between gap-3 p-3">
              <div className="pointer-events-auto flex min-w-0 items-center gap-1 rounded-ui border border-[var(--color-border)]/80 bg-[var(--color-surface-float)]/95 p-1 pr-2 shadow-[var(--shadow-soft)] backdrop-blur-md">
                <button
                  type="button"
                  onClick={() => setSelectedAreaId(null)}
                  className="rounded-ui px-2 py-1 text-[11.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-hover-soft)] hover:text-[var(--color-text)]"
                >
                  Areas
                </button>
                <span className="text-[var(--color-text-faint)]">/</span>
                <AreaMark area={home.area} />
                <span className="max-w-48 truncate text-[12px] font-medium">{home.area.name}</span>
                <span className="mx-0.5 h-4 w-px bg-[var(--color-border)]" aria-hidden />
                <AreaInboxButton onOpen={onOpenInbox} compact />
              </div>
              <div className="pointer-events-auto flex items-center gap-1 rounded-ui border border-[var(--color-border)]/80 bg-[var(--color-surface-float)]/95 p-1 shadow-[var(--shadow-soft)] backdrop-blur-md">
                <button
                  type="button"
                  onClick={() => {
                    setChatScope({ kind: 'area', areaId: home.area._id });
                    setAiBarOpen(true);
                  }}
                  className="rounded-ui px-2.5 py-1 text-[11.5px] font-medium hover:bg-[var(--color-hover-soft)]"
                >
                  Discuss
                </button>
                <button
                  type="button"
                  onClick={() => void refreshArtifact()}
                  aria-label="Refresh"
                  className="inline-flex items-center gap-1 rounded-ui px-2.5 py-1 text-[11.5px] font-medium hover:bg-[var(--color-hover-soft)] disabled:opacity-55"
                >
                  {/* Icon when narrow, the word when wide: never an icon before text. */}
                  <RefreshCw
                    className={cn('size-3 md:hidden', artifactRefreshing && 'motion-safe:animate-spin')}
                    aria-hidden
                  />
                  <span className="hidden md:inline">{artifactRefreshing ? 'Refreshing…' : 'Refresh'}</span>
                </button>
                <a
                  href="/settings?tab=areas"
                  className="rounded-ui px-2.5 py-1 text-[11.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-hover-soft)]"
                >
                  Manage
                </a>
              </div>
            </div>
          </div>,
        )}
      />
    );
  }

  if (
    !artifactRefreshing &&
    home.livingBrief?.status !== 'generating' &&
    home.livingBrief?.artifactHtml &&
    !showStructuredFallback
  ) {
    return (
      <AreaBriefPane
        home={home}
        brief={withLedger(
          <AreaArtifactCanvas
            home={home}
            html={home.livingBrief.artifactHtml}
            status={home.livingBrief.status}
            generatedAt={home.livingBrief.generatedAt}
            refreshError={artifactRefreshError || home.livingBrief.error || null}
            refreshing={artifactRefreshing}
            onRefresh={() => void refreshArtifact()}
            onDiscuss={() => {
              setChatScope({ kind: 'area', areaId: home.area._id });
              setAiBarOpen(true);
            }}
            onAllAreas={() => setSelectedAreaId(null)}
            onOpenInbox={onOpenInbox}
            onStructuredFallback={() => setShowStructuredFallback(true)}
            pulse={pulse}
          />,
        )}
      />
    );
  }

  if (!showStructuredFallback) {
    const failed = home.livingBrief?.status === 'error' || Boolean(artifactRefreshError);
    return (
      <AreaBriefPane
        home={home}
        brief={
          <AreaArtifactUnavailable
            area={home.area}
            failed={failed}
            refreshing={artifactRefreshing || home.livingBrief?.status === 'generating'}
            error={artifactRefreshError || home.livingBrief?.error || null}
            onRefresh={() => void refreshArtifact()}
            onAllAreas={() => setSelectedAreaId(null)}
            onOpenInbox={onOpenInbox}
            onStructuredFallback={() => setShowStructuredFallback(true)}
          />
        }
      />
    );
  }
  // The backend returns bounded evidence previews (shown/hasMore), not exact
  // mail/events/tasks totals. Derive the flat display-count shape the section
  // and no-links helpers expect from those previews' `shown` counts.
  const displayCounts = {
    mail: home.counts.evidence.mail.shown,
    events: home.counts.evidence.events.shown,
    tasks: home.counts.evidence.tasks.shown,
    facts: home.counts.facts,
  };
  const sections = areaHomeSections(displayCounts);
  const sectionCount = (id: string) => sections.find((section) => section.id === id)?.count ?? 0;
  const noLinks = areaHasNoLinks(displayCounts, home.counts.links.other.shown);
  const evidenceBounded =
    home.counts.evidence.mail.hasMore ||
    home.counts.evidence.events.hasMore ||
    home.counts.evidence.tasks.hasMore;

  const upcoming = home.events.filter((event) => event.endAt >= now);
  // One authoritative "Needs you" queue: Work waiting on an answer leads, then
  // plans awaiting answers, overdue tasks, and suggested context to confirm.
  // A Work item and its plan share an intent id, so the same intent can arrive
  // from both sources — merge by identity, keeping the actionable work_input row.
  const needsYou = mergeNeedsYouRows(
    [...workNeedsYouRows(workRows), ...ledgerRows],
    areaNeedsYouRows({ plans: home.plans, tasks: home.tasks, candidateFacts: home.facts.candidate }, now),
  );
  const needsYouBounded = home.counts.needsYouBounded || (workRows?.length ?? 0) >= 100;
  const headline = areaBriefHeadline({
    areaName: home.area.name,
    needsYou: needsYou.length,
    needsYouBounded,
    upcoming: upcoming.length,
    plans: home.counts.plans,
    projects: home.counts.projects,
    mail: displayCounts.mail,
    tasks: displayCounts.tasks,
    candidateFacts: home.counts.facts.candidate,
    evidenceBounded,
    upcomingBounded: home.counts.evidence.events.hasMore,
  });
  const brief = areaBriefState(home.livingBrief, headline);
  const evidence = evidenceRollup({
    mail: home.counts.evidence.mail,
    events: home.counts.evidence.events,
    tasks: home.counts.evidence.tasks,
    facts: home.counts.facts,
  });
  // Work loads from an independent query. `undefined` is still loading; only a
  // resolved array tells us whether the area truly has no work.
  const workLoaded = workRows !== undefined;
  const hasWork = (workRows?.length ?? 0) > 0;
  // The brief is empty only when the area has nothing the classifier or the
  // user has put here yet — then we explain rather than render empty sections.
  // Gate on the Work query resolving so the empty-Area panel never flashes while
  // Work is still loading and could yet fill the page.
  const briefEmpty =
    workLoaded &&
    !hasWork &&
    noLinks &&
    home.counts.plans === 0 &&
    home.counts.projects === 0 &&
    home.counts.places === 0 &&
    home.counts.facts.verified + home.counts.facts.candidate === 0;

  const discuss = () => {
    setChatScope({ kind: 'area', areaId: home.area._id });
    setAiBarOpen(true);
  };

  return (
    <AreaBriefPane
      home={home}
      brief={
        <div className="flex h-full min-h-0 flex-col">
          <header className="flex items-center gap-2.5 border-b border-[var(--color-border)] px-4 py-3">
            <button
              type="button"
              onClick={() => setSelectedAreaId(null)}
              className="text-[12px] text-[var(--color-text-faint)] hover:text-[var(--color-text)] hover:underline"
            >
              Areas
            </button>
            <span className="text-[12px] text-[var(--color-text-faint)]">/</span>
            <AreaMark area={home.area} />
            <h2 className="min-w-0 truncate text-[15px] font-semibold tracking-tight">{home.area.name}</h2>
            <Badge variant="outline" className="px-1.5 py-0 text-[10px] capitalize">
              {home.area.kind}
            </Badge>
            <AreaIndexStatusPill status={indexStatus} />
            <AreaInboxButton onOpen={onOpenInbox} />
            <span className="ml-auto" />
            <RefreshBriefButton areaId={home.area._id} canGenerate={brief.canGenerate} />
            <ManageLink />
          </header>

          <div className="min-h-0 flex-1 overflow-y-auto px-4 pb-12">
            <BriefLead home={home} brief={brief} indexStatus={indexStatus} now={now} onDiscuss={discuss} />
            {briefEmpty ? (
              <>
                <div className="mx-3 mt-2 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-4 py-4">
                  <p className="text-[13px] font-medium">Nothing filed here yet.</p>
                  <p className="mt-1 text-[12.5px] leading-relaxed text-[var(--color-text-muted)]">
                    Mail is linked here only when it specifically matches this area. Capture a plan above, or
                    add verified identities in Settings to sharpen the match.
                  </p>
                </div>
                <ContextSection home={home} count={sectionCount('context')} />
              </>
            ) : (
              <>
                <NeedsYouSection rows={needsYou} bounded={needsYouBounded} />
                <ProjectsSection projects={home.projects} count={home.counts.projects} />
                <WorkSections rows={workRows} />
                {shouldShowEvidenceBand(evidence.length, home.counts.places) ? (
                  <>
                    <EvidenceHeader segments={evidence} />
                    <div className="grid gap-x-9 min-[1180px]:grid-cols-[minmax(0,1fr)_340px]">
                      <div className="min-w-0">
                        <EventsSection events={home.events} count={sectionCount('events')} />
                        <MailSection mail={home.mail} count={sectionCount('mail')} />
                        <TasksSection tasks={home.tasks} count={sectionCount('tasks')} now={now} />
                      </div>
                      <aside className="min-w-0 min-[1180px]:sticky min-[1180px]:top-0 min-[1180px]:self-start">
                        <PlacesSection places={home.places} count={home.counts.places} />
                        <ContextSection home={home} count={sectionCount('context')} />
                      </aside>
                    </div>
                  </>
                ) : null}
              </>
            )}
          </div>
        </div>
      }
    />
  );
}

const inboxFilters = [
  ['all', 'All'],
  ['unread', 'Unread'],
  ['needsReply', 'Needs reply'],
  ['starred', 'Starred'],
] as const;

function AreaInbox({
  area,
  onViewChange,
}: {
  area: AreaOverviewRow;
  onViewChange: (view: AreaView) => void;
}) {
  const { isAuthenticated } = useConvexAuth();
  const areas = useQuery(api.albatross.listAreasOverview, isAuthenticated ? { status: 'active' } : 'skip') as
    | AreaOverviewRow[]
    | undefined;
  const moveThreads = useMutation(api.albatross.moveMailThreadsToArea);
  const [search, setSearch] = useState('');
  const [filter, setFilter] = useState<AreaMailFilter>('all');
  const setSelectedAreaId = useClientStore((s) => s.setSelectedAreaId);
  const setSelectedWorkId = useClientStore((s) => s.setSelectedWorkId);
  const inboxArgs = isAuthenticated ? { areaId: area._id as Id<'areas'> } : 'skip';
  const { results, status, loadMore } = usePaginatedQuery(api.albatross.areaInbox, inboxArgs, {
    initialNumItems: 40,
  });
  const followUps = useQuery(api.albatrossReplies.followUps, inboxArgs);
  const followUp = useMutation(api.albatrossReplies.followUp);
  const stopFollowUp = useMutation(api.albatrossReplies.stopFollowUp);
  const mail = useMemo(() => uniqueAreaMailRows(results), [results]);
  const more = status === 'CanLoadMore' || status === 'LoadingMore';
  const ask = (rows: AreaMailRow[]) => {
    const state = useClientStore.getState();
    const count = rows.length;
    if (count > AREA_MAIL_SELECTION_LIMIT) return;
    state.setChatScope({
      kind: 'area',
      areaId: area._id,
      inboxLinkIds: rows.map((row) => row.linkId),
      label: count ? `${area.name} · ${count} selected` : `${area.name} inbox`,
    });
    state.setAssistantInvitation(count ? 'Ask about your selection' : 'Ask about this inbox');
    state.setAssistantPresentation('split');
  };
  const [selectedKeys, setSelectedKeys] = useState<string[]>([]);
  const [lastSelectionKey, setLastSelectionKey] = useState<string | null>(null);
  const [startWork] = useState(createSelectionStarter);
  const pendingKeysRef = useRef(new Set<string>());
  const [pendingKeys, setPendingKeys] = useState<string[]>([]);
  const [hiddenVersions, setHiddenVersions] = useState<ReadonlyMap<string, string>>(() => new Map());
  const setSelectedThread = useClientStore((state) => state.setSelectedThread);
  const setThreadAccount = useClientStore((state) => state.setThreadAccount);
  const selectedThreadId = useClientStore((state) => state.selectedThreadId);
  const threadAccount = useClientStore((state) => state.threadAccount);
  const destinations = (areas || []).filter((candidate) => candidate._id !== area._id);
  const rowByKey = useMemo(() => new Map(mail.map((row) => [areaMailRowKey(row), row])), [mail]);
  const available = useMemo(() => filterAreaMailRows(mail, { hiddenVersions }), [hiddenVersions, mail]);
  const visibleRows = useMemo(
    () => filterAreaMailRows(available, { query: search, filter }),
    [available, search, filter],
  );
  const visibleKeys = useMemo(() => visibleRows.map(areaMailRowKey), [visibleRows]);
  const visibleKeySet = useMemo(() => new Set(visibleKeys), [visibleKeys]);
  const selectedVisibleKeys = selectedKeys.filter((key) => visibleKeySet.has(key));
  const selectedRows = selectedVisibleAreaMailRows(visibleRows, selectedVisibleKeys);
  const selectionHasPending = selectedVisibleKeys.some((key) => pendingKeys.includes(key));
  const unread = available.filter((row) => row.unread).length;
  const mailboxCount = new Set(mail.map((row) => row.accountId)).size;

  useEffect(() => {
    setSelectedKeys((current) =>
      current.every((key) => rowByKey.has(key)) ? current : current.filter((key) => rowByKey.has(key)),
    );
  }, [rowByKey]);

  const toggleSelected = useCallback((key: string) => {
    setSelectedKeys((current) =>
      current.includes(key) ? current.filter((candidate) => candidate !== key) : [...current, key],
    );
    setLastSelectionKey(key);
  }, []);

  const selectRangeTo = useCallback(
    (key: string) => {
      const anchor = lastSelectionKey && visibleKeys.includes(lastSelectionKey) ? lastSelectionKey : key;
      const start = visibleKeys.indexOf(anchor);
      const end = visibleKeys.indexOf(key);
      if (start < 0 || end < 0) {
        toggleSelected(key);
        return;
      }
      const from = Math.min(start, end);
      const to = Math.max(start, end);
      setSelectedKeys((current) => [...new Set([...current, ...visibleKeys.slice(from, to + 1)])]);
      setLastSelectionKey(key);
    },
    [lastSelectionKey, toggleSelected, visibleKeys],
  );

  const beginPending = useCallback((keys: string[]) => {
    if (keys.some((key) => pendingKeysRef.current.has(key))) return false;
    for (const key of keys) pendingKeysRef.current.add(key);
    setPendingKeys([...pendingKeysRef.current]);
    return true;
  }, []);

  const endPending = useCallback((keys: string[]) => {
    for (const key of keys) pendingKeysRef.current.delete(key);
    setPendingKeys([...pendingKeysRef.current]);
  }, []);

  async function watchReply(row: AreaMailRow) {
    const key = areaMailRowKey(row);
    if (!beginPending([key])) return;
    try {
      const result = await followUp({
        areaId: area._id as Id<'areas'>,
        accountId: row.accountId,
        threadId: row.providerThreadId,
        requirement: 'A substantive reply to my latest sent message in this conversation.',
      });
      setSelectedKeys((keys) => keys.filter((id) => id !== key));
      if ('outsideArea' in result && result.outsideArea) {
        toast('Already watching for a reply outside this Area.', {
          action: { label: 'Open', onClick: () => setSelectedWorkId(result.workId) },
        });
      } else {
        toast.success(result.created ? 'Watching for a reply' : 'Already watching for a reply');
      }
    } catch (error) {
      toast.error(
        error instanceof ConvexError && typeof error.data === 'string'
          ? error.data
          : 'Could not watch for a reply. Try again.',
      );
    } finally {
      endPending([key]);
    }
  }

  const moveRows = useCallback(
    async (rows: AreaMailRow[], destination: AreaOverviewRow) => {
      if (!rows.length) return;
      const keys = rows.map(areaMailRowKey);
      if (!beginPending(keys)) return;
      try {
        const result = await moveThreads({
          sourceAreaId: area._id as Id<'areas'>,
          destinationAreaId: destination._id as Id<'areas'>,
          threads: rows.map((row) => ({ accountId: row.accountId, threadId: row.providerThreadId })),
        });
        if (!result.moved) throw new Error('Those threads were no longer filed in this Area.');
        setSelectedKeys((current) => current.filter((key) => !keys.includes(key)));
        toast.success(
          `${result.moved} ${result.moved === 1 ? 'thread' : 'threads'} moved to ${destination.name}`,
        );
        if (result.skipped) toast.info(`${result.skipped} already moved or unavailable`);
      } catch (error) {
        toast.error(error instanceof Error ? error.message : 'Could not move mail to that Area.');
      } finally {
        endPending(keys);
      }
    },
    [beginPending, endPending, area._id, moveThreads],
  );

  const mutateMail = useCallback(
    async (keys: string[], action: 'archive_thread' | 'trash_thread') => {
      const operations = keys.flatMap((key) => {
        const row = rowByKey.get(key);
        return row ? [{ key, row }] : [];
      });
      if (!operations.length) return;
      const operationKeys = operations.map(({ key }) => key);
      if (!beginPending(operationKeys)) return;
      try {
        const results = await Promise.allSettled(
          operations.map(({ row }) =>
            callTool(action, { account: row.accountId, threadId: row.providerThreadId }),
          ),
        );
        const succeeded = operations.flatMap((operation, index) =>
          results[index]?.status === 'fulfilled' ? [operation.key] : [],
        );
        const failed = results.length - succeeded.length;
        setHiddenVersions((current) => {
          const next = new Map(current);
          for (const { key, row } of operations) {
            if (succeeded.includes(key)) next.set(key, areaMailRowVersion(row));
          }
          return next;
        });
        setSelectedKeys((current) => current.filter((key) => !succeeded.includes(key)));
        if (succeeded.length) {
          toast.success(`${action === 'archive_thread' ? 'Archived' : 'Trashed'} ${succeeded.length}`);
        }
        if (failed) toast.error(`Could not update ${failed} ${failed === 1 ? 'thread' : 'threads'}.`);
      } finally {
        endPending(operationKeys);
      }
    },
    [beginPending, endPending, rowByKey],
  );

  return (
    <div className="flex h-full min-h-0 flex-col bg-[var(--color-bg)]">
      <header className="flex flex-wrap items-center gap-x-3 gap-y-1 border-b border-[var(--color-border)] px-4 py-2.5">
        <div className="flex min-w-0 flex-[1_1_160px] items-center gap-2">
          <button
            type="button"
            onClick={() => setSelectedAreaId(null)}
            className="text-[12px] text-[var(--color-text-muted)] hover:underline"
          >
            Areas
          </button>
          <span aria-hidden className="text-[var(--color-text-faint)]">
            /
          </span>
          <AreaMark area={area} />
          <h2 className="truncate text-[15px] font-semibold tracking-tight">{area.name}</h2>
        </div>
        <div className="flex flex-wrap items-center gap-1">
          <Button size="sm" variant="ghost" onClick={() => onViewChange('brief')}>
            Brief
          </Button>
          <Button size="sm" variant="ghost" onClick={() => onViewChange('albatrosses')}>
            Albatrosses
          </Button>
          <Button size="sm" onClick={() => ask([])}>
            Ask about mail
          </Button>
        </div>
      </header>
      <section className="flex min-h-0 flex-1 flex-col bg-[var(--color-content)]">
        <div className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] px-3 py-2">
          <fieldset aria-label="Filter Area mail" className="flex flex-wrap items-center gap-1">
            {inboxFilters.map(([key, title]) => (
              <button
                key={key}
                type="button"
                aria-pressed={filter === key}
                onClick={() => setFilter(key)}
                className="inline-flex items-center gap-1.5 rounded-ui px-2.5 py-1.5 text-[12px] font-medium text-[var(--color-text-muted)] hover:bg-[var(--color-hover-soft)] aria-pressed:bg-[var(--color-accent-soft)] aria-pressed:text-[var(--color-accent)]"
              >
                {title}
                {key === 'unread' && unread ? (
                  <span className="tabular-nums" title="Unread in loaded mail">
                    {unread}
                    {more ? '+' : ''}
                  </span>
                ) : null}
              </button>
            ))}
          </fieldset>
          <div className="ml-auto flex min-w-0 flex-[1_1_190px] items-center gap-2 sm:max-w-sm">
            <InputGroup className="flex-1">
              <InputGroupAddon>
                <Search className="size-4 text-[var(--color-text-faint)]" aria-hidden />
              </InputGroupAddon>
              <InputGroupInput
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder={more ? 'Search loaded mail' : `Search mail in ${area.name}`}
                aria-label={`Search mail in ${area.name}`}
                className="text-[13px]"
              />
              {search ? (
                <InputGroupAddon align="inline-end">
                  <button
                    type="button"
                    onClick={() => setSearch('')}
                    className="grid size-6 place-items-center rounded-md text-[var(--color-text-muted)] hover:bg-[var(--color-control-hover)]"
                    aria-label="Clear Area mail search"
                  >
                    <X className="size-3" />
                  </button>
                </InputGroupAddon>
              ) : null}
            </InputGroup>
          </div>
        </div>
        {followUps?.items.length ? (
          <details className="max-h-44 overflow-y-auto border-b border-[var(--color-border)] px-4 text-[12px]">
            <summary className="cursor-pointer py-2 font-medium text-[var(--color-text-muted)]">
              {followUps.paused ? 'Follow-ups paused' : 'Waiting for replies'} ({followUps.items.length})
            </summary>
            {followUps.items.map((item) => (
              <div key={item.workId} className="flex items-center gap-3 pb-2">
                <button
                  type="button"
                  className="min-w-0 flex-1 truncate text-left hover:underline"
                  title={item.requirement}
                  onClick={() => setSelectedWorkId(item.workId)}
                >
                  {item.title}
                </button>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={async () => {
                    try {
                      await stopFollowUp({ workId: item.workId });
                      toast.success('Follow-up stopped');
                    } catch {
                      toast.error('Could not stop this follow-up. Refresh and try again.');
                    }
                  }}
                >
                  Stop watching
                </Button>
              </div>
            ))}
          </details>
        ) : null}
        {selectedVisibleKeys.length ? (
          <div className="flex flex-wrap items-center gap-2 border-b border-[var(--color-border)] bg-[var(--color-accent-soft)] px-3 py-2 text-[12px]">
            <span className="font-semibold text-[var(--color-text)]">
              {selectedVisibleKeys.length} selected
              {selectedRows.length > 50 ? ' · Limit bulk actions to 50' : ''}
            </span>
            <Button
              size="sm"
              disabled={selectionHasPending || selectedRows.length > AREA_MAIL_SELECTION_LIMIT}
              onClick={() => ask(selectedRows)}
            >
              {selectedRows.length > AREA_MAIL_SELECTION_LIMIT ? 'Ask about up to 12' : 'Ask about selection'}
            </Button>
            {selectedRows.length <= AREA_MAIL_SELECTION_LIMIT && (
              <SelectionAssignment
                startWork={startWork}
                disabled={selectionHasPending}
                areaId={area._id}
                rows={selectedRows}
                onStarted={(id) => setSelectedWorkId(id)}
              />
            )}
            {selectedRows.length === 1 ? (
              <Button
                size="sm"
                variant="outline"
                disabled={selectionHasPending}
                onClick={() => void watchReply(selectedRows[0])}
              >
                Watch for reply
              </Button>
            ) : null}
            {selectedVisibleKeys.length < visibleKeys.length && visibleKeys.length <= 50 ? (
              <button
                type="button"
                onClick={() => setSelectedKeys((current) => [...new Set([...current, ...visibleKeys])])}
                className="ml-2 flex items-center gap-1 rounded-lg border border-[var(--color-control-border)] bg-[var(--color-control)] px-2.5 py-1 text-[var(--color-text-muted)] shadow-[var(--shadow-control)] hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)]"
              >
                Select visible
              </button>
            ) : null}
            <AreaMoveMenu
              areas={destinations}
              disabled={!selectedRows.length || selectedRows.length > 50 || selectionHasPending}
              onMove={(area) => void moveRows(selectedRows, area)}
              trigger={
                <button
                  type="button"
                  className="flex items-center gap-1 rounded-lg bg-[var(--color-accent)] px-2.5 py-1 text-[var(--color-accent-foreground)] shadow-[var(--shadow-control)] hover:bg-[var(--color-accent-hover)]"
                >
                  Move to Area
                </button>
              }
            />
            <button
              type="button"
              disabled={selectionHasPending || selectedRows.length > 50}
              onClick={() => void mutateMail(selectedVisibleKeys, 'archive_thread')}
              className="flex items-center gap-1 rounded-lg border border-[var(--color-control-border)] bg-[var(--color-control)] px-2.5 py-1 shadow-[var(--shadow-control)] hover:bg-[var(--color-control-hover)] disabled:cursor-wait disabled:opacity-45"
            >
              Archive
            </button>
            <button
              type="button"
              disabled={selectionHasPending || selectedRows.length > 50}
              onClick={() => void mutateMail(selectedVisibleKeys, 'trash_thread')}
              className="flex items-center gap-1 rounded-lg border border-[var(--color-control-border)] bg-[var(--color-control)] px-2.5 py-1 shadow-[var(--shadow-control)] hover:bg-[var(--color-control-hover)] disabled:cursor-wait disabled:opacity-45"
            >
              Trash
            </button>
            <button
              type="button"
              onClick={() => setSelectedKeys([])}
              className="ml-auto grid size-5 place-items-center rounded text-[var(--color-text-muted)] hover:bg-[var(--color-bg-elevated)] hover:text-[var(--color-text)]"
              title="Clear selection"
            >
              <X className="size-3" />
            </button>
          </div>
        ) : null}

        <div data-mail-results className="scrollable flex min-h-0 flex-1 flex-col">
          {status === 'LoadingFirstPage' ? (
            <p role="status" className="px-4 py-6 text-[13px] text-[var(--color-text-muted)]">
              Loading mail…
            </p>
          ) : visibleRows.length ? (
            <div>
              {visibleRows.map((row, index) => {
                const key = areaMailRowKey(row);
                const previous = index ? visibleRows[index - 1] : null;
                const group = inboxDateGroupLabel(row.lastDate);
                const previousGroup = previous ? inboxDateGroupLabel(previous.lastDate) : null;
                const inboxRow: ThreadRow = {
                  _id: row.providerThreadId,
                  account: row.accountId,
                  from: row.fromAddress,
                  fromAddress: row.fromAddress,
                  subject: row.subject,
                  snippet: row.snippet,
                  lastDate: row.lastDate,
                  unread: row.unread,
                  starred: row.starred,
                  labels: row.labels,
                  messageCount: row.messageCount,
                  smartCategory: row.smartCategory,
                };
                return (
                  <Fragment key={key}>
                    {group !== previousGroup ? (
                      <div className="flex items-baseline gap-2.5 px-3 pb-1 pt-3.5 first:pt-2">
                        <span className="font-display text-[12.5px] italic leading-none text-[var(--color-text-muted)]">
                          {group}
                        </span>
                        <span className="h-px flex-1 self-center bg-[var(--color-border)]/70" />
                      </div>
                    ) : null}
                    <InboxThreadRow
                      item={inboxRow}
                      rowId={key}
                      rowAccount={row.accountId}
                      senderEmail={emailFromHeader(row.fromAddress) || ''}
                      providerPhotoUrl={null}
                      showAccount={mailboxCount > 1}
                      activeCategory={null}
                      selected={selectedKeys.includes(key)}
                      active={selectedThreadId === row.providerThreadId && threadAccount === row.accountId}
                      selecting={selectedVisibleKeys.length > 0}
                      actionsDisabled={pendingKeys.includes(key)}
                      onSelectRange={selectRangeTo}
                      onToggleSelect={toggleSelected}
                      onOpen={(accountId, threadId) => {
                        setThreadAccount(accountId);
                        setSelectedThread(threadId);
                      }}
                      onPrefetch={() => undefined}
                      onApplyLabels={() => undefined}
                      onArchive={(rowKey) => void mutateMail([rowKey], 'archive_thread')}
                      onTrash={(rowKey) => void mutateMail([rowKey], 'trash_thread')}
                      onCorrect={() => undefined}
                      onUndoLast={() => undefined}
                      customLabels={[]}
                      actionMenu={
                        <ItemMenu
                          item={mailSubject('mail_row', {
                            accountId: row.accountId,
                            threadId: row.providerThreadId,
                            subject: row.subject,
                            from: inboxRow.senderName || shortFrom(row.fromAddress || ''),
                            preview: inboxRow.snippet,
                            category: inboxRow.smartCategory?.primary,
                          })}
                          exclude={mailRowButtons()}
                          className="max-h-96 w-64 overflow-y-auto"
                          trigger={
                            <button
                              type="button"
                              disabled={pendingKeys.includes(key)}
                              onClick={(event) => event.stopPropagation()}
                              className={AREA_MENU_BUTTON}
                              title="More actions"
                            >
                              <MoreHorizontal className="size-3.5" />
                              <span className="sr-only">More actions</span>
                            </button>
                          }
                        >
                          <AreaChoices areas={destinations} onMove={(area) => void moveRows([row], area)} />
                        </ItemMenu>
                      }
                    />
                  </Fragment>
                );
              })}
            </div>
          ) : (
            <div className="grid min-h-64 flex-1 place-items-center px-6 py-12 text-center">
              <div>
                <Inbox className="mx-auto size-5 text-[var(--color-text-faint)]" aria-hidden />
                <p className="mt-3 text-[12.5px] font-medium">
                  {search || filter !== 'all' || more
                    ? 'No matches in loaded mail.'
                    : `No mail in ${area.name} yet.`}
                </p>
                {search || filter !== 'all' ? (
                  <Button
                    variant="link"
                    size="sm"
                    onClick={() => {
                      setFilter('all');
                      setSearch('');
                    }}
                  >
                    Clear filters
                  </Button>
                ) : !more ? (
                  <p className="mt-1 text-[11.5px] text-[var(--color-text-muted)]">
                    Move a conversation here to teach Albatross where it belongs.
                  </p>
                ) : null}
              </div>
            </div>
          )}
          {more ? (
            <div className="flex shrink-0 items-center justify-center gap-3 py-5 pb-16">
              <span className="text-[12px] text-[var(--color-text-muted)]">{available.length} loaded</span>
              <Button
                size="sm"
                variant="outline"
                disabled={status === 'LoadingMore'}
                onClick={() => loadMore(40)}
              >
                {status === 'LoadingMore' ? 'Loading…' : 'Load more mail'}
              </Button>
            </div>
          ) : null}
        </div>
      </section>
    </div>
  );
}

const AREA_MENU_BUTTON =
  'grid size-6 place-items-center rounded-md border border-[var(--color-control-border)] bg-[var(--color-control)] text-[var(--color-text-muted)] shadow-[var(--shadow-control)] transition-colors hover:bg-[var(--color-control-hover)] hover:text-[var(--color-text)] disabled:cursor-not-allowed disabled:opacity-45 pointer-coarse:size-9 pointer-coarse:border-transparent pointer-coarse:bg-transparent pointer-coarse:shadow-none';

function AreaMoveMenu({
  areas,
  disabled,
  onMove,
  trigger,
}: {
  areas: AreaOverviewRow[];
  disabled?: boolean;
  onMove: (area: AreaOverviewRow) => void;
  trigger: ReactNode;
}) {
  return (
    <DropdownMenu>
      <DropdownMenuTrigger
        asChild
        disabled={disabled}
        onClick={(event) => event.stopPropagation()}
        onKeyDown={(event) => {
          if (event.key === 'Enter' || event.key === ' ') event.stopPropagation();
        }}
      >
        {trigger}
      </DropdownMenuTrigger>
      <DropdownMenuContent
        align="end"
        className="max-h-80 w-64 overflow-y-auto"
        onClick={(event) => event.stopPropagation()}
      >
        <AreaChoices areas={areas} onMove={onMove} />
      </DropdownMenuContent>
    </DropdownMenu>
  );
}

function AreaChoices({
  areas,
  onMove,
}: {
  areas: AreaOverviewRow[];
  onMove: (area: AreaOverviewRow) => void;
}) {
  return (
    <>
      <DropdownMenuLabel>Move to Area</DropdownMenuLabel>
      <p className="px-2 pb-2 text-[10.5px] leading-relaxed text-[var(--color-text-faint)]">
        This corrects the filing and strengthens future Area matches.
      </p>
      <DropdownMenuSeparator />
      {areas.length ? (
        areas.map((area) => (
          <DropdownMenuItem key={area._id} onSelect={() => onMove(area)} className="gap-2.5">
            <AreaMark area={area} />
            <span className="min-w-0 flex-1 truncate">{area.name}</span>
          </DropdownMenuItem>
        ))
      ) : (
        <DropdownMenuItem disabled>No other active Areas</DropdownMenuItem>
      )}
    </>
  );
}

function LivingProjectPulse({ pulse, areaName }: { pulse?: AreaPulseData; areaName: string }) {
  const [open, setOpen] = useState(false);
  const projects = pulse?.projects || [];
  if (!projects.length) return null;
  const questions = projects.flatMap((row) => row.pendingQuestions);
  const routines = projects.reduce((count, row) => count + row.routines.length, 0);
  const steps = projects.slice(0, 5).map((row) => ({
    id: row.project._id,
    label: row.project.title,
    description: `${row.completedTaskCount}/${row.taskCount} tasks · ${row.routines.length} ${row.routines.length === 1 ? 'routine' : 'routines'}`,
    status: (row.taskCount > 0 && row.completedTaskCount >= row.taskCount
      ? 'completed'
      : row.project.status === 'active'
        ? 'in-progress'
        : 'pending') as 'pending' | 'in-progress' | 'completed',
  }));
  return (
    <div className="pointer-events-none absolute bottom-3 left-3 z-10">
      <div className="pointer-events-auto w-[min(390px,calc(100vw-1.5rem))] overflow-hidden rounded-2xl border border-[var(--color-border-strong)] bg-[var(--color-bg-elevated)] shadow-[var(--shadow-pop)]">
        <button
          type="button"
          onClick={() => setOpen((value) => !value)}
          className="flex w-full items-center gap-2.5 px-3.5 py-2.5 text-left"
          aria-expanded={open}
        >
          <span className="size-2 rounded-full bg-[var(--color-accent)]" aria-hidden />
          <span className="min-w-0 flex-1">
            <span className="block text-[10px] text-[var(--color-text-faint)]">Live project pulse</span>
            <span className="block truncate text-[12px] font-medium">
              {projects.length} {projects.length === 1 ? 'project' : 'projects'} · {routines}{' '}
              {routines === 1 ? 'routine' : 'routines'}
              {questions.length ? ` · ${questions.length} question${questions.length === 1 ? '' : 's'}` : ''}
            </span>
          </span>
          <ChevronDown className={cn('size-3.5 transition-transform', open && 'rotate-180')} aria-hidden />
        </button>
        {open ? (
          <div className="max-h-[min(65vh,600px)] space-y-3 overflow-y-auto border-t border-[var(--color-border)] p-3">
            <ProgressTracker
              id={`area-pulse-${pulse?.areaId || areaName}`}
              steps={steps}
              className="!min-w-0 !max-w-none [&>div]:!gap-2 [&>div]:!p-3"
            />
            {questions[0] ? <PulseQuestion key={questions[0]._id} question={questions[0]} /> : null}
            <p className="px-1 text-[10px] leading-relaxed text-[var(--color-text-faint)]">
              Live state from projects, tasks, routines, and your answers. Observed activity never marks a
              project done by itself.
            </p>
          </div>
        ) : null}
      </div>
    </div>
  );
}

function PulseQuestion({
  question,
}: {
  question: AreaPulseData['projects'][number]['pendingQuestions'][number];
}) {
  const [selected, setSelected] = useState<string | null>(null);
  const [answer, setAnswer] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const options = question.options?.length
    ? question.options
    : question.responseKind === 'boolean'
      ? [
          { id: 'yes', label: 'Yes' },
          { id: 'no', label: 'No' },
        ]
      : [];
  const submit = async () => {
    const option = options.find((row) => row.id === selected);
    const value = answer.trim() || option?.label || '';
    if (!value || busy) return;
    setBusy(true);
    setError(null);
    try {
      const response = await fetch(
        `/api/albatross/work/questions/${encodeURIComponent(question._id)}/answer`,
        {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            answer: value,
            answeredOptionId: selected || undefined,
            timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
          }),
        },
      );
      const body = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(body.error || 'Could not save that answer.');
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not save that answer.');
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="rounded-xl border border-[var(--color-border)] bg-[var(--color-bg)] p-3">
      <p className="text-[12.5px] font-medium leading-snug">{question.prompt}</p>
      {question.reason ? (
        <p className="mt-1 text-[10.5px] leading-relaxed text-[var(--color-text-muted)]">{question.reason}</p>
      ) : null}
      {options.length ? (
        <OptionList
          id={`pulse-question-${question._id}`}
          options={options}
          selectionMode="single"
          value={selected}
          onChange={(value) => setSelected(typeof value === 'string' ? value : null)}
          density="compact"
          hideActions
          className="mt-2 !min-w-0 !max-w-none"
        />
      ) : null}
      <div className="mt-2 flex gap-2">
        <input
          value={answer}
          onChange={(event) => setAnswer(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'Enter') void submit();
          }}
          placeholder={options.length ? 'Or answer in your own words' : 'Answer in your own words'}
          className="h-8 min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-2.5 text-[11.5px] outline-none focus:border-[var(--color-accent)]"
        />
        <Button size="sm" className="h-8" disabled={busy || (!answer.trim() && !selected)} onClick={submit}>
          {busy ? 'Saving…' : 'Answer'}
        </Button>
      </div>
      {error ? <p className="mt-2 text-[10.5px] text-[var(--color-danger)]">{error}</p> : null}
    </div>
  );
}

function AreaArtifactCanvas({
  home,
  html,
  status,
  generatedAt,
  refreshError,
  refreshing,
  onRefresh,
  onDiscuss,
  onAllAreas,
  onOpenInbox,
  onStructuredFallback,
  pulse,
}: {
  home: AreaHomeData;
  html: string;
  status: 'generating' | 'ready' | 'error';
  generatedAt?: number;
  refreshError: string | null;
  refreshing: boolean;
  onRefresh: () => void;
  onDiscuss: () => void;
  onAllAreas: () => void;
  onOpenInbox: () => void;
  onStructuredFallback: () => void;
  pulse?: AreaPulseData;
}) {
  const area = home.area;
  const frameRef = useRef<HTMLIFrameElement>(null);
  const [artifactReady, setArtifactReady] = useState(false);
  const setSelectedWorkId = useClientStore((s) => s.setSelectedWorkId);
  const setSelectedThread = useClientStore((s) => s.setSelectedThread);
  const setThreadAccount = useClientStore((s) => s.setThreadAccount);
  const setPrimaryView = useClientStore((s) => s.setPrimaryView);
  const setPendingOpenWorkId = useClientStore((s) => s.setPendingOpenWorkId);
  const setChatScope = useClientStore((s) => s.setChatScope);
  const setAiBarOpen = useClientStore((s) => s.setAiBarOpen);
  const appFont = useClientStore((s) => s.appFont);
  const accentHue = useClientStore((s) => s.accentHue);
  const accentChroma = useClientStore((s) => s.accentChroma);
  const accent2Hue = useClientStore((s) => s.accent2Hue);
  const accent2Chroma = useClientStore((s) => s.accent2Chroma);
  const bgHue = useClientStore((s) => s.bgHue);
  const surfaceTint = useClientStore((s) => s.surfaceTint);
  // The srcdoc frame inherits the page CSP; its scripts need the page nonce.
  const frameNonce = useFrameNonce();
  const srcDoc = useMemo(
    () => withFrameNonce(injectAreaArtifactRuntime(html), frameNonce),
    [html, frameNonce],
  );
  // biome-ignore lint/correctness/useExhaustiveDependencies: a new artifact must restart its own readiness handshake.
  useEffect(() => setArtifactReady(false), [html]);
  const areaId = area._id;
  const allowedWorkIds = useMemo(
    () =>
      new Set([
        ...home.plans.map((row) => String(row.intentId)),
        ...home.projects.map((row) => String(row.sourceIntentId || '')).filter(Boolean),
      ]),
    [home.plans, home.projects],
  );
  const allowedThreadKeys = useMemo(
    () => new Set(home.mail.map((row) => `${row.accountId}:${row.providerThreadId}`)),
    [home.mail],
  );
  const allowedEventKeys = useMemo(
    () => new Set(home.events.map((row) => `${row.accountId}:${row.providerEventId}`)),
    [home.events],
  );
  const allowedQuestionIds = useMemo(
    () =>
      new Set(
        (pulse?.projects || []).flatMap((row) =>
          row.pendingQuestions.map((question) => String(question._id)),
        ),
      ),
    [pulse],
  );

  const postTheme = useCallback(() => {
    postBriefTheme(frameRef.current?.contentWindow, appFont);
  }, [appFont]);

  // biome-ignore lint/correctness/useExhaustiveDependencies: resolved CSS is read by postBriefTheme; customization slices intentionally retrigger it.
  useEffect(() => {
    postTheme();
  }, [postTheme, accentHue, accentChroma, accent2Hue, accent2Chroma, bgHue, surfaceTint, srcDoc]);

  useEffect(() => {
    const onMessage = async (event: MessageEvent) => {
      const frame = frameRef.current;
      if (!frame || event.source !== frame.contentWindow) return;
      if (isBriefArtifactReadyMessage(event.data)) {
        setArtifactReady(true);
        return;
      }
      const message = parseAreaArtifactMessage(event.data, areaId);
      if (!message) return;
      const ack = (ok: boolean, error?: string) =>
        frame.contentWindow?.postMessage(
          { source: 'lab86-host', action: message.action, ok, error, payload: message.payload },
          '*',
        );
      try {
        switch (message.action) {
          case 'open_work':
            if (!allowedWorkIds.has(message.payload.workId)) return ack(false, 'unknown work');
            setSelectedWorkId(message.payload.workId);
            return ack(true);
          case 'open_thread':
            if (!allowedThreadKeys.has(`${message.payload.accountId}:${message.payload.threadId}`))
              return ack(false, 'unknown thread');
            setThreadAccount(message.payload.accountId);
            setSelectedThread(message.payload.threadId);
            return ack(true);
          case 'open_event':
            if (!allowedEventKeys.has(`${message.payload.accountId}:${message.payload.eventId}`))
              return ack(false, 'unknown event');
            setPrimaryView('calendar');
            return ack(true);
          case 'open_tasks':
            setPrimaryView('tasks');
            return ack(true);
          case 'discuss_area':
            setChatScope({ kind: 'area', areaId });
            setAiBarOpen(true);
            return ack(true);
          case 'capture_intent': {
            // The HTML is model-authored from untrusted evidence. A script
            // injection cannot silently create Work: the top-level host owns
            // this explicit confirmation and the mutation.
            if (!window.confirm(`Capture “${message.payload.text}” in ${area.name}?`)) {
              return ack(false, 'cancelled');
            }
            const response = await fetch('/api/albatross/capture', {
              method: 'POST',
              headers: { 'content-type': 'application/json' },
              body: JSON.stringify({
                rawText: message.payload.text,
                source: 'chat',
                areaId,
                timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
              }),
            });
            const body = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(body.error || 'Capture failed.');
            const workIds = Array.isArray(body.workIds) ? body.workIds.map(String) : [];
            if (workIds[0]) setPendingOpenWorkId(workIds[0]);
            for (const workId of workIds) {
              void fetch(`/api/albatross/work/${encodeURIComponent(workId)}/advance`, {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({ timezone: Intl.DateTimeFormat().resolvedOptions().timeZone }),
              }).catch(() => undefined);
            }
            return ack(true);
          }
          case 'answer_question': {
            if (!allowedQuestionIds.has(message.payload.questionId)) return ack(false, 'unknown question');
            // Generated HTML can suggest an answer control, but only the
            // host-owned UI may authorize persisting a user answer.
            if (!window.confirm(`Submit “${message.payload.text}” as this answer?`)) {
              return ack(false, 'cancelled');
            }
            const response = await fetch(
              `/api/albatross/work/questions/${encodeURIComponent(message.payload.questionId)}/answer`,
              {
                method: 'POST',
                headers: { 'content-type': 'application/json' },
                body: JSON.stringify({
                  answer: message.payload.text,
                  answeredOptionId: message.payload.answeredOptionId,
                  timezone: Intl.DateTimeFormat().resolvedOptions().timeZone,
                }),
              },
            );
            const body = await response.json().catch(() => ({}));
            if (!response.ok) throw new Error(body.error || 'Answer failed.');
            return ack(true);
          }
        }
      } catch (error) {
        return ack(false, error instanceof Error ? error.message : 'Action failed.');
      }
    };
    window.addEventListener('message', onMessage);
    return () => window.removeEventListener('message', onMessage);
  }, [
    area.name,
    areaId,
    allowedEventKeys,
    allowedQuestionIds,
    allowedThreadKeys,
    allowedWorkIds,
    setAiBarOpen,
    setChatScope,
    setPendingOpenWorkId,
    setPrimaryView,
    setSelectedThread,
    setSelectedWorkId,
    setThreadAccount,
  ]);

  const updating = refreshing || status === 'generating';
  const editionLabel =
    status === 'error'
      ? 'Last good edition'
      : updating
        ? 'Composing a new edition…'
        : generatedAt
          ? `Updated ${areaFreshness(generatedAt, Date.now())}`
          : 'Area artifact';

  return (
    <div className="relative h-full min-h-0 overflow-hidden bg-[var(--color-bg)]" data-area-artifact-canvas>
      <iframe
        ref={frameRef}
        title={`Area brief for ${area.name}`}
        srcDoc={srcDoc}
        onLoad={postTheme}
        sandbox="allow-scripts"
        aria-busy={!artifactReady}
        className={cn(
          'h-full w-full border-0 bg-[var(--color-bg)] transition-opacity duration-300',
          artifactReady ? 'opacity-100' : 'opacity-0',
        )}
      />

      <div className="pointer-events-none absolute inset-x-0 top-0 z-10 flex items-start justify-between gap-3 p-3">
        <div className="pointer-events-auto flex min-w-0 items-center gap-1 rounded-ui border border-[var(--color-border)]/80 bg-[var(--color-surface-float)]/95 p-1 pr-2 shadow-[var(--shadow-soft)] backdrop-blur-md">
          <button
            type="button"
            onClick={onAllAreas}
            className="rounded-ui px-2 py-1 text-[11.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-hover-soft)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/45"
          >
            Areas
          </button>
          <span className="text-[var(--color-text-faint)]">/</span>
          <AreaMark area={area} />
          <span className="max-w-48 truncate text-[12px] font-medium">{area.name}</span>
          <span className="mx-0.5 h-4 w-px bg-[var(--color-border)]" aria-hidden />
          <AreaInboxButton onOpen={onOpenInbox} compact />
        </div>

        <div className="pointer-events-auto flex shrink-0 items-center gap-1 rounded-ui border border-[var(--color-border)]/80 bg-[var(--color-surface-float)]/95 p-1 shadow-[var(--shadow-soft)] backdrop-blur-md">
          <span
            className={cn(
              'hidden max-w-44 truncate px-2 text-[10.5px] sm:block',
              status === 'error' || refreshError
                ? 'text-[var(--color-danger)]'
                : 'text-[var(--color-text-faint)]',
            )}
            aria-live="polite"
          >
            {refreshError ? `Error: ${refreshError}` : editionLabel}
          </span>
          <button
            type="button"
            onClick={onDiscuss}
            className="rounded-ui px-2.5 py-1 text-[11.5px] font-medium hover:bg-[var(--color-hover-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/45"
          >
            Discuss
          </button>
          <button
            type="button"
            onClick={onRefresh}
            disabled={updating}
            className="inline-flex items-center gap-1 rounded-ui px-2.5 py-1 text-[11.5px] font-medium hover:bg-[var(--color-hover-soft)] disabled:opacity-55 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/45"
            title="Compose a fresh Area edition"
            aria-label="Refresh"
          >
            {/* Icon when narrow, the word when wide: never an icon before text. */}
            <RefreshCw
              className={cn('size-3 md:hidden', updating && 'motion-safe:animate-spin')}
              aria-hidden
            />
            <span className="hidden md:inline">{updating ? 'Refreshing…' : 'Refresh'}</span>
          </button>
          <a
            href="/settings?tab=areas"
            className="rounded-ui px-2.5 py-1 text-[11.5px] text-[var(--color-text-muted)] hover:bg-[var(--color-hover-soft)] hover:text-[var(--color-text)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/45"
          >
            Manage
          </a>
          {status === 'error' ? (
            <button
              type="button"
              onClick={onStructuredFallback}
              className="sr-only focus:not-sr-only focus:rounded-ui focus:px-2.5 focus:py-1 focus:text-[11.5px]"
            >
              Open structured fallback
            </button>
          ) : null}
        </div>
      </div>
      <LivingProjectPulse pulse={pulse} areaName={area.name} />
    </div>
  );
}

function AreaArtifactUnavailable({
  area,
  failed,
  refreshing,
  error,
  onRefresh,
  onAllAreas,
  onOpenInbox,
  onStructuredFallback,
}: {
  area: AreaIdentityLike;
  failed: boolean;
  refreshing: boolean;
  error: string | null;
  onRefresh: () => void;
  onAllAreas: () => void;
  onOpenInbox: () => void;
  onStructuredFallback: () => void;
}) {
  return (
    <div className="relative flex h-full min-h-[420px] overflow-hidden bg-[var(--color-bg)]">
      <div className="pointer-events-none absolute inset-0 opacity-45 [background-image:radial-gradient(var(--color-border)_0.7px,transparent_0.7px)] [background-size:13px_13px] [mask-image:linear-gradient(to_bottom,black,transparent_80%)]" />
      <button
        type="button"
        onClick={onAllAreas}
        className="absolute left-4 top-4 z-10 rounded-ui border border-[var(--color-border)] bg-[var(--color-bg-elevated)]/90 px-3 py-1.5 text-[11.5px] text-[var(--color-text-muted)] shadow-sm backdrop-blur hover:text-[var(--color-text)]"
      >
        Areas
      </button>
      <div className="absolute left-1/2 top-4 z-10 -translate-x-1/2 rounded-ui border border-[var(--color-border)] bg-[var(--color-bg-elevated)] p-1 shadow-[var(--shadow-soft)]">
        <AreaInboxButton onOpen={onOpenInbox} compact />
      </div>
      <div className="relative m-auto max-w-lg px-8 text-center">
        <AreaMark area={area} size="lg" />
        <p className="mt-5 font-display text-[clamp(24px,4vw,42px)] italic leading-tight tracking-[-0.025em]">
          {failed ? `The ${area.name} edition needs another pass.` : `Composing ${area.name}.`}
        </p>
        <p className="mx-auto mt-3 max-w-md text-[13px] leading-relaxed text-[var(--color-text-muted)]">
          {failed
            ? 'The full HTML artifact was not available. Your scoped Work and evidence are unchanged.'
            : 'Albatross is pulling this part of your life together — what is being carried, what is booked, and what it has seen.'}
        </p>
        {error ? <p className="mt-2 text-[11px] text-[var(--color-danger)]">{error}</p> : null}
        <div className="mt-6 flex flex-wrap items-center justify-center gap-2">
          <Button type="button" size="sm" onClick={onRefresh} disabled={refreshing}>
            {refreshing ? 'Composing…' : failed ? 'Try again' : 'Compose artifact'}
          </Button>
          {failed ? (
            <Button type="button" size="sm" variant="outline" onClick={onStructuredFallback}>
              Open structured fallback
            </Button>
          ) : null}
        </div>
      </div>
    </div>
  );
}

// The living brief is the page's thesis: an editorial serif lead using the
// cached AI lede/summary when ready, and an honest generating/error/absent
// state otherwise (never fabricated progress). Discuss is contextual here,
// attached to the brief rather than competing in the header.
function BriefLead({
  home,
  brief,
  indexStatus,
  now,
  onDiscuss,
}: {
  home: AreaHomeData;
  brief: AreaBriefState;
  indexStatus?: AreaIndexStatusData;
  now: number;
  onDiscuss: () => void;
}) {
  const indexSummary = areaIndexStatusSummary(indexStatus);
  const freshness = brief.mode === 'ready' ? areaFreshness(brief.generatedAt, now) : null;
  return (
    <section className="px-3 pb-1 pt-5">
      <div className="flex min-w-0 items-start gap-3.5">
        <AreaMark area={home.area} size="lg" />
        <div className="min-w-0 flex-1">
          {/* Edition line: what kind of brief this is + its freshness/state. */}
          <div className="flex items-center gap-2">
            <span className="font-display text-[11px] italic leading-none text-[var(--color-text-muted)]">
              Area brief
            </span>
            {brief.mode === 'generating' ? (
              <span className="inline-flex items-center gap-1 text-[10.5px] text-[var(--color-accent)]">
                <RefreshCw className="size-2.5 motion-safe:animate-spin" aria-hidden />
                Updating
              </span>
            ) : brief.mode === 'error' ? (
              <span className="text-[10.5px] text-[var(--color-danger)]">Needs refresh</span>
            ) : freshness ? (
              <span className="text-[10.5px] tabular-nums text-[var(--color-text-faint)]">
                Updated {freshness}
              </span>
            ) : null}
            <span className="h-px flex-1 self-center bg-[var(--color-border)]/60" />
          </div>
          <p
            className={cn(
              'mt-2 font-display text-[19px] leading-[1.28] tracking-[-0.01em] text-[var(--color-text)] min-[760px]:text-[21px]',
              brief.stale && 'opacity-60 transition-opacity',
            )}
          >
            {brief.lede}
          </p>
          {brief.summary ? (
            <p
              className={cn(
                'mt-2 max-w-2xl text-[13px] leading-relaxed text-[var(--color-text-muted)]',
                brief.stale && 'opacity-60 transition-opacity',
              )}
            >
              {brief.summary}
            </p>
          ) : null}
          {brief.note ? (
            <p className="mt-1.5 text-[11.5px] text-[var(--color-text-faint)]">{brief.note}</p>
          ) : null}
          <div className="mt-2.5 flex flex-wrap items-center gap-x-3 gap-y-1">
            <button
              type="button"
              onClick={onDiscuss}
              className="text-[12px] font-medium text-[var(--color-accent)] underline-offset-2 hover:underline"
            >
              Ask about this area
            </button>
            {home.area.primaryDomain ? (
              <span className="truncate text-[11.5px] text-[var(--color-text-faint)]">
                {home.area.primaryDomain}
              </span>
            ) : null}
            {indexSummary ? (
              <span className="truncate text-[11.5px] text-[var(--color-text-faint)]">
                {indexSummary.label}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </section>
  );
}

// The header that opens the quieter supporting-evidence band, so mail/events/
// tasks/context read as source material beneath the brief and work, not as
// peers of them. The rollup summarizes volume in one line.
function EvidenceHeader({ segments }: { segments: ReturnType<typeof evidenceRollup> }) {
  return (
    <div className="flex items-baseline gap-2.5 px-3 pb-1 pt-7">
      <span className="font-display text-[13px] italic leading-none text-[var(--color-text)]">Evidence</span>
      <span className="text-[11px] leading-none text-[var(--color-text-faint)]">
        {segments.map((s) => s.label).join(' · ')}
      </span>
      <span className="h-px flex-1 self-center bg-[var(--color-border)]/70" />
    </div>
  );
}

function AreaHomeSkeleton() {
  return (
    <div className="flex h-full flex-col">
      <div className="flex items-center gap-2 border-b border-[var(--color-border)] px-4 py-3">
        <span className="h-4 w-4 rounded-sm bg-[var(--color-bg-muted)] motion-safe:animate-pulse" />
        <span className="h-4 w-28 rounded bg-[var(--color-bg-muted)] motion-safe:animate-pulse" />
      </div>
      <div className="space-y-3 px-6 pt-6">
        <span className="block h-3 w-24 rounded bg-[var(--color-bg-muted)] motion-safe:animate-pulse" />
        <span className="block h-5 w-3/4 rounded bg-[var(--color-bg-muted)] motion-safe:animate-pulse" />
        <span className="block h-4 w-1/2 rounded bg-[var(--color-bg-muted)] motion-safe:animate-pulse" />
      </div>
    </div>
  );
}

function OverflowRow({ overflow, noun, action }: { overflow: number; noun: string; action?: ReactNode }) {
  if (overflow <= 0) return null;
  return (
    <div className="flex items-center justify-between gap-2 px-3 py-2 text-[11.5px] text-[var(--color-text-muted)]">
      <span>
        {overflow} more {noun}
      </span>
      {action}
    </div>
  );
}

// The primary action queue: the few things in this area actually waiting on the
// user. When non-empty it leads the brief in a lightly-emphasized panel so it
// reads as "do this" rather than one row group among many. Each row carries an
// honest affordance — Work/plans open their surface, context points at Settings,
// overdue tasks stay informational (they also appear, dated, under Tasks).
function NeedsYouSection({ rows, bounded }: { rows: NeedsYouRow[]; bounded: boolean }) {
  const setPendingOpenIntentId = useClientStore((s) => s.setPendingOpenIntentId);
  const setSelectedWorkId = useClientStore((s) => s.setSelectedWorkId);
  const [expanded, setExpanded] = useState(false);
  if (rows.length === 0 && !bounded) return null;
  const collapsed = splitBriefRows(rows, 6);
  const visibleRows = expanded ? rows : collapsed.visible;
  return (
    <section className="mx-3 mt-3 overflow-hidden rounded-xl border border-[var(--color-warning)]/30 bg-[var(--color-warning-soft)]/45">
      <div className="flex items-baseline gap-2.5 px-3 pb-1.5 pt-2.5">
        <span className="font-display text-[12.5px] italic leading-none text-[var(--color-text)]">
          Needs you
        </span>
        <span className="text-[11px] tabular-nums leading-none text-[var(--color-text-faint)]">
          {rows.length > 0 ? `${rows.length}${bounded ? '+' : ''}` : 'More'}
        </span>
        <span className="h-px flex-1 self-center bg-[var(--color-warning)]/25" />
      </div>
      {visibleRows.map((row) => (
        <div
          key={row.id}
          className="flex items-center gap-2.5 border-t border-[var(--color-warning)]/15 px-3 py-2"
        >
          <span
            className="size-1.5 shrink-0 rounded-full"
            style={{
              backgroundColor:
                row.kind === 'overdue_task'
                  ? 'var(--color-danger)'
                  : row.kind === 'obligation'
                    ? 'var(--color-accent)'
                    : 'var(--color-warning)',
            }}
            aria-hidden
          />
          <div className="flex min-w-0 flex-1 flex-col gap-0.5">
            <span className="truncate text-[13px] font-medium">{row.title}</span>
            {row.detail ? (
              <span className="truncate text-[11.5px] text-[var(--color-text-muted)]">{row.detail}</span>
            ) : null}
          </div>
          {row.kind === 'work_input' && row.workId ? (
            <Button type="button" variant="outline" size="xs" onClick={() => setSelectedWorkId(row.workId!)}>
              Answer
            </Button>
          ) : row.kind === 'obligation' && row.workId ? (
            <Button type="button" variant="outline" size="xs" onClick={() => setSelectedWorkId(row.workId!)}>
              Open thread
            </Button>
          ) : row.kind === 'plan_answers' && row.intentId ? (
            <Button
              type="button"
              variant="outline"
              size="xs"
              onClick={() => setPendingOpenIntentId(row.intentId!)}
            >
              Answer
            </Button>
          ) : row.kind === 'suggested_context' ? (
            <a
              href="/settings?tab=areas"
              className="shrink-0 text-[11.5px] text-[var(--color-text-muted)] underline-offset-2 hover:text-[var(--color-text)] hover:underline"
            >
              Review
            </a>
          ) : null}
        </div>
      ))}
      {collapsed.overflow > 0 ? (
        <button
          type="button"
          onClick={() => setExpanded((value) => !value)}
          className="w-full border-t border-[var(--color-warning)]/15 px-3 py-2 text-left text-[11.5px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
        >
          {expanded ? 'Show fewer' : `Show ${collapsed.overflow} more from this brief`}
        </button>
      ) : null}
      {bounded ? (
        <div className="flex items-center gap-2 border-t border-[var(--color-warning)]/15 px-3 py-2 text-[11px] text-[var(--color-text-muted)]">
          <span className="min-w-0 flex-1">This is a bounded preview; more may be waiting.</span>
          <ViewLink view="albatrosses">Open work</ViewLink>
          <ViewLink view="tasks">Open tasks</ViewLink>
        </div>
      ) : null}
    </section>
  );
}

// Work: the smaller outcomes Albatross is moving through, grouped by momentum.
// Items awaiting the user's answer are NOT duplicated here — they lead the page
// in the single "Needs you" queue. This keeps Work about what is in motion.
function WorkSections({ rows }: { rows: AreaWorkRow[] | undefined }) {
  const setSelectedWorkId = useClientStore((state) => state.setSelectedWorkId);
  // Work is an independent query. While it loads (undefined), hold a quiet
  // placeholder rather than flashing "Nothing in motion" — the empty state is
  // only honest once the query has resolved to an empty array.
  if (rows === undefined) {
    return (
      <section>
        <SectionHeader label="Work" count={0} />
        <p className="px-3 py-3 text-[12px] text-[var(--color-text-faint)]">Loading work…</p>
      </section>
    );
  }
  const active = rows.filter(
    (row) =>
      !['waiting', 'blocked', 'done', 'archived'].includes(row.workState || 'active') &&
      row.agentState !== 'needs_input',
  );
  const waiting = rows.filter(
    (row) => ['waiting', 'blocked'].includes(row.workState || '') && row.agentState !== 'needs_input',
  );
  const done = rows.filter((row) => row.workState === 'done').slice(0, 6);

  const renderGroup = (label: string, group: AreaWorkRow[], quiet = false) => {
    if (!group.length) return null;
    return (
      <section>
        <SectionHeader label={label} count={group.length} />
        <div className="divide-y divide-[var(--color-border)]/55">
          {group.map((work) => (
            <button
              key={work._id}
              type="button"
              onClick={() => setSelectedWorkId(work._id)}
              className="group flex w-full items-center gap-3 px-3 py-2.5 text-left hover:bg-[var(--color-hover-soft)]"
            >
              <span
                className={cn(
                  'size-2 shrink-0 rounded-full',
                  work.agentState === 'needs_input'
                    ? 'bg-[var(--color-warning)]'
                    : work.agentState === 'error'
                      ? 'bg-[var(--color-danger)]'
                      : work.workState === 'done'
                        ? 'bg-[var(--color-success)]'
                        : 'bg-[var(--color-accent)]',
                )}
                aria-hidden
              />
              <span className="min-w-0 flex-1">
                <span
                  className={cn(
                    'block truncate text-[13px] font-medium',
                    quiet && 'text-[var(--color-text-muted)]',
                  )}
                >
                  {work.title || work.rawText}
                </span>
                <span className="mt-0.5 block truncate text-[11px] capitalize text-[var(--color-text-faint)]">
                  {work.agentState === 'needs_input'
                    ? 'Needs your answer'
                    : work.primaryProjectId
                      ? 'Part of a Project / Epic'
                      : (work.workState || work.agentState || work.status).replaceAll('_', ' ')}
                </span>
              </span>
              <ArrowRight className="size-3.5 text-[var(--color-text-faint)] opacity-0 transition-opacity group-hover:opacity-100" />
            </button>
          ))}
        </div>
      </section>
    );
  };

  if (!active.length && !waiting.length && !done.length) {
    return (
      <section>
        <SectionHeader label="Work" count={0} />
        <p className="px-3 py-3 text-[12px] text-[var(--color-text-muted)]">
          Nothing in motion here yet. Get something out of your head above and Albatross will start working it
          through.
        </p>
      </section>
    );
  }

  return (
    <>
      {renderGroup('Active work', active)}
      {renderGroup('Waiting / blocked', waiting, true)}
      {renderGroup('Recently done', done, true)}
    </>
  );
}

// Projects / Epics: the durable multi-week structures the area owns. Rendered
// heavier than Work rows — bordered cards with a real completion bar (from task
// counts only), active sprint, and a state chip — so the multi-week work is
// visibly a different primitive. A project born from Work links back to it;
// a standalone project stays informational rather than faking a destination.
function ProjectsSection({ projects, count }: { projects: AreaProjectRow[]; count: number }) {
  const setSelectedWorkId = useClientStore((s) => s.setSelectedWorkId);
  const rows = splitBriefRows(projects, BRIEF_LIMITS.projects);
  if (count === 0) return null;
  return (
    <section>
      <SectionHeader label="Projects & Epics" count={count} />
      <div className="grid grid-cols-1 gap-2 px-3 py-1 min-[880px]:grid-cols-2">
        {rows.visible.map((project) => {
          const progress = projectProgress(project.completedTaskCount, project.taskCount);
          const state = projectStateMeta(project.status);
          return (
            <div
              key={project.projectId}
              className="flex flex-col gap-1.5 rounded-xl border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-3.5 py-3"
            >
              <div className="flex items-start gap-2">
                <span className="min-w-0 flex-1 truncate font-display text-[14px] font-medium leading-snug">
                  {project.title}
                </span>
                <span
                  className={cn(
                    'shrink-0 rounded border px-1.5 py-0.5 text-[10px] leading-none',
                    state.tone === 'active'
                      ? 'border-[var(--color-accent)]/30 bg-[var(--color-accent-soft)] text-[var(--color-accent)]'
                      : state.tone === 'paused'
                        ? 'border-[var(--color-warning)]/35 bg-[var(--color-warning-soft)] text-[var(--color-warning)]'
                        : 'border-[var(--color-border)] text-[var(--color-text-muted)]',
                  )}
                >
                  {state.label}
                </span>
              </div>
              {project.outcome ? (
                <span className="line-clamp-2 text-[12px] leading-snug text-[var(--color-text-muted)]">
                  {project.outcome}
                </span>
              ) : null}
              {progress.hasBar ? (
                <div className="mt-0.5 flex items-center gap-2">
                  <div className="h-1.5 flex-1 overflow-hidden rounded-full bg-[var(--color-bg-muted)]">
                    <div
                      className="h-full rounded-full bg-[var(--color-accent)] transition-[width] duration-500 motion-reduce:transition-none"
                      style={{ width: `${progress.percent}%` }}
                    />
                  </div>
                  <span className="shrink-0 text-[10.5px] tabular-nums text-[var(--color-text-faint)]">
                    {progress.completed}/{progress.total}
                  </span>
                </div>
              ) : null}
              <div className="mt-0.5 flex items-center gap-2">
                {project.activeSprint ? (
                  <span className="min-w-0 flex-1 truncate text-[10.5px] text-[var(--color-text-faint)]">
                    Current sprint · {project.activeSprint.title}
                  </span>
                ) : (
                  <span className="min-w-0 flex-1" />
                )}
                {project.sourceIntentId ? (
                  <button
                    type="button"
                    onClick={() => setSelectedWorkId(project.sourceIntentId!)}
                    className="shrink-0 text-[11px] font-medium text-[var(--color-accent)] underline-offset-2 hover:underline"
                  >
                    Open work
                  </button>
                ) : null}
              </div>
            </div>
          );
        })}
      </div>
      <OverflowRow overflow={rows.overflow} noun="projects" />
    </section>
  );
}

// Grounded places the area's plans touch — compact cards with an external map
// link. Every row is a real string the plan/search produced; the link is a
// plain Google Maps search, never a fabricated deep link.
function PlacesSection({ places, count }: { places: AreaPlaceRow[]; count: number }) {
  const rows = splitBriefRows(places, BRIEF_LIMITS.places);
  if (count === 0) return null;
  return (
    <section>
      <SectionHeader label="Places" count={count} />
      <div className="grid grid-cols-1 gap-2 px-3 py-2 sm:grid-cols-2">
        {rows.visible.map((place) => (
          <a
            key={`${place.name}:${place.address ?? ''}`}
            href={place.mapsUrl}
            target="_blank"
            rel="noreferrer"
            className="flex flex-col gap-0.5 rounded-lg border border-[var(--color-border)] px-3 py-2 transition-colors hover:bg-[var(--color-hover-soft)]"
          >
            <span className="truncate text-[12.5px] font-medium">{place.name}</span>
            {place.detail ? (
              <span className="truncate text-[11px] text-[var(--color-text-muted)]">{place.detail}</span>
            ) : null}
            {place.address ? (
              <span className="truncate text-[11px] text-[var(--color-text-faint)]">{place.address}</span>
            ) : null}
            <span className="mt-0.5 text-[11px] font-medium text-[var(--color-accent)]">Open map →</span>
          </a>
        ))}
      </div>
      <OverflowRow
        overflow={rows.overflow}
        noun="places"
        action={<ViewLink view="albatrosses">Open plans</ViewLink>}
      />
    </section>
  );
}

function MailSection({ mail, count }: { mail: AreaMailRow[]; count: number }) {
  const setSelectedThread = useClientStore((s) => s.setSelectedThread);
  const setThreadAccount = useClientStore((s) => s.setThreadAccount);
  const rows = splitBriefRows(mail, BRIEF_LIMITS.mail);

  return (
    <section>
      <SectionHeader
        label="Mail"
        count={count}
        action={count > 0 ? <ViewLink view="mail">Inbox</ViewLink> : undefined}
      />
      {mail.length === 0 ? (
        <SectionEmpty />
      ) : (
        rows.visible.map((row) => {
          const sender = shortFrom(row.fromAddress) || row.fromAddress;
          return (
            <button
              key={`${row.accountId}:${row.providerThreadId}`}
              type="button"
              // Quiet provenance: the classifier's reason surfaces on hover only.
              title={row.reason ?? undefined}
              onClick={() => {
                // Same contract as the inbox: remember the owning mailbox so the
                // reader can load/reply; the reader pane slides in beside this
                // surface ('areas' is mail-ish in AppShell).
                setThreadAccount(row.accountId);
                setSelectedThread(row.providerThreadId);
              }}
              className="group grid w-full grid-cols-[30px_minmax(0,1fr)_auto] items-center gap-2.5 border-b border-[var(--color-border)]/45 px-3 py-2 text-left last:border-b-0 hover:bg-[var(--color-hover-soft)]"
            >
              <Avatar name={sender} size={28} />
              <div className={cn('flex min-w-0 flex-col gap-0.5', !row.unread && 'opacity-90')}>
                <div className="flex items-center gap-1.5">
                  <span
                    className={cn(
                      'truncate font-display text-[13.5px]',
                      row.unread ? 'font-semibold text-[var(--color-text)]' : 'text-[var(--color-text)]/90',
                    )}
                  >
                    {sender}
                  </span>
                  {/* One indicator per row: an unverified classification outranks
                      the unread dot — trust before urgency. */}
                  {row.linkStatus === 'candidate' ? (
                    <SuggestedTag />
                  ) : row.unread ? (
                    <span className="size-1.5 shrink-0 rounded-full bg-[var(--color-accent)]" />
                  ) : null}
                </div>
                <span className="truncate text-[12.5px] leading-tight">
                  <span
                    className={
                      row.unread ? 'font-medium text-[var(--color-text)]' : 'text-[var(--color-text)]'
                    }
                  >
                    {row.subject || '(no subject)'}
                  </span>
                  {row.snippet ? (
                    <span className="text-[var(--color-text-muted)]"> — {row.snippet}</span>
                  ) : null}
                </span>
              </div>
              <span className="self-center text-[11px] font-medium tabular-nums text-[var(--color-text-muted)]">
                {formatDate(row.lastDate)}
              </span>
            </button>
          );
        })
      )}
      <OverflowRow
        overflow={rows.overflow}
        noun="threads"
        action={<ViewLink view="mail">Open inbox</ViewLink>}
      />
    </section>
  );
}

function EventsSection({ events, count }: { events: AreaEventRow[]; count: number }) {
  const now = Date.now();
  const rows = splitBriefRows(events, BRIEF_LIMITS.events);
  return (
    <section>
      <SectionHeader
        label="Events"
        count={count}
        action={count > 0 ? <ViewLink view="calendar">Calendar</ViewLink> : undefined}
      />
      {events.length === 0 ? (
        <SectionEmpty />
      ) : (
        rows.visible.map((event) => (
          <div
            key={`${event.accountId}:${event.providerEventId}`}
            title={event.reason ?? undefined}
            className={cn(
              'flex items-center gap-2.5 border-b border-[var(--color-border)]/45 px-3 py-2 last:border-b-0',
              event.endAt < now && 'opacity-70',
            )}
          >
            <div className="flex min-w-0 flex-1 flex-col gap-0.5">
              <div className="flex items-center gap-1.5">
                <span className="truncate font-display text-[13px] font-medium">{event.title}</span>
                {event.linkStatus === 'candidate' ? <SuggestedTag /> : null}
              </div>
              <span className="truncate text-[11.5px] text-[var(--color-text-muted)]">
                {formatEventTime(event.startAt, event.endAt, event.allDay)}
                {event.location ? ` · ${event.location}` : ''}
              </span>
            </div>
          </div>
        ))
      )}
      <OverflowRow
        overflow={rows.overflow}
        noun="events"
        action={<ViewLink view="calendar">Open calendar</ViewLink>}
      />
    </section>
  );
}

function TasksSection({ tasks, count, now }: { tasks: AreaTaskRow[]; count: number; now: number }) {
  const rows = splitBriefRows(tasks, BRIEF_LIMITS.tasks);
  return (
    <section>
      <SectionHeader
        label="Tasks"
        count={count}
        action={count > 0 ? <ViewLink view="tasks">Board</ViewLink> : undefined}
      />
      {tasks.length === 0 ? (
        <SectionEmpty />
      ) : (
        rows.visible.map((task) => {
          const meta = taskRowMeta(task, now);
          const done = meta.state === 'done';
          return (
            <div
              key={task.cardId}
              title={task.reason ?? undefined}
              className="flex items-center gap-2.5 border-b border-[var(--color-border)]/45 px-3 py-2 last:border-b-0"
            >
              <span
                className={cn(
                  'size-3.5 shrink-0 rounded-full border',
                  done
                    ? 'border-[var(--color-transparent)] bg-emerald-500/85'
                    : 'border-[var(--color-border)]',
                )}
                aria-hidden
              />
              <span
                className={cn(
                  'min-w-0 flex-1 truncate text-[13px]',
                  done && 'text-[var(--color-text-muted)] line-through',
                )}
              >
                {task.title}
              </span>
              {task.linkStatus === 'candidate' ? <SuggestedTag /> : null}
              <span
                className={cn(
                  'shrink-0 text-[11px] tabular-nums',
                  meta.state === 'overdue' ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-muted)]',
                )}
              >
                {meta.label}
              </span>
            </div>
          );
        })
      )}
      <OverflowRow
        overflow={rows.overflow}
        noun="tasks"
        action={<ViewLink view="tasks">Open board</ViewLink>}
      />
    </section>
  );
}

function ContextSection({ home, count }: { home: AreaHomeData; count: number }) {
  const verifyFact = useMutation(api.albatross.verifyAreaFact);
  const rejectFact = useMutation(api.albatross.rejectAreaFact);
  const [busyFactId, setBusyFactId] = useState<string | null>(null);
  const candidateRows = splitBriefRows(home.facts.candidate, BRIEF_LIMITS.candidateFacts);
  const verifiedRows = splitBriefRows(home.facts.verified, BRIEF_LIMITS.verifiedFacts);

  const verify = async (fact: AreaFactRow) => {
    setBusyFactId(fact._id);
    try {
      // The click is the explicit user confirmation the trust model requires.
      await verifyFact({
        factId: fact._id as Id<'areaFacts'>,
        confirmationRefs: [
          { kind: 'userConfirmation', id: `area-home:${fact._id}:${Date.now()}`, confirmedAt: Date.now() },
        ],
      });
    } finally {
      setBusyFactId(null);
    }
  };

  const reject = async (fact: AreaFactRow) => {
    setBusyFactId(fact._id);
    try {
      await rejectFact({ factId: fact._id as Id<'areaFacts'>, reason: 'Rejected from area home' });
    } finally {
      setBusyFactId(null);
    }
  };

  return (
    <section>
      <SectionHeader
        label="Context"
        count={count}
        action={
          count > 0 ? (
            <a
              href="/settings?tab=areas"
              className="shrink-0 text-[11px] text-[var(--color-text-muted)] underline-offset-2 hover:text-[var(--color-text)] hover:underline"
            >
              Settings
            </a>
          ) : undefined
        }
      />
      {candidateRows.visible.map((fact) => (
        <div
          key={fact._id}
          className={cn(
            'flex items-center gap-2 border-b border-[var(--color-border)]/45 px-3 py-2 last:border-b-0',
            busyFactId === fact._id && 'opacity-60',
          )}
        >
          <span className="w-16 shrink-0 truncate text-[10.5px] capitalize text-[var(--color-text-faint)]">
            {fact.kind}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12.5px]">{fact.value}</span>
          <Button
            type="button"
            variant="outline"
            size="xs"
            disabled={busyFactId === fact._id}
            onClick={() => verify(fact)}
          >
            Verify
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="xs"
            disabled={busyFactId === fact._id}
            onClick={() => reject(fact)}
          >
            Reject
          </Button>
        </div>
      ))}
      {verifiedRows.visible.map((fact) => (
        <div
          key={fact._id}
          className="flex items-baseline gap-2 border-b border-[var(--color-border)]/45 px-3 py-2 last:border-b-0"
        >
          <span className="w-16 shrink-0 truncate text-[10.5px] capitalize text-[var(--color-text-faint)]">
            {fact.kind}
          </span>
          <span className="min-w-0 flex-1 truncate text-[12.5px]">{fact.value}</span>
        </div>
      ))}
      <OverflowRow
        overflow={candidateRows.overflow + verifiedRows.overflow}
        noun="context facts"
        action={
          <a
            href="/settings?tab=areas"
            className="shrink-0 text-[11px] text-[var(--color-text-muted)] underline-offset-2 hover:text-[var(--color-text)] hover:underline"
          >
            Open settings
          </a>
        }
      />
      {count === 0 ? (
        <p className="px-3 py-3 text-[12px] text-[var(--color-text-muted)]">
          No facts yet —{' '}
          <a href="/settings?tab=areas" className="underline-offset-2 hover:underline">
            teach this area in Settings
          </a>
          .
        </p>
      ) : null}
    </section>
  );
}

// Editorial section rule matching the inbox's date group headers, so the area
// home reads as the same publication as the rest of the app.
function SectionHeader({ label, count, action }: { label: string; count: number; action?: ReactNode }) {
  return (
    <div className="flex items-baseline gap-2.5 px-3 pb-1 pt-5">
      <span className="font-display text-[12.5px] italic leading-none text-[var(--color-text-muted)]">
        {label}
      </span>
      {count > 0 ? (
        <span className="text-[11px] tabular-nums leading-none text-[var(--color-text-faint)]">{count}</span>
      ) : null}
      <span className="h-px flex-1 self-center bg-[var(--color-border)]/70" />
      {action}
    </div>
  );
}

// A quiet "open the deeper surface" link for a section header. Switches the
// primary view — honest: every target is a real routed surface.
function ViewLink({
  view,
  children,
}: {
  view: 'mail' | 'calendar' | 'tasks' | 'albatrosses';
  children: ReactNode;
}) {
  const setPrimaryView = useClientStore((s) => s.setPrimaryView);
  return (
    <button
      type="button"
      onClick={() => setPrimaryView(view)}
      className="shrink-0 text-[11px] text-[var(--color-text-muted)] underline-offset-2 hover:text-[var(--color-text)] hover:underline"
    >
      {children}
    </button>
  );
}

function SectionEmpty() {
  return <p className="px-3 py-3 text-[12px] text-[var(--color-text-muted)]">Nothing in this section yet.</p>;
}

// The quiet per-row provenance tag for AI-suggested (unverified) links.
function SuggestedTag() {
  return (
    <span className="shrink-0 rounded border border-[var(--color-border)] px-1 text-[10px] leading-[1.5] text-[var(--color-text-faint)]">
      Suggested
    </span>
  );
}

function AreaMark({ area, size = 'sm' }: { area: AreaIdentityLike; size?: 'sm' | 'lg' }) {
  const [failed, setFailed] = useState(false);
  const src = !failed ? area.imageUrl || area.faviconUrl || null : null;
  const box = size === 'lg' ? 'size-10 rounded-lg' : 'size-4 rounded-sm';
  return (
    <span
      className={cn(
        'grid shrink-0 place-items-center overflow-hidden',
        size === 'lg' && 'border border-[var(--color-border)] bg-[var(--color-bg-muted)]',
        box,
      )}
      aria-hidden
    >
      {src ? (
        // biome-ignore lint/performance/noImgElement: arbitrary user/domain favicon URLs are tiny unoptimized identity marks.
        <img
          src={src}
          alt=""
          className="size-full object-cover"
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        <span
          className={cn(
            'grid size-full place-items-center font-semibold text-white',
            size === 'lg' ? 'text-[12px] tracking-[-0.02em]' : 'text-[6px] leading-none',
          )}
          style={{ backgroundColor: categoricalColor(area._id) }}
        >
          {areaInitials(area.name)}
        </span>
      )}
    </span>
  );
}

// The one honest brief affordance. It hits POST /api/albatross/area/[id]/brief,
// which both regenerates the living brief and refiles the area — so "Generate"
// / "Refresh" does exactly what it says. The reactive areaHome query then shows
// the generating → ready/error transition on its own; we only reflect the
// in-flight request here.
function RefreshBriefButton({ areaId, canGenerate }: { areaId: string; canGenerate: boolean }) {
  const [busy, setBusy] = useState(false);
  // Whether the *request itself* failed to reach/complete. This is separate from
  // the brief's reactive server-side error state (generating → error), which the
  // BriefLead already shows: this only tells the user their click didn't land, so
  // retrying is worthwhile. No toast — the label carries it.
  const [requestFailed, setRequestFailed] = useState(false);
  const [serverError, setServerError] = useState<string | null>(null);
  const run = async () => {
    if (busy) return;
    setBusy(true);
    setRequestFailed(false);
    setServerError(null);
    try {
      const response = await fetch(`/api/albatross/area/${encodeURIComponent(areaId)}/brief`, {
        method: 'POST',
      });
      // A non-OK response landed successfully; keep it distinct from a network
      // delivery failure and surface the route's controlled message.
      if (!response.ok) {
        const payload = (await response.json().catch(() => null)) as { error?: string } | null;
        setServerError(payload?.error || 'Brief refresh was not accepted.');
      }
    } catch {
      // Network error — the request never completed.
      setRequestFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const label = busy
    ? 'Working…'
    : requestFailed || serverError
      ? 'Retry'
      : canGenerate
        ? 'Generate brief'
        : 'Refresh brief';
  const title = requestFailed
    ? 'That request didn’t go through — try again'
    : serverError
      ? `${serverError} Try again.`
      : canGenerate
        ? 'Generate this area brief'
        : 'Refresh this area brief';
  return (
    <Button
      type="button"
      variant="ghost"
      size="xs"
      disabled={busy}
      onClick={() => void run()}
      title={title}
      className={cn(
        'inline-flex gap-1.5 text-[11.5px] hover:text-[var(--color-text)]',
        requestFailed ? 'text-[var(--color-danger)]' : 'text-[var(--color-text-muted)]',
      )}
    >
      {label}
    </Button>
  );
}

function AreaIndexStatusPill({ status }: { status?: AreaIndexStatusData }) {
  const summary = areaIndexStatusSummary(status);
  if (!summary) return null;
  const toneClass =
    summary.tone === 'warning'
      ? 'border-[var(--color-danger)]/35 bg-[var(--color-danger)]/10 text-[var(--color-danger)]'
      : summary.tone === 'active'
        ? 'border-[var(--color-accent)]/30 bg-[var(--color-accent-soft)] text-[var(--color-accent)]'
        : summary.tone === 'done'
          ? 'border-emerald-500/25 bg-emerald-500/10 text-emerald-600'
          : 'border-[var(--color-border)] text-[var(--color-text-muted)]';
  const title = areaIndexStatusTitle(status) || summary.label;
  return (
    <span
      title={title}
      className={cn(
        'hidden max-w-[230px] shrink truncate rounded-ui border px-2 py-0.5 text-[11px] leading-5 min-[900px]:inline-flex',
        toneClass,
      )}
    >
      {summary.tone === 'active' ? <RefreshCw className="mr-1.5 size-3 animate-spin" aria-hidden /> : null}
      {summary.label}
    </span>
  );
}

function ManageLink({ className }: { className?: string }) {
  return (
    <a
      href="/settings?tab=areas"
      className={cn(
        'text-[12px] text-[var(--color-text-muted)] underline-offset-2 hover:text-[var(--color-text)] hover:underline',
        className,
      )}
    >
      Manage
    </a>
  );
}

function AreaAlbatrosses({
  areaId,
  areaName,
  onAllAreas,
  onViewChange,
}: {
  areaId: string;
  areaName: string;
  onAllAreas: () => void;
  onViewChange: (view: AreaView) => void;
}) {
  const { isAuthenticated } = useConvexAuth();
  const setSelectedWorkId = useClientStore((s) => s.setSelectedWorkId);
  const setCaptureOpen = useClientStore((s) => s.setCaptureOpen);
  const rows = useQuery(api.albatrossWorkV2.allWork, isAuthenticated ? {} : 'skip') as
    | WorkListItem[]
    | undefined;
  const mine = (rows || []).filter((row) => row.primaryAreaId === areaId);
  const groups = groupWork(mine);
  const open = groups.filter((group) => group.key !== 'done' && group.key !== 'archived');

  return (
    <section className="flex h-full min-h-0 flex-col">
      <header className="flex items-center gap-2 border-b border-[var(--color-border)] px-4 py-3">
        <button
          type="button"
          onClick={onAllAreas}
          className="text-[12px] text-[var(--color-text-muted)] hover:text-[var(--color-text)]"
        >
          All areas
        </button>
        <span className="text-[11px] text-[var(--color-text-faint)]">/</span>
        <span className="min-w-0 flex-1 truncate text-[12.5px] font-medium">{areaName}</span>
        <button
          type="button"
          onClick={() => onViewChange('inbox')}
          className="rounded-ui px-2.5 py-1 text-[11.5px] font-medium text-[var(--color-accent)] hover:bg-[var(--color-accent-soft)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--color-accent)]/45"
        >
          Back to inbox
        </button>
      </header>

      <div className="min-h-0 flex-1 overflow-y-auto px-5 pb-16 pt-5">
        <div className="mx-auto max-w-3xl">
          {open.length === 0 ? (
            <div className="mx-auto max-w-md py-20 text-center">
              <h2 className="font-serif text-[19px] font-semibold">Nothing open in {areaName}</h2>
              <p className="mt-2 text-[13px] leading-relaxed text-[var(--color-text-muted)]">
                Anything you hand Albatross about this part of your life shows up here.
              </p>
              <button
                type="button"
                onClick={() => setCaptureOpen(true)}
                className="mt-5 rounded-ui bg-[var(--color-accent)] px-4 py-2 text-[13px] font-medium text-[var(--color-accent-foreground)] hover:bg-[var(--color-accent-hover)]"
              >
                Get this off my mind
              </button>
            </div>
          ) : null}
          {open.map((group) => (
            <div key={group.key} className="mb-8">
              <div className="mb-2 flex items-baseline gap-2">
                <h2 className="font-serif text-[15px] font-semibold">{WORK_STATE_LABEL[group.key]}</h2>
                <p className="text-[12px] text-[var(--color-text-faint)]">{WORK_STATE_HINT[group.key]}</p>
              </div>
              <AlbatrossList>
                {group.items.map((item) => (
                  <li key={item._id}>
                    <AlbatrossRow item={item} onOpen={() => setSelectedWorkId(item._id)} />
                  </li>
                ))}
              </AlbatrossList>
            </div>
          ))}
        </div>
      </div>
    </section>
  );
}

/**
 * Naming a part of your life takes one field. Both the rail and the empty Areas
 * page use this; neither throws the user into a settings tab to do it.
 */
function NewAreaField({ className }: { className?: string }) {
  const setSelectedAreaId = useClientStore((s) => s.setSelectedAreaId);
  const setPrimaryView = useClientStore((s) => s.setPrimaryView);
  const createArea = useMutation(api.albatross.createArea);
  const [name, setName] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const submit = async () => {
    const clean = name.trim();
    if (!clean || busy) return;
    setBusy(true);
    setError(null);
    try {
      const areaId = await createArea({ name: clean });
      setName('');
      if (areaId) {
        setSelectedAreaId(String(areaId));
        setPrimaryView('areas');
      }
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : 'Could not create that area.');
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className={className}>
      <form
        className="flex max-w-sm gap-2"
        onSubmit={(event) => {
          event.preventDefault();
          void submit();
        }}
      >
        <input
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder="Work, Money, Home…"
          aria-label="Name your first area"
          disabled={busy}
          className="min-w-0 flex-1 rounded-lg border border-[var(--color-border)] bg-[var(--color-bg-elevated)] px-3 py-2 text-[12.5px] outline-none focus:border-[var(--color-accent)]"
        />
        <Button size="sm" type="submit" disabled={busy || !name.trim()}>
          {busy ? 'Adding…' : 'Add area'}
        </Button>
      </form>
      {error ? <p className="mt-2 text-[11.5px] text-[var(--color-danger)]">{error}</p> : null}
    </div>
  );
}
