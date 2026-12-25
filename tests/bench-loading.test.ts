import { afterEach, expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { step } from '../scripts/bench-loading.mjs';

const originalWindow = Object.getOwnPropertyDescriptor(globalThis, 'window');
afterEach(() => {
  if (originalWindow) Object.defineProperty(globalThis, 'window', originalWindow);
  else delete (globalThis as any).window;
});

/** An invented page. `seen` holds the texts that it shows, and `late` arrives while the page settles. */
function session(seen: Record<string, number>, late: Record<string, number> = {}) {
  const bench = { seen, shift: 0 };
  Object.defineProperty(globalThis, 'window', { configurable: true, value: { __bench: bench } });
  return {
    name: 'desktop',
    requests: new Map(),
    page: {
      waitForFunction: async (ready: (names: string[]) => boolean, names: string[]) => {
        if (!ready(names)) throw new Error('The limit passed.');
      },
      waitForTimeout: async () => {
        Object.assign(bench.seen, late);
        bench.shift = 0.1234;
      },
      evaluate: async (read: () => unknown) => read(),
    },
  };
}

test('a text that arrives after the measurement stays not seen', async () => {
  const row = await step(session({ inbox: 412.4 }, { inboxWords: 6_300 }), 'inbox', async () => {}, [
    'inbox',
    'inboxWords',
  ]);
  expect(row).toMatchObject({ inbox: 412, inboxWords: null });
});

test('the settle time still counts for a layout shift and for a false sentence', async () => {
  const row = await step(session({ inbox: 412 }, { falseEmpty: 700.2 }), 'inbox', async () => {}, ['inbox']);
  expect(row).toMatchObject({ inbox: 412, falseEmpty: 700, layoutShift: 0.123 });
});

test('the benchmark runs the build script of the package with its own public values', () => {
  const folder = mkdtempSync(join(tmpdir(), 'bench-build-'));
  try {
    const build = 'echo "built for $NEXT_PUBLIC_CONVEX_URL"; exit 3';
    writeFileSync(join(folder, 'package.json'), JSON.stringify({ name: 'invented', scripts: { build } }));
    const run = Bun.spawnSync(
      [process.execPath, join(import.meta.dir, '../scripts/bench-loading.mjs'), 'build'],
      { cwd: folder, env: { ...process.env, BENCH_PORT: '18999' } },
    );
    expect(run.stdout.toString()).toContain('built for http://localhost:18999');
    // A build that fails fails the command.
    expect(run.exitCode).toBe(3);
  } finally {
    rmSync(folder, { recursive: true, force: true });
  }
});
