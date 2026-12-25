'use client';

import { createContext } from 'react';
import { ItemActions } from '@/components/item-actions/ItemActions';
import type { ItemSubject } from '@/lib/item-actions/contract';
import type { ItemActionDeps } from '@/lib/item-actions/run';
import type { DailyReportWorthKnowing } from '@/lib/shared/types';

/**
 * The facts of the current edition. The live page mounts above the report, so
 * the report gives them through this context at the place the page renders.
 */
export const TodayWorthKnowing = createContext<readonly DailyReportWorthKnowing[] | undefined>(undefined);

/** A fact as an item: the user can ask about it, or make a task of it. */
export function factSubject(fact: DailyReportWorthKnowing): ItemSubject {
  return { kind: 'fact', id: fact.title, title: `${fact.title} ${fact.line}`.trim() };
}

/** At most two short facts from the morning. Most days can have none, and then this takes no space. */
export function WorthKnowing({
  items,
  now = Date.now(),
  timezone,
  deps,
}: {
  items: readonly DailyReportWorthKnowing[] | undefined;
  now?: number;
  timezone?: string;
  /** The app behind the actions. The tests give their own. */
  deps?: ItemActionDeps;
}) {
  const shown = (items ?? []).slice(0, 2);
  if (!shown.length) return null;
  return (
    <details data-today-worth-knowing aria-label="Worth knowing" className="min-w-0">
      <summary className="cursor-pointer border-b border-[var(--color-border)] py-2 text-[13px] font-medium text-[var(--color-text-muted)] hover:text-[var(--color-text)]">
        Worth knowing <span className="font-normal tabular-nums">{shown.length}</span>
      </summary>
      <ul>
        {shown.map((item) => (
          <li key={item.title} className="pt-3.5 text-[14px] leading-[21px] text-[var(--color-text-muted)]">
            <span className="font-medium text-[var(--color-text)]">{item.title}</span> {item.line}
            <ItemActions
              item={factSubject(item)}
              now={now}
              timezone={timezone}
              deps={deps}
              className="mt-1.5 flex"
            />
          </li>
        ))}
      </ul>
    </details>
  );
}
