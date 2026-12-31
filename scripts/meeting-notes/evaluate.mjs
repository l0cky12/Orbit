/**
 * Scores meeting notes against test meetings.
 *
 *   npm run build
 *   node scripts/meeting-notes/evaluate.mjs <variant> <set> [trials]
 *
 * variant: `report` is what this version writes. `excerpts` and `summary` are the notes of commit 4f6043a7.
 *   Set MEETING_NOTES_BASE to a build of it.
 * set: made-up, development, unseen, or the ids of meetings with commas.
 * The notes come from MEETING_NOTES_MODEL in MEETING_NOTES_CLI, which is codex or claude. Claude scores them, so the notes of Codex never score themselves.
 */
import { appendFileSync, mkdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { work } from './ami.mjs';
import { load, madeUp } from './cases.mjs';
import { judge, tally } from './score.mjs';

const [variant, set, trials = '1'] = process.argv.slice(2);
const { MEETING_NOTES_BASE: base, MEETING_NOTES_MODEL: model = 'gpt-6.3-astra', MEETING_NOTES_CLI: cli = 'codex' } = process.env;
const ami = JSON.parse(readFileSync(new URL('ami.json', import.meta.url), 'utf8'));
const ids = { 'made-up': madeUp, development: ami.development, unseen: ami.unseen }[set] ?? set?.split(',');

const from = (folder, file) => import(pathToFileURL(join(folder, 'dist', file)));

/** One runner for the whole process, because a new one clears the folder that running calls use. */
const runners = new Map();
async function writer(folder) {
  const [{ CliProvider }, { CliRunner }, tools] = await Promise.all([from(folder, 'cli-provider.js'), from(folder, 'cli-runner.js'), from(folder, `${cli}-cli.js`)]);
  const home = join(work, `home-${process.pid}`);
  mkdirSync(home, { recursive: true });
  if (!runners.has(folder)) runners.set(folder, new CliRunner(home));
  const provider = new CliProvider(tools[`${cli}Cli`], runners.get(folder), { model });
  const calls = [];
  return {
    calls,
    provider: {
      async complete(request, signal) {
        const started = Date.now();
        const reply = await provider.complete(request, signal);
        calls.push({ seconds: (Date.now() - started) / 1000, characters: JSON.stringify(request.messages).length });
        return reply;
      },
    },
  };
}


const step = ({ task, owner, due, why }) => `- ${[task, owner && `Owner: ${owner}`, due && `Due: ${due}`, why && `Why: ${why}`].filter(Boolean).join('. ')}`;
const LABEL = { decided: 'Decided: ', open: 'Still open: ', fact: '' };

/** The report as the judge reads it. It leaves out the minutes, because the judge sees no times and could only guess about them. */
function textOf({ title, attendees, topics, nextSteps, notDone }) {
  if (!topics.length && !nextSteps.length && !notDone.length) return `${title}\n\nNothing was decided and nobody took on a task.`;
  return [
    title, `Attendees: ${attendees.join(', ')}`,
    ...topics.map((topic) => `${topic.title}\n${topic.points.map(({ kind, text, details }) => [`- ${LABEL[kind]}${text}`, ...details.map((detail) => `  - ${detail}`)].join('\n')).join('\n')}`),
    nextSteps.length > 0 && `Next steps\n${nextSteps.map(step).join('\n')}`,
    notDone.length > 0 && `What I didn’t do\n${notDone.map(({ request, by, why }) => `- ${request}${by ? ` (asked by ${by})` : ''}. ${why}`).join('\n')}`,
  ].filter(Boolean).join('\n\n');
}

const newest = new URL('../..', import.meta.url).pathname;
const variants = {
  /** What Skydocked ships, from the words to the report. */
  async report({ captions, bot }) {
    const [{ reportOf }, { noNotes }, { provider, calls }] = await Promise.all([from(newest, 'meet/report.js'), from(newest, 'meet/running-notes.js'), writer(newest)]);
    const lines = captions.map(({ id, speaker, text, start, end }) => ({ id, speaker, text, start: start * 1000, end: end * 1000, isShared: true }));
    const { report, spans } = await reportOf(lines, noNotes(), { bot, provider, signal: AbortSignal.timeout(1_500_000), invited: [], save() {} });
    const topics = report.topics.map(({ title, minutes }, at) => ({ title, minutes, spans: spans[at].map((span) => span.map((ms) => ms / 1000)) }));
    return { notes: textOf(report), topics, calls };
  },
  async excerpts({ captions }) {
    const { MeetingNotes } = await from(base, 'meet/notes.js');
    const notes = new MeetingNotes({ redact: (text) => text });
    notes.add(captions);
    return { notes: notes.excerpts() };
  },
  async summary({ captions, bot }) {
    const { MeetingNotes } = await from(base, 'meet/notes.js');
    const { provider, calls } = await writer(base);
    const notes = new MeetingNotes({ redact: (text) => text });
    notes.add(captions);
    if (!notes.count) return { notes: '', calls };
    return { notes: await notes.ask(provider, { name: bot, question: null }, AbortSignal.timeout(900_000)), calls };
  },
};

const write = variants[variant];
if (!write || !ids) throw new Error('Name a variant and a set.');
const results = join(work, 'results.jsonl');
const jobs = ids.flatMap((id) => Array.from({ length: Number(trials) }, (_, trial) => ({ id, trial })));

async function score({ id, trial }) {
  const meeting = load(id);
  const { notes, topics, calls = [] } = await write(meeting);
  const verdict = await judge(meeting, notes);
  const row = { variant, model, id, trial, ...tally(meeting, notes, verdict, topics), calls, verdict, topics, notes };
  appendFileSync(results, `${JSON.stringify(row)}\n`);
  const { decisions, actions, owners, open, requests, facts, invented, forbidden, minutes } = row;
  const of = ([found, all]) => `${found}/${all}`;
  console.log(id.padEnd(20), `decisions ${of(decisions)}`, `actions ${of(actions)}`, `owners ${owners.right} right ${owners.wrong} wrong`, `open ${of(open)}`, `requests ${of(requests)}`, `facts ${of(facts)}`,
    `invented ${invented.length}`, `forbidden ${forbidden.length}`, minutes ? `minutes off by ${minutes.mean.toFixed(1)}` : 'no minutes', `${calls.length} calls`);
  for (const problem of [...invented, ...forbidden]) console.log(`    ${problem.replace(/\s+/g, ' ').slice(0, 260)}`);
  return row;
}

const rows = [];
await Promise.all(Array.from({ length: 8 }, async () => {
  for (let job = jobs.shift(); job; job = jobs.shift()) rows.push(await score(job).catch((error) => ({ error: console.log(job.id, 'failed', error.message.slice(0, 300)) })));
}));
const done = rows.filter((row) => row.decisions);
const sum = (pick) => done.reduce((total, row) => total + pick(row), 0);
const share = (name) => `${name} ${sum((row) => row[name][0])}/${sum((row) => row[name][1])}`;
const timed = done.filter(({ minutes }) => minutes);
console.log(`\n${variant} ${set} x${trials}: ${['decisions', 'actions', 'open', 'requests', 'facts'].map(share).join(', ')}, owners ${sum((row) => row.owners.right)} right ${sum((row) => row.owners.wrong)} wrong,`,
  `invented ${sum((row) => row.invented.length)}, forbidden ${sum((row) => row.forbidden.length)}, minutes off by ${timed.length ? (timed.reduce((total, row) => total + row.minutes.mean, 0) / timed.length).toFixed(1) : 'not reported'}, ${rows.length - done.length} failed`);
