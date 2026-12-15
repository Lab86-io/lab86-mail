'use client';

import { TrialDaysLeftNote } from '@/components/billing/TrialNote';
import { TodayNeedsYouLayer } from '@/components/needs-you/TodayNeedsYou';
import { DailyReport } from '@/components/report/DailyReport';

// The latest edition shares one list under the original masthead.
// DailyReport still owns the artwork, history and refresh controls.
export function Today() {
  return (
    <div className="flex h-full min-h-0 flex-col">
      <TrialDaysLeftNote className="shrink-0 px-5 pt-3 text-center" />
      <div className="min-h-0 flex-1">
        <TodayNeedsYouLayer>
          <DailyReport />
        </TodayNeedsYouLayer>
      </div>
    </div>
  );
}
