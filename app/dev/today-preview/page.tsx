'use client';

import { notFound, useSearchParams } from 'next/navigation';
import { useMemo, useState } from 'react';
import { TodayLive } from '@/components/needs-you/TodayNeedsYou';
import { TodayWorthKnowing } from '@/components/needs-you/WorthKnowing';
import type { NotificationItem } from '@/components/notifications/model';
import { BriefCanvas } from '@/components/report/brief-canvas/BriefCanvas';
import { BriefLiveLayer } from '@/components/report/live-layer';
import { QueryProvider } from '@/components/shell/QueryProvider';
import { useApplyThemeExtras } from '@/components/shell/ThemePanel';
import { type ObligationView, UNDO_WINDOW_MS } from '@/lib/obligations/contract';
import { NEEDS_YOU_FIXTURE_NOW, NEEDS_YOU_FIXTURE_TIMEZONE } from '@/lib/obligations/fixtures';
import {
  TODAY_PREVIEW_EVENTS,
  TODAY_PREVIEW_ITEMS,
  TODAY_PREVIEW_WORTH,
} from '@/lib/obligations/today-fixtures';
import { letterBriefDocumentFixture } from '@/lib/shared/brief-document-fixtures';

/* Dev-only harness: the live Today page over invented data, through the real
 * components. Query switches:
 *   ?at=16        the hour of the clock (the default is 11:05 AM)
 *   ?state=clear  nothing needs the user
 *   ?state=quiet  an empty calendar
 *   ?state=fails  every action fails
 * An action changes the page only until the next load.
 * Not linked from anywhere; 404s outside development. */
export default function TodayPreviewPage() {
  if (process.env.NODE_ENV === 'production') notFound();
  return (
    <QueryProvider clerkEnabled={false}>
      <Inner />
    </QueryProvider>
  );
}

function Inner() {
  useApplyThemeExtras();
  const params = useSearchParams();
  const hour = Number(params.get('at'));
  const state = params.get('state');
  const now =
    Number.isFinite(hour) && hour > 0
      ? NEEDS_YOU_FIXTURE_NOW + (hour - 11) * 3_600_000
      : NEEDS_YOU_FIXTURE_NOW;
  const [changed, setChanged] = useState<Record<string, ObligationView>>({});
  const items = useMemo(
    () => (state === 'clear' ? [] : TODAY_PREVIEW_ITEMS.map((item) => changed[item.id] ?? item)),
    [changed, state],
  );
  const events = state === 'quiet' ? [] : TODAY_PREVIEW_EVENTS;
  const live = useMemo(
    () => ({
      hideNeedsYou: true,
      replacesDocument: true,
      node: (
        <TodayLive
          items={items}
          extras={[] as NotificationItem[]}
          homeActions={
            state === 'clear'
              ? []
              : [
                  {
                    id: 'decision:pricing',
                    kind: 'decision',
                    title: 'Revised estimate for Denver',
                    detail: 'Morgan can hold the lower rate until Friday.',
                    verb: 'Review reply',
                    open: () => {},
                    act: () => {},
                  },
                  {
                    id: 'handoff:renewal',
                    kind: 'handoff',
                    title: 'Renewal options',
                    detail: 'Two quotes compared. One fee is still unconfirmed.',
                    verb: 'Open comparison',
                    open: () => {},
                    act: () => {},
                  },
                ]
          }
          timezone={NEEDS_YOU_FIXTURE_TIMEZONE}
          now={now}
          events={events}
          post={async (obligation, action) => {
            if (state === 'fails') throw new Error('The preview does not save.');
            const original = TODAY_PREVIEW_ITEMS.find((item) => item.id === obligation.id) ?? obligation;
            const updatedAt = now + 1;
            const next: ObligationView =
              action.action === 'undo'
                ? { ...original, updatedAt }
                : action.action === 'later'
                  ? { ...obligation, state: 'snoozed', snoozedUntil: action.until, updatedAt }
                  : {
                      ...obligation,
                      state: 'done',
                      closeReason: action.action === 'not_mine' ? 'not_mine' : 'user_done',
                      closedAt: now,
                      updatedAt,
                    };
            setChanged((current) => ({ ...current, [obligation.id]: next }));
            return { obligation: next, undoUntil: now + UNDO_WINDOW_MS };
          }}
          onOpenCalendar={() => undefined}
          loadDraft={async () => {
            throw new Error('The preview has no drafts.');
          }}
          sendReply={async () => {
            throw new Error('The preview does not send.');
          }}
          startAlbatross={async () => {
            throw new Error('The preview does not start work.');
          }}
          onOpenItem={() => undefined}
          onOpenWork={() => undefined}
          onAlbatrossAction={() => undefined}
        />
      ),
    }),
    [items, events, now, state],
  );
  return (
    <div className="h-screen bg-[var(--color-content)]">
      <TodayWorthKnowing.Provider value={TODAY_PREVIEW_WORTH}>
        <BriefLiveLayer.Provider value={live}>
          <BriefCanvas
            value={{ ...letterBriefDocumentFixture, generatedAt: now, timezone: NEEDS_YOU_FIXTURE_TIMEZONE }}
            liveSections
            masthead
          />
        </BriefLiveLayer.Provider>
      </TodayWorthKnowing.Provider>
    </div>
  );
}
