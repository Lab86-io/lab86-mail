'use client';

import { type CSSProperties, type ReactNode, useLayoutEffect, useState } from 'react';
import { type FrameView, fillFrameRows } from '@/lib/shell/frame-rows';
import { cn } from '@/lib/utils';
import './waiting.css';

interface VisibleWait {
  element: Element;
  /** How far its breath has gone, in milliseconds. */
  at: number;
}

/**
 * The wait that is on the screen now, or null. One wait often follows another:
 * the frame of the app, then the shell, then the surface. The next one
 * continues, so the reader sees one wait and not a placeholder that comes and goes.
 */
export function visibleWait(root: ParentNode | undefined = globalThis.document): VisibleWait | null {
  for (const wait of root?.querySelectorAll?.('[data-waiting]') ?? []) {
    if (!isOnScreen(wait) || Number(getComputedStyle(wait).opacity) === 0) continue;
    const breath = wait.firstElementChild?.getAnimations?.()[0]?.currentTime;
    return { element: wait, at: typeof breath === 'number' ? breath : 0 };
  }
  return null;
}

const isOnScreen = (wait: Element) => Boolean(wait.checkVisibility?.());

/**
 * The shape of content that loads. It appears after 300 ms, so a fast answer
 * never flashes a placeholder. `label` is for a screen reader only. `last` names
 * a list whose rows can hold the words of the last visit.
 */
export function Waiting({
  label,
  className,
  last,
  children,
}: {
  label: string;
  className?: string;
  last?: FrameView;
  children: ReactNode;
}) {
  const [before, setBefore] = useState(visibleWait);
  // A wait that is still on the screen now is not the one before this one: it
  // belongs to another place. This one then starts with its own delay.
  useLayoutEffect(() => {
    setBefore((wait) => (wait && isOnScreen(wait.element) ? null : wait));
  }, []);
  return (
    <div
      role="status"
      aria-label={label}
      ref={last ? fillFrameRows : undefined}
      data-frame-rows={last}
      data-waiting={before === null ? '' : 'continued'}
      // The server draws the first wait of a page, and it cannot know this.
      suppressHydrationWarning
      style={
        before === null ? undefined : ({ '--waiting-from': `${-Math.round(before.at)}ms` } as CSSProperties)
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

/** The page script writes in the word, so React must not compare or replace what is in it. */
const WRITTEN_BY_SCRIPT = { __html: '' };

/** The place of one text of the last visit. `fillFrameRows` writes the text. */
function Word({ name, className }: { name: string; className?: string }) {
  return (
    <span
      data-word={name}
      suppressHydrationWarning
      // biome-ignore lint/security/noDangerouslySetInnerHtml: always empty. The script writes plain text.
      dangerouslySetInnerHTML={WRITTEN_BY_SCRIPT}
      className={className}
    />
  );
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
          <div className="waiting__list-head flex h-[34px] items-start border-b border-[var(--color-border)]">
            <WaitingBar className="waiting__bars mt-1.5 h-3.5 w-24" />
            <span className="waiting__words font-display text-[17px] font-medium tracking-tight text-[var(--color-text)]">
              Needs you
            </span>
          </div>
          {rowsOf(6).map(({ key, title }) => (
            <div
              key={key}
              data-frame-row
              suppressHydrationWarning
              className="border-b border-[var(--color-border)]"
            >
              <div className="waiting__row flex min-h-[112px] items-start gap-4 pt-3 @[560px]:min-h-[63px]">
                <WaitingBar className="size-7 shrink-0" />
                <div className="min-w-0 flex-1">
                  <div className="waiting__bars flex flex-col gap-2.5 pt-1">
                    <WaitingBar className="h-2.5 w-28" />
                    <WaitingBar className={cn('h-3', title)} />
                  </div>
                  {/* On a phone the buttons of the row stand below the words. */}
                  <div className="waiting__words -mt-0.5 pb-[60px] text-[13px] leading-[18px] text-[var(--color-text-muted)] @[560px]:pb-2.5 @[560px]:pr-[180px]">
                    <Word
                      name="lead"
                      className="block truncate font-medium text-[color-mix(in_oklab,var(--color-text)_82%,var(--color-content))]"
                    />
                    <Word
                      name="text"
                      className="mt-0.5 line-clamp-2 text-pretty text-[15px] font-medium leading-[21px] tracking-[-0.003em] text-[var(--color-text)]"
                    />
                    <Word name="more" className="mt-0.5 line-clamp-2" />
                  </div>
                </div>
              </div>
            </div>
          ))}
        </div>
        <div className="waiting__late hidden min-w-0 @[860px]/today:block">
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
export function MailRowsWaiting({
  count = 10,
  group = true,
  last,
}: {
  count?: number;
  group?: boolean;
  last?: 'mail';
}) {
  return (
    <Waiting label="Loading mail" last={last}>
      {/* The place of the first date heading. */}
      {group ? <div className="waiting__first-head h-[33px]" /> : null}
      {rowsOf(count).map(({ key, title }) => (
        <div key={key} data-frame-row={last && ''} suppressHydrationWarning>
          {last ? (
            <div className="waiting__head h-[33px] items-center gap-2.5 px-3 font-display text-[12.5px] italic leading-none text-[var(--color-text-muted)]">
              <Word name="head" />
              <span className="h-px flex-1 bg-[var(--color-list-divider)]" />
            </div>
          ) : null}
          <div className="waiting__row relative grid h-14 grid-cols-[32px_minmax(0,1fr)_auto] items-center gap-2.5 px-3 after:absolute after:inset-x-3 after:bottom-0 after:h-px after:bg-[var(--color-list-divider)]">
            <WaitingBar className="size-7 justify-self-center" />
            <div className="min-w-0">
              <div className="waiting__bars flex flex-col gap-2 pl-3">
                <WaitingBar className="h-2.5 w-24" />
                <WaitingBar className={cn('h-2.5', title)} />
              </div>
              {last ? (
                <div className="waiting__words text-[12.5px] leading-tight text-[var(--color-text)]">
                  <span className="flex items-center gap-1.5 text-[13.5px] leading-normal">
                    <span className="waiting__dot size-1.5 shrink-0 rounded-full" />
                    <Word name="lead" className="truncate font-display" />
                  </span>
                  <span className="mt-0.5 block truncate pl-3">
                    <Word name="text" />
                    <Word name="more" className="waiting__preview text-[var(--color-text-muted)]" />
                  </span>
                </div>
              ) : null}
            </div>
            <div>
              <WaitingBar className="waiting__bars h-2 w-10" />
              {last ? (
                <span className="waiting__words text-[11px] tabular-nums text-[var(--color-text-muted)]">
                  <Word name="side" />
                </span>
              ) : null}
            </div>
          </div>
        </div>
      ))}
    </Waiting>
  );
}

/** Mail before its code: the place of the toolbar, then the rows. */
export function MailWaiting() {
  return (
    <div className="h-full overflow-hidden pt-[105px]">
      <MailRowsWaiting last="mail" />
    </div>
  );
}

/** The week: the toolbar, the calendars, the days, and the hours from the working day. */
export function CalendarWaiting() {
  return (
    <Waiting label="Loading the calendar" className="h-full overflow-hidden">
      <div className="flex h-full flex-col [&>div]:border-[var(--color-border)]">
        <div className="flex h-[93px] shrink-0 flex-col gap-2.5 border-b px-5 pt-4 md:h-[57px]">
          <WaitingBar className="h-3 w-36" />
          <WaitingBar className="h-2 w-24" />
        </div>
        <div className="flex h-[41px] shrink-0 items-center border-b px-5">
          <WaitingBar className="h-2.5 w-20" />
        </div>
        <div className="grid h-[47px] shrink-0 grid-cols-7 place-items-center border-b pl-[72px] md:h-[41px]">
          {['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'].map((day) => (
            <WaitingBar key={day} className="h-2.5 w-1/3" />
          ))}
        </div>
        <div className="waiting__hours flex-1" />
      </div>
    </Waiting>
  );
}

/** A page with a title and a list: Tasks, Files, Agents, and the rest. */
export function PageWaiting() {
  return (
    <Waiting label="Loading the page" className="h-full overflow-hidden">
      <div className="px-6 pt-7">
        <WaitingBar className="h-4 w-40" />
        <div className="mt-6">
          {rowsOf(6).map(({ key, title }) => (
            <div
              key={key}
              className="flex h-16 flex-col justify-center gap-2.5 border-b border-[var(--color-border)]"
            >
              <WaitingBar className={cn('h-3', title)} />
              <WaitingBar className="h-2.5 w-28" />
            </div>
          ))}
        </div>
      </div>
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
