import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import path from 'node:path';

const source = readFileSync(path.join(process.cwd(), 'components/albatross/ActivitySurface.tsx'), 'utf8');

test('an activity row says who acted and when, and no internal value', () => {
  expect(source).toContain('{whoActed(row)}, <span');
  expect(source).toContain('timeActed(row.createdAt)');
  // The account id is a database value. The day header already gives the date.
  expect(source).not.toContain('accountId');
  expect(source).not.toContain(' · ');
});

test('a failed undo stays visible with its reason', () => {
  expect(source).toContain("undo_failed: 'Could not be undone'");
  expect(source).toContain('row.error ?');
});
