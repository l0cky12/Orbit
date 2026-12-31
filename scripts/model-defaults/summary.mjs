// Prints one line for each model and effort: node scripts/model-defaults/summary.mjs [fails]
import { readFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';

const rows = readFileSync(join(homedir(), '.cache/skydocked-model-trials/results.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line));
const latest = new Map(rows.map(({ id, version }) => [id, version]));
const groups = Map.groupBy(rows.filter(({ id, version }) => latest.get(id) === version), ({ split, provider, model, effort }) => [split, provider, model, effort].join(' '));

/** The range that holds the true pass rate 95 times out of 100 (Wilson). */
function range(passed, count) {
  const z = 1.96;
  const rate = passed / count;
  const middle = rate + (z * z) / (2 * count);
  const spread = z * Math.sqrt((rate * (1 - rate)) / count + (z * z) / (4 * count * count));
  return [middle - spread, middle + spread].map((edge) => Math.round((100 * edge) / (1 + (z * z) / count))).join('-');
}

const mean = (list) => list.reduce((sum, value) => sum + value, 0) / list.length;

for (const [name, trials] of [...groups].toSorted(([a], [b]) => a.localeCompare(b))) {
  const passed = trials.filter((each) => each.passed).length;
  const usd = trials.every((each) => each.usd !== null) ? `$${mean(trials.map((each) => each.usd)).toFixed(4)}/chat` : '';
  const input = Math.round(mean(trials.map((each) => each.input + each.cached + each.written)));
  const cached = Math.round(mean(trials.map((each) => each.cached)));
  const output = Math.round(mean(trials.map((each) => each.output)));
  const seconds = (mean(trials.map(({ ms }) => ms)) / 1000).toFixed(1);
  const answeredBy = [...new Set(trials.flatMap((each) => each.answeredBy))].join(', ');
  console.log(`${name}: ${passed}/${trials.length} (${range(passed, trials.length)}%) ${usd} ${seconds}s ${input} in (${cached} cached), ${output} out [${answeredBy}]`);
  if (process.argv[2] !== 'fails') continue;
  for (const each of trials.filter((trial) => !trial.passed)) console.log(`   ${each.id}: ${each.failure ?? JSON.stringify(each.last)}`);
}
