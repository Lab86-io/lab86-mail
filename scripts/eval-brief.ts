/**
 * Scores the Home picks on the invented mornings in tests/evals/brief.
 *
 *   bun run eval:brief                    replay the recorded classifier answers (free)
 *   bun run eval:brief --live             ask the classifier for the answers that are missing, and record them
 *   bun run eval:brief --set third        one set only: written, second, or third
 *   bun run eval:brief --world tuesday    one morning only
 *   bun run eval:brief --quiet            the misses and the scores, without the Home rows
 *   bun run eval:brief --json out.json    also write the full report
 *   bun run eval:brief --trace "text"     print the classifier answers for the sources with this text
 *
 * --live needs OPENROUTER_API_KEY. It sends invented text only, and it stops at one dollar.
 */
import { writeFileSync } from 'node:fs';
import { AnswerBook } from '../tests/evals/brief/answers';
import { runWorld } from '../tests/evals/brief/harness';
import {
  type EvalReport,
  PARTS,
  scoreWorld,
  totalScore,
  WEIGHTS,
  type WorldScore,
} from '../tests/evals/brief/score';
import { EVAL_SETS } from '../tests/evals/brief/sets';

const flag = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const has = (name: string) => process.argv.includes(name);
const live = has('--live');
const key = live ? process.env.OPENROUTER_API_KEY : undefined;
if (live && !key) throw new Error('OPENROUTER_API_KEY is required for --live.');
const answers = new URL('../tests/evals/brief/answers.jsonl', import.meta.url).pathname;
const book = new AnswerBook(flag('--answers') ?? answers, key);
const onlySet = flag('--set');
const onlyWorld = flag('--world');
if (onlySet && !EVAL_SETS[onlySet])
  throw new Error(`No set ${onlySet}: use ${Object.keys(EVAL_SETS).join(', ')}.`);

function print(name: string, report: EvalReport) {
  console.log(`\n${name}: score ${report.score} of 100`);
  for (const part of PARTS) {
    const { right, of } = report.parts[part];
    console.log(
      `  ${part.padEnd(10)} ${String(right).padStart(3)} of ${String(of).padEnd(3)} (weight ${WEIGHTS[part]})`,
    );
  }
}

const reports: Record<string, EvalReport> = {};
const all: WorldScore[] = [];
for (const [name, worlds] of Object.entries(EVAL_SETS)) {
  if (onlySet && name !== onlySet) continue;
  const scores: WorldScore[] = [];
  for (const world of worlds) {
    if (onlyWorld && world.id !== onlyWorld) continue;
    const score = scoreWorld(await runWorld(world, book));
    scores.push(score);
    console.log(`\n${world.id}`);
    if (!has('--quiet'))
      score.home.forEach((row, index) => {
        const joined = row.joined.length ? `  (+ ${row.joined.join(', ')})` : '';
        console.log(
          `  ${index + 1}. ${row.item}${joined}\n     ${row.what}\n     ${row.why}\n     due ${row.due || '-'}, step ${row.step}`,
        );
      });
    for (const miss of score.misses)
      console.log(`  miss ${miss.part}: ${miss.item} (${miss.about}): ${miss.got}, wanted ${miss.wanted}`);
    for (const fact of score.ungrounded) console.log(`  NOT IN THE SOURCE: ${fact}`);
    if (!has('--quiet'))
      for (const due of score.unstatedDues) console.log(`  due time that the set does not state: ${due}`);
  }
  if (!scores.length) continue;
  reports[name] = totalScore(scores);
  all.push(...scores);
}
for (const [name, report] of Object.entries(reports)) print(name, report);
if (Object.keys(reports).length > 1) print('all', totalScore(all));
console.log(
  `Classifier: ${book.calls} calls, ${book.inputTokens} input tokens, ${book.live} live ($${book.liveCostUsd.toFixed(4)})`,
);
// A run of one part keeps the answers of the other parts. Only a run of all sets drops the unused ones.
if (live) book.save({ keepUnused: Boolean(onlySet || onlyWorld) });
const traced = flag('--trace');
if (traced)
  for (const { state, answers } of book.trace) {
    if (!JSON.stringify(state).includes(traced)) continue;
    const shown = Object.entries(answers).map(([name, answer]) =>
      answer.type === 'noul' ? `${name} ${answer.noul}` : `${name} ${answer.choice} ${answer.confidence}`,
    );
    console.log(`\n${JSON.stringify(state).slice(0, 160)}\n  ${shown.join('\n  ')}`);
  }
const out = flag('--json');
if (out)
  writeFileSync(
    out,
    `${JSON.stringify(reports, (_key, value) => (value instanceof RegExp ? String(value) : value), 2)}\n`,
  );
process.exit(0);
