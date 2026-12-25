import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The evaluation of the picks of Home (docs/recommendations.md), with the
// recorded classifier answers. It runs as its own process: it moves the clock
// of the process to each morning. A lower score fails, and so does a due time
// or a quote that the source does not hold.

// The due times that the sets do not state. Each one was read against its
// source: "before the 4pm cut" of November 18, "by Wednesday afternoon (Dec 9)".
const READ_DUES = [
  'hold-a-granola-sync 2026-11-24T23:59',
  'hold-a-launch-slack 2026-11-17T11:00',
  'hold-b-slack-pr 2026-11-18T16:00',
  'hold-c-contract-slack 2026-11-20T15:00',
  'new-b-waiting 2026-12-07T23:59',
  'new-c-ev-chi 2026-12-10T09:00',
  'new-c-waiting 2026-12-09T23:59',
  'new-d-move-drive 2026-12-14T15:00',
  'thu-roster 2026-11-13T23:59',
  'wed-dates-jira 2026-11-12T23:59',
];

test('the picks of Home keep their score, and each fact is in its source', async () => {
  const out = join(mkdtempSync(join(tmpdir(), 'brief-eval-')), 'report.json');
  const run = Bun.spawn([process.execPath, 'scripts/eval-brief.ts', '--quiet', '--json', out], {
    cwd: join(import.meta.dir, '..'),
    stdout: 'pipe',
    stderr: 'pipe',
  });
  const [code, errors] = await Promise.all([run.exited, new Response(run.stderr).text()]);
  expect(`${code} ${errors.trim()}`).toBe('0 ');
  const report = JSON.parse(readFileSync(out, 'utf8'));
  for (const [set, least] of Object.entries({ written: 97, second: 93, third: 93 })) {
    expect(report[set].score).toBeGreaterThanOrEqual(least);
    expect(report[set].worlds.flatMap((world: { ungrounded: string[] }) => world.ungrounded)).toEqual([]);
  }
  const worlds = Object.values(report).flatMap((set: any) => set.worlds as Array<{ unstatedDues: string[] }>);
  expect(worlds.flatMap((world) => world.unstatedDues).sort()).toEqual(READ_DUES);
}, 90_000);
