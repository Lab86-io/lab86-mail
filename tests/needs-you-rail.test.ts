import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { railNeedsYouBadge } from '../components/needs-you/RailNeedsYouRow';

test('the rail row says what needs the user now, else how many are open, else nothing', () => {
  expect(railNeedsYouBadge({ now: 2, open: 10 })).toEqual({ text: '2 now', now: true });
  expect(railNeedsYouBadge({ now: 0, open: 10 })).toEqual({ text: '10 open', now: false });
  expect(railNeedsYouBadge({ now: 0, open: 0 })).toBeNull();
});

test('the secondary tools still link to Needs you after the three main destinations', () => {
  const rail = readFileSync('components/shell/Rail.tsx', 'utf8');
  const row = rail.indexOf('<RailNeedsYouRow');
  const tools = rail.indexOf('hidden={!showTools}');
  expect(rail.indexOf('{primarySurfaces.map(')).toBeGreaterThan(-1);
  expect(tools).toBeGreaterThan(rail.indexOf('{primarySurfaces.map('));
  expect(row).toBeGreaterThan(tools);
  expect(rail.slice(row)).toContain("setPrimaryView('notifications')");
});

test('no caller of the notifications hook reads the current move or keeps its timer', () => {
  for (const file of [
    'components/needs-you/RailNeedsYouRow.tsx',
    'components/shell/NotificationCenter.tsx',
    'components/needs-you/NeedsYouArrivals.tsx',
  ])
    expect(readFileSync(file, 'utf8')).toContain('useNeedsYou({ execution: false })');
  expect(readFileSync('components/needs-you/useNeedsYou.ts', 'utf8')).toContain('useNotifications(options)');
  const hook = readFileSync('components/notifications/useNotifications.ts', 'utf8');
  expect(hook).not.toContain('executionSnapshot');
  expect(hook).not.toContain('setInterval');
});
