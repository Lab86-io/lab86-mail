'use client';

import type { McpConnectionDisplay } from '@/lib/mcp/connection-display';
import {
  type McpConnectionHealthFields,
  mcpNeedsReconnect,
  mcpSyncProblem,
} from '@/lib/mcp/connection-health';

// The two notes under a connected tool in Settings (AI-7). "Reconnect" shows
// only when the saved sign-in failed. A sync problem on a working connection
// is a quiet note, because the next update tries again by itself.

interface McpConnectionNoteRow extends McpConnectionHealthFields {
  server: string;
  authKind?: 'token' | 'oauth';
}

export function McpReconnectNote({ connection }: { connection: McpConnectionNoteRow }) {
  if (!mcpNeedsReconnect(connection)) return null;
  const oauth = connection.authKind === 'oauth';
  return (
    <div
      data-mcp-reconnect
      title={connection.error || undefined}
      className="mt-1 text-[11px] font-medium text-[var(--color-danger)]"
    >
      Reconnect needed. The saved sign-in no longer works.{' '}
      {oauth ? (
        <a
          href={`/api/mcp/oauth/start?server=${encodeURIComponent(connection.server)}`}
          className="underline"
        >
          Reconnect
        </a>
      ) : (
        'Add a new token below.'
      )}
    </div>
  );
}

const STALE_AFTER_MS = 24 * 60 * 60 * 1000;

/** A connection that updates says nothing. One that stopped for a day says so. */
export function McpStaleNote({ lastSyncedAt, now = Date.now() }: { lastSyncedAt?: number; now?: number }) {
  if (!lastSyncedAt || now - lastSyncedAt < STALE_AFTER_MS) return null;
  const days = Math.floor((now - lastSyncedAt) / STALE_AFTER_MS);
  return (
    <div data-mcp-stale className="mt-1 text-[11px] text-[var(--color-text-muted)]">
      Last updated {days === 1 ? 'a day' : `${days} days`} ago
    </div>
  );
}

export function McpSyncProblemNote({ connection }: { connection: McpConnectionNoteRow }) {
  const problem = mcpSyncProblem(connection);
  if (!problem) return null;
  return (
    <div
      data-mcp-sync-problem={problem.partial ? 'partial' : 'failed'}
      title={problem.message}
      className="mt-1 line-clamp-2 break-words text-[11px] text-[var(--color-text-muted)]"
    >
      {problem.partial ? 'Part of the last update had a problem' : 'The last update had a problem'}:{' '}
      {problem.message.replace(/[.\s]+$/, '')}. It will try again.
    </div>
  );
}

// The row title: the tool name, then the user's own name for the connection
// when it differs ("GitHub · Work").
export function McpConnectionTitle({ display }: { display: McpConnectionDisplay }) {
  return (
    <div className="flex items-center gap-1.5">
      <span className="truncate text-[13.5px] font-medium">{display.label}</span>
      {display.nickname ? (
        <span className="truncate text-[12px] text-[var(--color-text-muted)]">· {display.nickname}</span>
      ) : null}
    </div>
  );
}

// The account behind a connection, from the last sync: the workspace or site
// names and the sign-in email.
export function McpConnectionIdentity({ display }: { display: McpConnectionDisplay }) {
  if (!display.identity) return null;
  return (
    <div data-mcp-identity className="mt-1 truncate text-[11px] text-[var(--color-text-muted)]">
      {display.identity}
    </div>
  );
}
