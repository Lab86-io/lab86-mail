import { expect, test } from 'bun:test';
import { primarySurfaces, railSurfaces } from '../lib/shell/rail-surfaces';

test('Home, Inbox and Ask stay primary across account settings', () => {
  expect(primarySurfaces.map((s) => s.label)).toEqual(['Home', 'Inbox', 'Ask']);
  expect(primarySurfaces.map((s) => s.view)).toEqual(['today', 'mail', 'chat']);
});

test('the board shows in the rail only when the Settings switch is on', () => {
  expect(railSurfaces({ boardEnabled: false }).map((s) => s.view)).toEqual([
    'albatrosses',
    'agents',
    'calendar',
    'files',
  ]);
  const on = railSurfaces({ boardEnabled: true });
  expect(on.at(-1)).toEqual({ view: 'tasks', label: 'Board' });
  expect(on).toHaveLength(5);
});
