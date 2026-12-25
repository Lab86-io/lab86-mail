'use client';

import { HomeListShape, Waiting, WaitingBar } from '@/components/loading-ui/waiting';
import { BRIEF_LETTER_MEASURE_PX } from '@/lib/brief/letter';
import './brief-canvas/brief-layout.css';

const SKELETON_ROW_KEYS = ['answer-1', 'answer-2', 'today-1', 'today-2', 'know-1', 'know-2', 'know-3'];

/* The loading shape of the letter: one lede block and a few rows in the same
 * measure the letter uses, so nothing moves when the text lands. With the
 * masthead it is the shape of Home: the painting box, its credit line, and the
 * list with the schedule beside it. */
export function BriefSkeleton({ rows = 3, masthead = false }: { rows?: number; masthead?: boolean }) {
  if (masthead) return <HomeSkeleton />;
  return (
    <Waiting label="Loading the brief" className="w-full">
      <div data-brief-skeleton className="mx-auto w-full py-2" style={{ maxWidth: BRIEF_LETTER_MEASURE_PX }}>
        <div className="space-y-3">
          <WaitingBar className="h-5 w-full" />
          <WaitingBar className="h-5 w-11/12" />
          <WaitingBar className="h-5 w-3/4" />
        </div>
        <div className="flex justify-center py-5">
          <span className="h-px w-10 bg-[var(--color-border)]" />
        </div>
        <WaitingBar className="h-3 w-14" />
        <div className="mt-2 divide-y divide-[var(--color-border)]">
          {SKELETON_ROW_KEYS.slice(0, Math.max(1, rows)).map((key) => (
            <div key={key} className="flex gap-3 py-3">
              <WaitingBar className="size-7 shrink-0" />
              <div className="min-w-0 flex-1 space-y-2.5 pt-1">
                <WaitingBar className="h-3 w-1/3" />
                <WaitingBar className="h-3 w-2/3" />
                <WaitingBar className="h-2.5 w-5/6" />
              </div>
            </div>
          ))}
        </div>
      </div>
    </Waiting>
  );
}

function HomeSkeleton() {
  return (
    <Waiting label="Loading Home" className="h-full w-full" last="today">
      <div
        data-brief-skeleton
        className="@container/brief-canvas brief-canvas brief-canvas--live h-full overflow-hidden bg-[var(--color-content)]"
      >
        <div className="waiting__late brief-masthead brief-masthead--canvas">
          {/* The painting and its moulding, which stands outside the box. */}
          <div className="h-[220px] bg-[var(--color-bg-muted)] shadow-[0_0_0_var(--frame-w)_var(--color-bg-muted)] @[680px]:h-[284px]" />
          {/* The credit takes one line on a wide page and four on a phone. */}
          <div className="mt-[calc(var(--frame-w)+16px)] flex h-[60px] flex-col gap-2 @[680px]:h-2.5">
            <WaitingBar className="h-2.5 w-4/5 shrink-0 @[680px]:w-2/5" />
            <WaitingBar className="h-2.5 w-1/2 shrink-0 @[680px]:hidden" />
          </div>
        </div>
        <div className="daily-brief-layout mt-3">
          <HomeListShape />
        </div>
      </div>
    </Waiting>
  );
}
