import { afterEach, expect, test } from 'bun:test';
import { act, create } from 'react-test-renderer';
import { CalendarProvider, useCalendar } from '../components/calendar/engine/calendar-context';
import type { TCalendarView } from '../components/calendar/engine/types';

(globalThis as any).IS_REACT_ACT_ENVIRONMENT = true;

const realWindow = (globalThis as any).window;
afterEach(() => {
  if (realWindow === undefined) delete (globalThis as any).window;
  else (globalThis as any).window = realWindow;
});

/** The view that the calendar opens with, and what a choice then stores. */
function openCalendar({ width, stored, pick }: { width: number; stored?: object; pick?: TCalendarView }) {
  const disk = new Map<string, string>(stored ? [['calendar-settings-v2', JSON.stringify(stored)]] : []);
  (globalThis as any).window = {
    localStorage: {
      getItem: (key: string) => disk.get(key) ?? null,
      setItem: (key: string, value: string) => void disk.set(key, value),
    },
    matchMedia: () => ({ matches: width <= 767 }),
  };
  let calendar: ReturnType<typeof useCalendar> | null = null;
  function Probe() {
    calendar = useCalendar();
    return null;
  }
  act(() => {
    create(
      <CalendarProvider users={[]} events={[]} view="week">
        <Probe />
      </CalendarProvider>,
    );
  });
  const current = () => calendar as unknown as ReturnType<typeof useCalendar>;
  const first = current().view;
  if (pick) act(() => current().setView(pick));
  return { first, view: current().view, disk: JSON.parse(disk.get('calendar-settings-v2') ?? 'null') };
}

test('a phone opens on the day, where a title has room', () => {
  expect(openCalendar({ width: 390 }).first).toBe('day');
});

test('a wide window opens on the week', () => {
  expect(openCalendar({ width: 1440 }).first).toBe('week');
});

test('a phone keeps the week for a person who picked it', () => {
  const picked = openCalendar({ width: 390, pick: 'week' });
  expect(picked.view).toBe('week');
  expect(openCalendar({ width: 390, stored: picked.disk }).first).toBe('week');
});
