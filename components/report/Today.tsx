'use client';

import { AgentReviewLink } from '@/components/agents/AgentReviewLink';
import { TrialDaysLeftNote } from '@/components/billing/TrialNote';
import { TodayNeedsYouLayer } from '@/components/needs-you/TodayNeedsYou';
import { DailyReport } from '@/components/report/DailyReport';

/**
 * Today is the full Daily Brief. DailyReport already owns the complete
 * masthead, edition history, write/refresh actions, loading/error states, and
 * legacy-artifact rendering, so this route does not put a dashboard in front
 * of the document or create a second version of those flows. The trial note and pending agent decisions appear above it when needed. The Needs you
 * layer gives the brief canvas the live list for under the masthead
 * (components/needs-you/TodayNeedsYou.tsx); a user outside the flag sees no
 * change.
 */
export function Today() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TrialDaysLeftNote className="shrink-0 px-5 pt-3 text-center" />
      <AgentReviewLink />
      <div className="min-h-0 flex-1">
        <TodayNeedsYouLayer>
          <DailyReport />
        </TodayNeedsYouLayer>
      </div>
    </div>
  );
}
