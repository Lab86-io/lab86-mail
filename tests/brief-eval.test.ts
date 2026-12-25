import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// The evaluation of the picks of Home (docs/recommendations.md), with the
// recorded classifier answers. It runs as its own process: it moves the clock
// of the process to each morning. A lower score fails, and so does a due time
// or a quote that the source does not hold.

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
}, 90_000);
