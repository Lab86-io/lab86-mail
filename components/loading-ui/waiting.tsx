'use client';

import { type CSSProperties, type ReactNode, useState } from 'react';
import { cn } from '@/lib/utils';
import './waiting.css';

/**
 * How far a wait that is on the screen now has gone, in milliseconds, or null.
 * One wait often follows another: the frame of the app, then the shell, then
 * the surface. The next one continues, so the reader sees one wait and not a
 * placeholder that comes and goes.
 */
export function visibleWait(root: ParentNode | undefined = globalThis.document): number | null {
  for (const wait of root?.querySelectorAll?.('[data-waiting]') ?? []) {
    if (!wait.checkVisibility?.() || Number(getComputedStyle(wait).opacity) === 0) continue;
    const breath = wait.firstElementChild?.getAnimations?.()[0]?.currentTime;
    return typeof breath === 'number' ? breath : 0;
  }
  return null;
}

/**
 * The shape of content that loads. It appears after 300 ms, so a fast answer
 * never flashes a placeholder. `label` is for a screen reader only.
 */
export function Waiting({
  label,
  className,
  children,
}: {
  label: string;
  className?: string;
  children: ReactNode;
}) {
  const [before] = useState(visibleWait);
  return (
    <div
      role="status"
      aria-label={label}
      data-waiting={before === null ? '' : 'continued'}
      // The server draws the first wait of a page, and it cannot know this.
      suppressHydrationWarning
      style={
        before === null ? undefined : ({ '--waiting-from': `${-Math.round(before)}ms` } as CSSProperties)
      }
      className={cn('waiting', className)}
    >
      <div aria-hidden className="waiting__shape h-full">
        {children}
      </div>
    </div>
  );
}

/** One line of text, or one mark, that is not here yet. */
export function WaitingBar({ className }: { className?: string }) {
  return <div className={cn('waiting__bar rounded-full', className)} />;
}

/** Different lengths, so the lines read as text and not as a table. */
const TITLE_WIDTHS = ['w-[46%]', 'w-[58%]', 'w-[38%]', 'w-[52%]', 'w-[42%]', 'w-[60%]'];
const rowsOf = (count: number) =>
  Array.from({ length: count }, (_, index) => ({
    key: `row-${index}`,
    title: TITLE_WIDTHS[index % TITLE_WIDTHS.length],
  }));

/** The Home list and the schedule beside it, in the measures of the real rows. */
export function HomeListWaiting() {
  return (
    <Waiting label="Loading what needs you">
      <HomeListShape />
    </Waiting>
  );
}

/** The shape alone, for a page that already waits as one. */
export function HomeListShape() {
  return (
    <div className="@container/today">
      <div className="grid gap-x-12 gap-y-8 @[860px]/today:grid-cols-[minmax(0,1fr)_288px]">
        <div className="@container min-w-0">
          <div className="flex h-[34px] items-start border-b border-[var(--color-border)] pt-1.5">
            <WaitingBar className="h-3.5 w-24" />
          </div>
          {rowsOf(5).map(({ key, title }) => (
            <div
              key={key}
              className="flex min-h-[113px] items-start gap-4 border-b border-[var(--color-border)] pt-3 @[560px]:min-h-[64px]"
            >
              <WaitingBar className="size-7 shrink-0" />
              <div className="flex min-w-0 flex-1 flex-col gap-2.5 pt-1">
                <WaitingBar className="h-2.5 w-28" />
                <WaitingBar className={cn('h-3', title)} />
              </div>
            </div>
          ))}
        </div>
        <div className="hidden min-w-0 @[860px]/today:block">
          <div className="flex h-[34px] items-start border-b border-[var(--color-border)] pt-1.5">
            <WaitingBar className="h-3.5 w-20" />
          </div>
          <div className="flex flex-col gap-4 pt-5">
            <WaitingBar className="h-2.5 w-3/4" />
            <WaitingBar className="h-2.5 w-1/2" />
          </div>
        </div>
      </div>
    </div>
  );
}

/** Mail rows: the grid, the 56 px height, and the 28 px mark of a real row. */
export function MailRowsWaiting({ count = 10, group = true }: { count?: number; group?: boolean }) {
  return (
    <Waiting label="Loading mail">
      {/* The place of the first date heading. */}
      {group ? <div className="h-[33px]" /> : null}
      {rowsOf(count).map(({ key, title }) => (
        <div
          key={key}
          className="relative grid h-14 grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-2.5 px-3 after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-[var(--color-list-divider)]"
        >
          <WaitingBar className="size-7 justify-self-center" />
          <div className="flex min-w-0 flex-col gap-2 pl-3">
            <WaitingBar className="h-2.5 w-24" />
            <WaitingBar className={cn('h-2.5', title)} />
          </div>
          <WaitingBar className="h-2 w-10" />
        </div>
      ))}
    </Waiting>
  );
}

/** The lines of a message that is on its way. */
export function MessageLinesWaiting() {
  return (
    <Waiting label="Loading the message" className="py-3">
      <div className="flex flex-col gap-3.5 pt-1">
        {['w-11/12', 'w-full', 'w-10/12', 'w-2/5'].map((width) => (
          <WaitingBar key={width} className={cn('h-2.5', width)} />
        ))}
      </div>
    </Waiting>
  );
}
