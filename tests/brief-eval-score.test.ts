import { afterEach, describe, expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import type { ObligationView } from '../lib/obligations/contract';
import { AnswerBook } from './evals/brief/answers';
import type { WorldReading } from './evals/brief/harness';
import { scoreWorld, totalScore } from './evals/brief/score';
import { messageTexts, writtenText } from './evals/brief/texts';
import type { EvalExpectation, EvalItem } from './evals/brief/types';

// The rules of the evaluation itself, on invented readings of Home.

const NOW = Date.parse('2026-11-10T14:00:00Z');

function evalItem(id: string, expect: EvalExpectation): EvalItem {
  const source = { type: 'mail' as const, subject: id, messages: [] };
  return { id, about: id, source, expect: { due: null, ...expect } };
}

/** One open row of the ledger. `related` are the rows that it answers for. */
function row(id: string, rank: number, place: 'home' | 'list' = 'home', related: string[] = []) {
  return {
    id: `row-${id}`,
    kind: 'reply',
    state: 'open',
    source: 'slack',
    sourceKey: id,
    threadId: id,
    title: id,
    asker: 'Ada',
    due: 'none',
    pushLevel: 'none',
    probability: 1,
    createdAt: NOW - rank,
    updatedAt: NOW - rank,
    recommendation: {
      what: `About ${id}`,
      confidence: 1,
      place,
      rank,
      step: { kind: 'reply', label: 'Reply' },
      related: related.map((other) => `row-${other}`),
    },
  } as unknown as ObligationView;
}

function score(items: EvalItem[], order: string[], views: ObligationView[]) {
  const reading: WorldReading = {
    world: { id: 'invented', now: '2026-11-10T09:00', items, order },
    snapshot: { enabled: true, timezone: 'America/New_York', items: views } as WorldReading['snapshot'],
    now: NOW,
    itemOf: (view) => items.find((item) => item.id === view.threadId),
    textOf: () => '',
    messageOf: () => '',
  };
  return scoreWorld(reading);
}

describe('the row that answers for an item', () => {
  const signoff = evalItem('signoff', { place: 'home' });
  const invoice = evalItem('invoice', { place: 'home' });

  test('an expected join is right', () => {
    const chat = evalItem('chat', { place: 'joined', with: ['signoff'] });
    const result = score(
      [signoff, chat],
      ['signoff'],
      [row('signoff', 1, 'home', ['chat']), row('chat', 2, 'list')],
    );
    expect(result.misses).toEqual([]);
    expect(result.parts.place).toEqual({ right: 2, of: 2 });
  });

  test('a join to a row about another matter is a miss that names the row', () => {
    const chat = evalItem('chat', { place: ['joined', 'list'], with: ['signoff'] });
    const result = score(
      [signoff, invoice, chat],
      ['signoff', 'invoice'],
      [row('signoff', 1), row('invoice', 2, 'home', ['chat']), row('chat', 3, 'list')],
    );
    expect(result.misses).toMatchObject([{ part: 'place', item: 'chat', got: 'joined to invoice' }]);
  });

  test('a row about the same matter does not answer for an item that it did not join', () => {
    const mail = evalItem('mail', { place: ['home', 'joined'], with: ['reminder'] });
    const reminder = evalItem('reminder', { place: ['home', 'joined'], with: ['mail'] });
    const lost = score([mail, reminder], ['mail'], [row('reminder', 1)]);
    expect(lost.parts.recall).toEqual({ right: 0, of: 1 });
    expect(lost.parts.due).toEqual({ right: 0, of: 1 });
    const joined = score(
      [mail, reminder],
      ['mail'],
      [row('reminder', 1, 'home', ['mail']), row('mail', 2, 'list')],
    );
    expect(joined.parts.recall).toEqual({ right: 1, of: 1 });
    expect(joined.misses).toEqual([]);
  });

  test('a join that the set does not allow gives no recall', () => {
    const result = score(
      [signoff, invoice],
      ['signoff', 'invoice'],
      [row('signoff', 1, 'home', ['invoice']), row('invoice', 2, 'list')],
    );
    expect(result.parts.recall).toEqual({ right: 1, of: 2 });
  });
});

describe('the total', () => {
  const first = evalItem('first', { place: 'home', reason: /first/, step: ['reply'] });
  const second = evalItem('second', { place: 'home', reason: /second/, step: ['reply'] });

  test('a part with nothing to compare takes no weight', () => {
    // One item has no order, so a perfect reading is 100 and not 85.
    expect(totalScore([score([first], ['first'], [row('first', 1)])]).score).toBe(100);
    // A set that states no reason and no step loses nothing for them.
    const plain = evalItem('plain', { place: 'home' });
    expect(totalScore([score([plain], ['plain'], [row('plain', 1)])]).score).toBe(100);
  });

  test('a missing row keeps its cost in each part that it leaves without an answer', () => {
    // Home is empty: no row to check for precision, and no pair to order. Only the item
    // that belongs nowhere is right: 1 of 3 places, with a weight of 20 of 100.
    const quiet = evalItem('quiet', { place: 'none' });
    const empty = score([first, second, quiet], ['first', 'second'], []);
    expect(empty.unanswered).toEqual(['precision', 'order']);
    expect(totalScore([empty]).score).toBe(6.7);
  });

  test('all parts together keep their weights', () => {
    const swapped = score([first, second], ['first', 'second'], [row('second', 1), row('first', 2)]);
    expect(swapped.parts.order).toEqual({ right: 0, of: 1 });
    expect(totalScore([swapped]).score).toBe(85);
  });
});

test('a quote is read in the subject that the message has', () => {
  const item: EvalItem = {
    id: 'walk',
    about: 'a new subject in the same thread',
    source: {
      type: 'mail',
      subject: 'Site walk',
      messages: [
        { from: 'Ada <ada@fernhill.test>', at: '2026-11-09T09:00', body: 'Is Tuesday fine?' },
        { from: 'me', at: '2026-11-09T10:00', body: 'Yes.' },
        {
          from: 'Ada <ada@fernhill.test>',
          at: '2026-11-10T08:00',
          subject: 'Moved to Thursday',
          body: 'See you.',
        },
      ],
    },
    expect: { place: 'home' },
  };
  expect([...messageTexts([item])]).toEqual([
    ['walk-m1', 'Site walk\nIs Tuesday fine?'],
    ['walk-m2', 'Re: Site walk\nYes.'],
    ['walk-m3', 'Moved to Thursday\nSee you.'],
  ]);
  expect(writtenText(item)).toContain('Moved to Thursday');
});

describe('the recorded answers', () => {
  const realFetch = globalThis.fetch;
  const folders: string[] = [];
  afterEach(() => {
    globalThis.fetch = realFetch;
    for (const folder of folders.splice(0)) rmSync(folder, { recursive: true, force: true });
  });

  const questions = { due: { type: 'noul' as const, instructions: 'Is it due today?' } };
  const answer = (noul: number) => ({
    model: 'typesafe/jev-1.13',
    answers: { due: { type: 'noul', noul } },
    usage: { input_tokens: 10, output_tokens: 1 },
  });
  const ask = (state: string) => ({ apiKey: 'invented', state, questions });

  /** A book with the answers `used` and `other`, after a run that used the first and asked for `fresh`. */
  async function liveRun(options?: { keepUnused?: boolean }) {
    const folder = mkdtempSync(join(tmpdir(), 'brief-answers-'));
    folders.push(folder);
    const file = join(folder, 'answers.jsonl');
    const line = (state: string) => JSON.stringify([AnswerBook.key(ask(state)), answer(0.5)]);
    writeFileSync(file, `${line('used')}\n${line('other')}\n`);
    globalThis.fetch = (async () => Response.json(answer(0.9))) as unknown as typeof fetch;
    const book = new AnswerBook(file, 'invented');
    await book.evaluate(ask('used'));
    await book.evaluate(ask('fresh'));
    expect(book.live).toBe(1);
    book.save(options);
    const saved = readFileSync(file, 'utf8')
      .split('\n')
      .filter(Boolean)
      .map((entry) => JSON.parse(entry)[0]);
    return ['used', 'other', 'fresh'].filter((state) => saved.includes(AnswerBook.key(ask(state))));
  }

  test('a live run of one part keeps its new answers and the answers of the other parts', async () => {
    expect(await liveRun({ keepUnused: true })).toEqual(['used', 'other', 'fresh']);
  });

  test('a live run of all parts drops the answers that no part uses', async () => {
    expect(await liveRun()).toEqual(['used', 'fresh']);
  });

  test('the command records the answers of one morning and keeps the others', async () => {
    const folder = mkdtempSync(join(tmpdir(), 'brief-answers-'));
    folders.push(folder);
    const file = join(folder, 'answers.jsonl');
    const other = JSON.stringify(['0'.repeat(24), answer(0.5)]);
    writeFileSync(file, `${other}\n`);
    // The classifier of this run is a stand-in that reads the recorded answers. Nothing goes out.
    const standIn = join(folder, 'stand-in.ts');
    writeFileSync(
      standIn,
      `import { readFileSync } from 'node:fs';
import { AnswerBook } from ${JSON.stringify(join(import.meta.dir, 'evals/brief/answers.ts'))};
const lines = readFileSync(${JSON.stringify(join(import.meta.dir, 'evals/brief/answers.jsonl'))}, 'utf8');
const answers = new Map(lines.split('\\n').filter(Boolean).map((line) => JSON.parse(line)));
globalThis.fetch = async (_url, init) => Response.json(answers.get(AnswerBook.key(JSON.parse(init.body))));`,
    );
    const run = Bun.spawn(
      [
        ...[process.execPath, '--preload', standIn, 'scripts/eval-brief.ts', '--quiet'],
        ...['--live', '--world', 'saturday', '--answers', file],
      ],
      {
        cwd: join(import.meta.dir, '..'),
        env: { ...process.env, OPENROUTER_API_KEY: 'invented' },
        stdout: 'pipe',
        stderr: 'pipe',
      },
    );
    const [code, output, errors] = await Promise.all([
      run.exited,
      new Response(run.stdout).text(),
      new Response(run.stderr).text(),
    ]);
    expect(`${code} ${errors.trim()}`).toBe('0 ');
    const live = Number(output.match(/(\d+) live/)?.[1]);
    expect(live).toBeGreaterThan(0);
    const saved = readFileSync(file, 'utf8').split('\n').filter(Boolean);
    expect(saved).toHaveLength(live + 1);
    expect(saved).toContain(other);
  }, 30_000);
});
