// Run with npx tsx prototypes/home.ts. Only disposable fake-provider directories are opened.
import assert from 'node:assert/strict';
import { copyFileSync, mkdirSync, mkdtempSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import Database from 'better-sqlite3';
import { ApiClient } from '../src/client.js';
import { startDaemon, type Daemon } from '../src/daemon.js';
import { machine, summarize } from './stats.js';

type Design = 'shared' | 'snapshot' | 'peer';
const designs: Design[] = ['shared', 'snapshot', 'peer'];
const database = (home: string) => join(home, 'agentd.sqlite');
const note = (api: ApiClient, text: string) => api.call('POST', '/v1/memories', { text });
async function read(api: ApiClient) {
  const { memories } = await api.call<{ memories: { text: string }[] }>('GET', '/v1/memories');
  return memories.map(({ text }) => text).sort();
}

async function exercise(design: Design) {
  const root = mkdtempSync(join(tmpdir(), 'skydocked-handoff-'));
  const live = new Map<string, Daemon>();
  const shared = design === 'shared';
  const replicated = design === 'snapshot';
  const folder = (name: string) => {
    const path = join(root, name);
    mkdirSync(path, { mode: 0o700 });
    writeFileSync(join(path, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
    return path;
  };
  const server = folder('server');
  const desk = shared ? server : folder('desk');
  const laptop = shared ? server : folder('laptop');
  async function connect(path: string) {
    if (!live.has(path)) live.set(path, await startDaemon(path, { keychain: 'encrypted-file' }));
    return ApiClient.local(path);
  }
  async function stop(path: string) {
    await live.get(path)?.stop();
    live.delete(path);
  }

  // Model an atomic upload/download of a checkpointed database. No live WAL is ever copied.
  let copied = 0;
  function publish(source: string, target: string) {
    assert(!live.has(source) && !live.has(target));
    const dest = database(target);
    copyFileSync(database(source), dest + '.partial');
    copied += statSync(dest + '.partial').size;
    renameSync(dest + '.partial', dest);
  }
  async function leave(source: string) {
    if (!shared) await stop(source);
    if (replicated) publish(source, server);
  }
  async function arrive(target: string) {
    if (replicated) publish(server, target);
    return connect(target);
  }

  try {
    const begin = performance.now();
    const a = await connect(desk);
    const routine = await a.call<{ id: string }>('POST', '/v1/routines', {
      title: 'Standup', prompt: 'Today', schedule: { kind: 'interval', everySeconds: 86400 },
    });
    await note(a, 'Desk');
    assert.deepEqual(await read(a), ['Desk']);
    const setup = performance.now() - begin;
    await leave(desk);

    const switchAt = performance.now();
    const b = await arrive(laptop);
    const received = await read(b);
    const handoff = performance.now() - switchAt;
    assert.deepEqual(received, design === 'peer' ? [] : ['Desk']);
    if (design === 'peer') await assert.rejects(read(a), /cannot reach/);
    await note(b, 'Laptop');
    await leave(laptop);
    const again = await arrive(desk);
    const back = await read(again);
    assert.deepEqual(back, design === 'peer' ? ['Desk'] : ['Desk', 'Laptop']);
    const roundTripBytes = copied;

    // Disconnect the active client and reopen its last durable state after a restart.
    await stop(desk);
    await assert.rejects(read(again), /cannot reach/);
    const recoveryAt = performance.now();
    const one = await arrive(desk);
    assert.deepEqual(await read(one), back);
    const recovery = performance.now() - recoveryAt;

    // Both devices start on the same generation, except peers whose changes are still private.
    const two = await arrive(laptop);
    await Promise.all([note(one, 'Red'), note(two, 'Blue')]);
    await leave(desk);
    await leave(laptop);
    const final = await read(await arrive(desk));
    const visible = final.filter((value) => value === 'Red' || value === 'Blue').length;
    assert.equal(visible, shared ? 2 : 1);
    await stop(desk);

    // Reopen every scheduler holding the same occurrence, even if one was previously offline.
    const runs: string[] = [];
    const slot = new Date(Date.now() - 1000).toISOString();
    for (const path of replicated ? [desk, laptop] : [desk]) {
      const db = new Database(database(path));
      try {
        assert.equal(db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(slot, routine.id).changes, 1);
      } finally {
        db.close();
      }
      const client = await connect(path);
      const history = await client.call<{ runs: { scheduledFor: string }[] }>('GET', '/v1/routines/' + routine.id + '/runs');
      runs.push(...history.runs.map(({ scheduledFor }) => scheduledFor));
      await stop(path);
    }
    assert.deepEqual(runs, replicated ? [slot, slot] : [slot]);
    return { design, setup, handoff, recovery, roundTripBytes, received: received.length, back: back.length, visible, runs: runs.length };
  } finally {
    await Promise.all([...live.keys()].map(stop));
    rmSync(root, { recursive: true, force: true });
  }
}

const system = machine();
const trials: Awaited<ReturnType<typeof exercise>>[] = [];
for (let i = 0; i < 5; i++) {
  for (const design of i % 2 ? [...designs].reverse() : designs) trials.push(await exercise(design));
}
const measurements = designs.map((design) => {
  const rows = trials.filter((row) => row.design === design);
  return {
    design,
    setup: summarize(rows.map((row) => row.setup)),
    firstReadOnLaptop: summarize(rows.map((row) => row.handoff)),
    restart: summarize(rows.map((row) => row.recovery)),
    results: rows.map(({ roundTripBytes, received, back, visible, runs }) => ({ roundTripBytes, received, back, visible, runs })),
  };
});
console.log(JSON.stringify({ system, measurements }, null, 2));
