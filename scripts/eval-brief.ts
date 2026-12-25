/**
 * Scores the Home picks on the invented mornings in tests/evals/brief.
 *
 *   bun run eval:brief                    replay the recorded classifier answers (free)
 *   bun run eval:brief --live             ask the classifier for the answers that are missing, and record them
 *   bun run eval:brief --world tuesday    one morning only
 *   bun run eval:brief --json out.json    also write the full report
 *   bun run eval:brief --trace "text"     print the classifier answers for the sources with this text
 *
 * --live needs OPENROUTER_API_KEY. It sends invented text only, and it stops at one dollar.
 */
import { writeFileSync } from 'node:fs';
import { AnswerBook, runWorld } from '../tests/evals/brief/harness';
import { PARTS, scoreWorld, totalScore, WEIGHTS } from '../tests/evals/brief/score';
import { EVAL_WORLDS } from '../tests/evals/brief/worlds';

const flag = (name: string) => {
  const at = process.argv.indexOf(name);
  return at > 0 ? process.argv[at + 1] : undefined;
};
const live = process.argv.includes('--live');
const only = flag('--world');
const key = live ? process.env.OPENROUTER_API_KEY : undefined;
if (live && !key) throw new Error('OPENROUTER_API_KEY is required for --live.');
const book = new AnswerBook(
  flag('--answers') ?? new URL('../tests/evals/brief/answers.json', import.meta.url).pathname,
  key,
);
const worlds = EVAL_WORLDS.filter((world) => !only || world.id === only);
const scores = [];
for (const world of worlds) {
  const reading = await runWorld(world, book);
  scores.push(scoreWorld(reading));
}
const report = totalScore(scores);
for (const world of report.worlds) {
  console.log(`\n${world.world}`);
  world.home.forEach((row, index) => {
    const joined = row.joined.length ? `  (+ ${row.joined.join(', ')})` : '';
    console.log(
      `  ${index + 1}. ${row.item}${joined}\n     ${row.what}\n     ${row.why}\n     due ${row.due || '-'}, step ${row.step}`,
    );
  });
  for (const miss of world.misses)
    console.log(`  miss ${miss.part}: ${miss.item} (${miss.about}): ${miss.got}, wanted ${miss.wanted}`);
  for (const fact of world.ungrounded) console.log(`  NOT IN THE SOURCE: ${fact}`);
}
console.log(`\nScore ${report.score} of 100`);
for (const part of PARTS) {
  const { right, of } = report.parts[part];
  console.log(
    `  ${part.padEnd(10)} ${String(right).padStart(3)} of ${String(of).padEnd(3)} (weight ${WEIGHTS[part]})`,
  );
}
console.log(
  `Classifier: ${book.calls} calls, ${book.inputTokens} input tokens, ${book.live} live ($${book.liveCostUsd.toFixed(4)})`,
);
if (live && !only) book.save();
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
    `${JSON.stringify(report, (_key, value) => (value instanceof RegExp ? String(value) : value), 2)}\n`,
  );
process.exit(0);
