'use client';

import { CircleAlert, Loader2, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Tooltip, TooltipContent, TooltipTrigger } from '@/components/ui/tooltip';
import { type CalendarSyncError, calendarProblemLine } from '@/lib/calendar/sync-copy';
import { cn } from '@/lib/utils';

/**
 * A healthy calendar needs no status: the control only offers a refresh. A
 * problem says so in words: a failure, a limit, or a calendar that stopped.
 */
export function SyncStatus({
  lastSyncedAt,
  syncing,
  error,
  nowMs,
  busy = false,
  onResync,
  className,
}: {
  lastSyncedAt: number | null;
  syncing: boolean;
  error: CalendarSyncError | null;
  nowMs: number;
  busy?: boolean;
  onResync: () => void;
  className?: string;
}) {
  const active = syncing || busy;
  const problem = active ? null : calendarProblemLine({ lastSyncedAt, nowMs, error });
  const label = active ? 'Reading your calendars' : (problem ?? 'Check for new events');
  const Icon = active ? Loader2 : problem ? CircleAlert : RefreshCw;
  return (
    <Tooltip>
      <TooltipTrigger asChild>
        <Button
          type="button"
          variant="ghost"
          size={problem ? 'sm' : 'icon-sm'}
          data-sync-status
          data-state={
            active
              ? 'syncing'
              : !problem
                ? 'idle'
                : error?.kind === 'failed'
                  ? 'failed'
                  : error
                    ? 'limited'
                    : 'stopped'
          }
          onClick={() => {
            if (!active) onResync();
          }}
          aria-disabled={active}
          aria-label={label}
          title={label}
          className={cn(
            problem ? 'text-[12px] text-[var(--color-danger)]' : 'text-[var(--color-text-muted)]',
            className,
          )}
        >
          <Icon aria-hidden className={cn('size-4', active && 'animate-spin motion-reduce:animate-none')} />
          {problem ? <span>{problem}</span> : null}
        </Button>
      </TooltipTrigger>
      <TooltipContent>{label}</TooltipContent>
    </Tooltip>
  );
}
