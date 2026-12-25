import { describe, expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { renderToStaticMarkup as renderMarkup } from 'react-dom/server';
import { act, create } from 'react-test-renderer';
import { CalendarProvider } from '../components/calendar/engine/calendar-context';
import { CalendarHeader } from '../components/calendar/engine/calendar-header';
import { DndProvider } from '../components/calendar/engine/dnd-context';
import { isPendingEvent } from '../components/calendar/engine/helpers';
import type { IEvent } from '../components/calendar/engine/interfaces';
import { SyncStatus } from '../components/calendar/SyncStatus';
import {
  PULL_MAX_OFFSET_PX,
  PULL_THRESHOLD_PX,
  pullOffset,
  scrolledBetween,
  usePullToResync,
} from '../components/calendar/usePullToResync';
import { TooltipProvider } from '../components/ui/tooltip';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const repoRoot = join(import.meta.dir, '..');
const read = (relative: string) => readFileSync(join(repoRoot, relative), 'utf8');
const renderToStaticMarkup = (node: React.ReactNode) =>
  renderMarkup(<TooltipProvider>{node}</TooltipProvider>);
const NOW = 1_800_000_000_000;

describe('SyncStatus', () => {
  test('a healthy calendar shows no status, only a way to refresh', () => {
    const html = renderToStaticMarkup(
      <TooltipProvider>
        <SyncStatus
          lastSyncedAt={NOW - 4 * 60_000}
          syncing={false}
          error={null}
          nowMs={NOW}
          onResync={() => {}}
        />
      </TooltipProvider>,
    );
    expect(html).toContain('<button');
    expect(html).toContain('data-sync-status');
    expect(html).toContain('data-state="idle"');
    expect(html).toContain('aria-label="Check for new events"');
    expect(html).not.toContain('Synced');
    expect(html).not.toContain('lucide-check');
  });

  test('a calendar that stopped a day ago says so in words', () => {
    const html = renderToStaticMarkup(
      <SyncStatus
        lastSyncedAt={NOW - 49 * 60 * 60_000}
        syncing={false}
        error={null}
        nowMs={NOW}
        onResync={() => {}}
      />,
    );
    expect(html).toContain('data-state="stopped"');
    expect(html).toContain('<span>No update for 2 days. Try again.</span>');
    expect(html).toContain('--color-danger');
    // The words say it: no icon goes before the text of a button.
    expect(html).not.toContain('<svg');
  });

  test('syncing, failed, and limited states', () => {
    expect(
      renderToStaticMarkup(
        <SyncStatus lastSyncedAt={NOW} syncing error={null} nowMs={NOW} onResync={() => {}} />,
      ),
    ).toContain('data-state="syncing"');
    const failed = renderToStaticMarkup(
      <TooltipProvider>
        <SyncStatus
          lastSyncedAt={NOW}
          syncing={false}
          error={{ kind: 'failed' }}
          nowMs={NOW}
          onResync={() => {}}
        />
      </TooltipProvider>,
    );
    expect(failed).toContain('data-state="failed"');
    expect(failed).toContain('Your calendars did not update. Try again.');
    expect(failed).toContain('--color-danger');
    const limited = renderToStaticMarkup(
      <TooltipProvider>
        <SyncStatus
          lastSyncedAt={NOW}
          syncing={false}
          error={{ kind: 'limited', retryAt: NOW + 120_000 }}
          nowMs={NOW}
          onResync={() => {}}
        />
      </TooltipProvider>,
    );
    expect(limited).toContain('data-state="limited"');
    expect(limited).toContain('Too many tries. Try again in 2 minutes.');
  });

  test('a pending request uses the spinner and disables another request', () => {
    const html = renderToStaticMarkup(
      <SyncStatus lastSyncedAt={NOW} syncing={false} busy error={null} nowMs={NOW} onResync={() => {}} />,
    );
    expect(html).toContain('aria-disabled="true"');
    expect(html).toContain('data-state="syncing"');
    expect(html).toContain('lucide-loader-circle');
  });
  test('before the first read the control only offers a refresh', () => {
    const html = renderToStaticMarkup(
      <SyncStatus lastSyncedAt={null} syncing={false} error={null} nowMs={NOW} onResync={() => {}} />,
    );
    expect(html).toContain('Check for new events');
  });
});

describe('usePullToResync', () => {
  test('offset uses resistance and a cap', () => {
    expect(pullOffset(0)).toBe(0);
    expect(pullOffset(-20)).toBe(0);
    expect(pullOffset(50)).toBe(20);
    expect(pullOffset(1_000)).toBe(PULL_MAX_OFFSET_PX);
  });

  test('scrolledBetween walks up to the container', () => {
    const container = { scrollTop: 0, parentElement: null } as unknown as Element;
    const list = { scrollTop: 12, parentElement: container } as unknown as Element;
    const leaf = { scrollTop: 0, parentElement: list } as unknown as Element;
    expect(scrolledBetween(leaf, container)).toBe(true);
    expect(scrolledBetween({ scrollTop: 0, parentElement: container } as any, container)).toBe(false);
    expect(scrolledBetween(null, container)).toBe(false);
  });

  test('a pull past the threshold posts once and springs back', async () => {
    let pulls = 0;
    let latest: ReturnType<typeof usePullToResync> | null = null;
    function Probe() {
      latest = usePullToResync({ onPull: () => pulls++ });
      return <div />;
    }
    await act(async () => {
      create(<Probe />);
    });
    const container = { scrollTop: 0, parentElement: null };
    const touch = (clientY: number) =>
      ({ touches: [{ clientY }], target: container, currentTarget: container }) as any;
    await act(async () => latest!.handlers.onTouchStart(touch(100)));
    await act(async () => latest!.handlers.onTouchMove(touch(100 + PULL_THRESHOLD_PX / 2)));
    expect(latest!.offset).toBe(pullOffset(PULL_THRESHOLD_PX / 2));
    expect(latest!.pulling).toBe(true);
    expect(latest!.style.transition).toBe('none');
    await act(async () => latest!.handlers.onTouchEnd());
    expect(pulls).toBe(0);
    expect(latest!.offset).toBe(0);
    expect(latest!.style.transition).toContain('300ms');

    await act(async () => latest!.handlers.onTouchStart(touch(100)));
    await act(async () => latest!.handlers.onTouchMove(touch(100 + PULL_THRESHOLD_PX)));
    expect(latest!.style.transform).toBe(`translateY(${pullOffset(PULL_THRESHOLD_PX)}px)`);
    await act(async () => latest!.handlers.onTouchEnd());
    expect(pulls).toBe(1);
    expect(latest!.offset).toBe(0);
  });

  test('a scrolled inner list does not start a pull', async () => {
    let pulls = 0;
    let latest: ReturnType<typeof usePullToResync> | null = null;
    function Probe() {
      latest = usePullToResync({ onPull: () => pulls++ });
      return <div />;
    }
    await act(async () => {
      create(<Probe />);
    });
    const container = { scrollTop: 0, parentElement: null };
    const list = { scrollTop: 40, parentElement: container };
    const touch = (clientY: number) =>
      ({ touches: [{ clientY }], target: list, currentTarget: container }) as any;
    await act(async () => latest!.handlers.onTouchStart(touch(100)));
    await act(async () => latest!.handlers.onTouchMove(touch(300)));
    expect(latest!.offset).toBe(0);
    await act(async () => latest!.handlers.onTouchEnd());
    expect(pulls).toBe(0);
  });
});

function withCalendar(node: React.ReactNode, events: IEvent[] = []) {
  return (
    <CalendarProvider users={[{ id: 'cal', name: 'Work', picturePath: null }]} events={events} view="week">
      <DndProvider>{node}</DndProvider>
    </CalendarProvider>
  );
}

describe('pending events', () => {
  test('a mirror row flagged by the surface, or a local event, is pending', () => {
    expect(isPendingEvent({ id: 'evt_1', pending: true })).toBe(true);
    expect(isPendingEvent({ id: 'local_1' })).toBe(true);
    expect(isPendingEvent({ id: 'evt_1' })).toBe(false);
    expect(isPendingEvent({ id: 'evt_1', pending: false })).toBe(false);
  });

  test('the block and the month badge wear a dashed border while pending, with no hatch', () => {
    const block = read('components/calendar/engine/event-block.tsx');
    expect(block).toContain('const pending = isPendingEvent(event);');
    expect(block).toContain("data-pending={pending ? 'true' : undefined}");
    expect(block).toContain("...(tentative || pending ? { borderStyle: 'dashed' } : {})");
    expect(block).toContain('{tentative ? (');
    expect(block).toContain('transition-colors duration-150');
    const badge = read('components/calendar/engine/month-event-badge.tsx');
    expect(badge).toContain('const pending = isPendingEvent(event);');
    expect(badge).toContain("...(pending ? { borderStyle: 'dashed' } : {})");
    expect(badge).toContain('transition-colors duration-150');
  });
});

describe('CalendarSurface wiring', () => {
  test('the header contains date controls and the controls the surface gives it', () => {
    const html = renderToStaticMarkup(
      withCalendar(<CalendarHeader controls={<button type="button">Calendars</button>} />),
    );
    expect(html).toContain('data-calendar-date-controls');
    expect(html).toContain('>Calendars</button>');
    // The number of events in a week decides nothing.
    expect(html).not.toMatch(/\d+ events/);
  });

  test('the surface posts view_open through the hook, wires pull and the sentence, and drops the pulse strip', () => {
    const source = read('components/calendar/CalendarSurface.tsx');
    expect(source).toContain('useCalendarResync({');
    expect(source).toContain("sync.resync('pull')");
    expect(source).toContain("sync.resync('manual_http')");
    expect(source).not.toContain('<SyncLine');
    expect(source).toContain('<CalendarList calendars={calendars} colorByCalendar={colorByCalendar} />');
    expect(source).toContain('{syncStatus}');
    expect(source).toContain('{...pull.handlers}');
    expect(source).toContain('pending: isPendingEventRow(row, syncedAt)');
    expect(source).not.toContain('animate-pulse');
    expect(source).not.toContain('LapsePrompt');
    expect(source).not.toContain('calendar_list_calendars');
    expect(source).not.toContain('eventsSynced');
  });
});
