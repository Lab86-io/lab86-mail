import { afterEach, expect, spyOn, test } from 'bun:test';
import * as convexReact from 'convex/react';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { ActivitySurface } from '../components/albatross/ActivitySurface';

const restores: Array<() => void> = [];
afterEach(() => {
  for (const restore of restores.splice(0)) restore();
});

/** The page that the user sees for these saved rows: each paragraph, and all the text. */
function page(...rows: Array<Record<string, unknown>>) {
  const auth = spyOn(convexReact, 'useConvexAuth').mockReturnValue({
    isLoading: false,
    isAuthenticated: true,
    isRefreshing: false,
  });
  const query = spyOn(convexReact, 'useQuery').mockReturnValue(rows as never);
  restores.push(
    () => auth.mockRestore(),
    () => query.mockRestore(),
  );
  const html = renderToStaticMarkup(createElement(ActivitySurface));
  const words = (markup: string) => markup.replace(/<[^>]+>/g, '');
  return {
    text: words(html),
    lines: [...html.matchAll(/<p\b[^>]*>(.*?)<\/p>/g)].map((match) => words(match[1])),
  };
}

const at = (hour: number, minute: number) => new Date(2026, 10, 3, hour, minute).getTime();
const saved = (row: Record<string, unknown>) => ({
  _id: 'op-1',
  agent: 'user',
  tool: 'calendar_update_event',
  status: 'applied',
  createdAt: at(15, 5),
  // The query gives the full database row. These values are not words for a person.
  target: { kind: 'calendarEvent', id: 'evt-internal', accountId: 'acct-internal' },
  accountId: 'acct-internal',
  ...row,
});

test('an activity row says who acted and when, and no internal value', () => {
  const { lines, text } = page(
    saved({ summary: 'Moved the site walk' }),
    saved({ _id: 'op-2', agent: 'ai', summary: 'Drafted a reply', createdAt: at(9, 30) }),
  );
  expect(lines).toEqual(['Moved the site walk', 'You, 3:05 PM', 'Drafted a reply', 'Albatross, 9:30 AM']);
  expect(text).toContain('Tuesday, November 3');
  for (const hidden of ['acct-internal', 'evt-internal', 'calendar_update_event', '·'])
    expect(text).not.toContain(hidden);
});

test('a failed undo stays visible with its reason', () => {
  const failed = saved({
    agent: 'ai',
    summary: 'Declined the site walk',
    status: 'undo_failed',
    error: 'The event is gone.',
    inverse: { kind: 'calendar.restore_event' },
  });
  const { lines, text } = page(failed);
  expect(lines).toEqual([
    'Declined the site walk',
    'Albatross, 3:05 PM',
    'Could not be undone. The event is gone.',
  ]);
  // The Undo already ran, so the row does not offer it again.
  expect(text).not.toMatch(/Undo\b/);
  expect(page({ ...failed, error: undefined }).lines.at(-1)).toBe('Could not be undone');
});
