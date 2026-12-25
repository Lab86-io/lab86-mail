'use client';

import { useQuery } from '@tanstack/react-query';
import type { ReactNode } from 'react';
import { callTool } from '@/lib/api-client';
import type { BriefSourceHealth, BriefSourceHealthSummary } from '@/lib/brief/source-health';
import { DANGER_TEXT, WARNING_TEXT } from '@/lib/problem-text';
import { cn } from '@/lib/utils';

/* The source line under the masthead (FEATURES item 18). A source that works
 * says nothing. A source that needs the user comes first, with the way to
 * reconnect, and a source that is behind says since when. A broken source must
 * not read as a quiet day. */

/** "just now", "4 min ago", "3 hours ago", "2 days ago". Exported for tests. */
export function syncedAgo(at: number, now = Date.now()): string {
  const diff = Math.max(0, now - at);
  if (diff < 60_000) return 'just now';
  const minutes = Math.round(diff / 60_000);
  if (minutes < 60) return `${minutes} min ago`;
  const hours = Math.round(minutes / 60);
  if (hours < 24) return `${hours} ${hours === 1 ? 'hour' : 'hours'} ago`;
  const days = Math.round(hours / 24);
  return `${days} ${days === 1 ? 'day' : 'days'} ago`;
}

function sourceName(source: BriefSourceHealth) {
  return source.kind === 'calendar' ? `Calendar (${source.label})` : source.label;
}

/** The limit of `lib/brief/source-health.ts`. That file reads the server, so the browser cannot import it. */
const OLD_MS = 6 * 3600_000;

/** Old data says since when. Fresh data that is not complete says what is wrong. */
function behindLine(source: BriefSourceHealth, now: number) {
  if (!source.lastSyncedAt) return `${sourceName(source)} is not ready yet.`;
  if (source.status === 'stale' && source.detail && now - source.lastSyncedAt <= OLD_MS) return source.detail;
  return `${sourceName(source)} last updated ${syncedAgo(source.lastSyncedAt, now)}.`;
}

const PROBLEM: ReadonlySet<string> = new Set(['reconnect', 'error']);
const BEHIND: ReadonlySet<string> = new Set(['stale', 'syncing']);

function hasSourceLine(health: BriefSourceHealthSummary) {
  return (
    !health.sources.length ||
    health.sources.some((source) => PROBLEM.has(source.status) || BEHIND.has(source.status))
  );
}

export function BriefSourceLineView({
  health,
  now = Date.now(),
  className,
}: {
  health: BriefSourceHealthSummary;
  now?: number;
  className?: string;
}) {
  if (!health.sources.length) {
    return (
      <p data-brief-source-line className={cn('text-[12px] text-[var(--color-text-muted)]', className)}>
        {health.line}
      </p>
    );
  }
  if (!hasSourceLine(health)) return null;
  const problems = health.sources.filter((source) => PROBLEM.has(source.status));
  const behind = health.sources.filter((source) => BEHIND.has(source.status));
  return (
    <div data-brief-source-line className={cn('flex flex-col gap-1 text-[12px]', className)}>
      {problems.map((source) => (
        <p key={source.id} role="status" data-brief-source-problem={source.status} className={DANGER_TEXT}>
          {source.detail}
          {source.reconnectPath ? (
            <>
              {' '}
              <a href={source.reconnectPath} className="font-medium underline underline-offset-2">
                Reconnect
              </a>
            </>
          ) : null}
        </p>
      ))}
      {behind.map((source) => (
        <p
          key={source.id}
          data-brief-source={source.id}
          data-brief-source-status={source.status}
          className={WARNING_TEXT}
        >
          {behindLine(source, now)}
        </p>
      ))}
    </div>
  );
}

/** One-line notes about the edition itself, shown with the source line. Exported for tests. */
export function briefEditionNotes(report: { first?: boolean } | null) {
  return report?.first
    ? ['Your first brief reads only the last two days of mail. The next one reads more.']
    : [];
}

export function BriefSourceLine({
  reportId,
  className,
  notes = [],
  staleNote = null,
  lead,
}: {
  reportId?: string | null;
  className?: string;
  notes?: string[];
  /** Said first, in the warning color, when the edition describes an older day. */
  staleNote?: string | null;
  /** A note about the page itself. It goes first, in the same block as the source line. */
  lead?: ReactNode;
}) {
  const health = useQuery({
    queryKey: ['brief-sources', reportId ?? 'none'],
    queryFn: async () =>
      (
        await callTool<{ health: BriefSourceHealthSummary }>(
          'get_brief_sources',
          reportId ? { reportId } : {},
        )
      ).health,
    staleTime: 60_000,
    refetchInterval: 120_000,
  });
  // A healthy brief has no line, and no empty space for one.
  const line =
    health.data && hasSourceLine(health.data) ? <BriefSourceLineView health={health.data} /> : null;
  // A failed check keeps the last answer. That answer can be healthy and old, so the failure shows too.
  const unknown = health.isError;
  if (!line && !unknown && !notes.length && !staleNote && !lead) return null;
  return (
    <div className={cn('flex flex-col gap-1', className)}>
      {lead}
      {staleNote ? (
        <p data-brief-stale-note className={cn('text-[12px] font-medium', WARNING_TEXT)}>
          {staleNote}
        </p>
      ) : null}
      {notes.map((note) => (
        <p key={note} data-brief-edition-note className="text-[12px] text-[var(--color-text-muted)]">
          {note}
        </p>
      ))}
      {line}
      {unknown ? (
        <p role="status" data-brief-source-unknown className={cn('text-[12px]', WARNING_TEXT)}>
          Albatross could not check your accounts.{' '}
          <button
            type="button"
            onClick={() => void health.refetch()}
            className="font-medium underline underline-offset-2"
          >
            Try again
          </button>
        </p>
      ) : null}
    </div>
  );
}
