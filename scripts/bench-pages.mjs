// Node 24. Keep both builds under the project so they can resolve node_modules.
import assert from 'node:assert/strict';
import { copyFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const [base, candidate, count = '9'] = process.argv.slice(2);
const rounds = Number(count);
assert(base && candidate && Number.isSafeInteger(rounds) && rounds > 0,
  'node scripts/bench-pages.mjs artifacts/base/dist dist [rounds]');
const load = (dir, name) => import(pathToFileURL(resolve(dir, name + '.js')).href);
const { openDatabase } = await load(base, 'db');
const { PageStore } = await load(base, 'pages/store');
const { Secrets } = await load(base, 'secrets');
const root = mkdtempSync(join(tmpdir(), 'bench-pages-'));
const seed = join(root, 'seed.sqlite');

function fixtures() {
  const db = openDatabase(seed);
  try {
    const store = new PageStore(db, new Secrets({}));
    let i = 0;
    const page = (content) => store.create({ title: 'Status ' + i, content }, { sessionId: 'bench', callId: String(i++) }).id;
    const diagram = (edges) => page('```mermaid\ngraph TD\n' + Array.from({ length: edges },
      (_, k) => `T${i}N${k} --> T${i}N${k + 1}`).join('\n') + '\n```');
    const plain = page('## Today\n\n- [x] Release\n- [ ] Review\n');
    const cached = diagram(3);
    const cases = Array.from({ length: rounds + 1 }, () => [undefined, diagram(3), diagram(75)]);
    return { plain, cached, cases };
  } finally {
    db.close();
  }
}

async function start(dir, { plain, cached }) {
  const { startDaemon } = await load(dir, 'daemon');
  const { Diagrams } = await load(dir, 'pages/diagrams');
  const home = mkdtempSync(join(root, 'home-'));
  copyFileSync(seed, join(home, 'agentd.sqlite'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { kind: 'fake' }, port: 0 }));
  const daemon = await startDaemon(home);
  const get = async (id) => {
    const start = performance.now();
    const res = await fetch(daemon.url + '/v1/pages/' + id, { headers: { Authorization: 'Bearer ' + daemon.token } });
    const body = await res.text();
    const ms = performance.now() - start;
    assert.equal(res.status, 200);
    assert.equal(JSON.parse(body).id, id);
    if (id !== plain) assert.match(body, /data:image\/svg/);
    assert.doesNotMatch(body, /cannot be drawn/);
    return { body, ms };
  };
  // Start the probes as soon as the unrelated render enters draw, without sleeping.
  const draw = Diagrams.prototype.draw;
  async function measure(id) {
    let cold;
    if (id) {
      const entered = Promise.withResolvers();
      Diagrams.prototype.draw = function (...args) {
        const result = draw.apply(this, args);
        entered.resolve();
        return result;
      };
      try {
        cold = get(id);
        await Promise.race([entered.promise, cold.then(() => assert.fail('draw was never called'))]);
      } finally {
        Diagrams.prototype.draw = draw;
      }
    }
    return Promise.all([get(plain), get(cached), cold]);
  }
  return { measure, stop: () => daemon.stop() };
}

function stats(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const at = (p) => +sorted[Math.ceil(p * sorted.length) - 1].toFixed(2);
  return [at(.25), at(.5), at(.75)];
}

const runs = [];
try {
  const data = fixtures();
  for (const dir of [base, candidate]) runs.push(await start(dir, data));
  for (const [index, edges] of [0, 3, 75].entries()) {
    const samples = [];
    for (const [round, ids] of data.cases.entries()) {
      const pair = [];
      for (const k of round % 2 ? [0, 1] : [1, 0]) pair[k] = await runs[k].measure(ids[index]);
      assert.deepEqual(pair[0].map(r => r?.body), pair[1].map(r => r?.body));
      if (round) samples.push(pair.map(results => results.map(r => r?.ms)));
    }
    console.log({ edges, rounds, ms: 'p25 / median / p75' });
    for (const [i, name] of ['plain', 'cached', 'cold'].entries()) {
      if (!edges && i === 2) continue;
      const before = samples.map(pair => pair[0][i]);
      const after = samples.map(pair => pair[1][i]);
      console.log(name, stats(before), stats(after), 'paired savings', stats(before.map((v, j) => v - after[j])));
    }
  }
} finally {
  await Promise.all(runs.map(run => run.stop()));
  rmSync(root, { recursive: true, force: true });
}
