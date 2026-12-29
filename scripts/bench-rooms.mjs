// node scripts/bench-rooms.mjs artifacts/base dist [samples]
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';

const samples = Number(process.argv[4] ?? 9);
const date = '2026-12-20T12:00:00.000Z';

async function start(build) {
  const load = (name) => import(pathToFileURL(resolve(build, name + '.js')).href);
  const { startDaemon } = await load('daemon');
  const { openDatabase } = await load('db');
  const home = mkdtempSync(join(tmpdir(), 'bench-rooms-'));
  writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { kind: 'fake' }, port: 0 }));
  const daemon = await startDaemon(home);
  const db = openDatabase(join(home, 'agentd.sqlite'));
  const agent = db.prepare('INSERT INTO agents (id, name, instructions, selection, session_id, position) VALUES (?, ?, ?, NULL, ?, ?)');
  const room = db.prepare('INSERT INTO rooms VALUES (?, ?, ?)');
  const seat = db.prepare('INSERT INTO room_members VALUES (?, ?, ?, ?, 0)');
  const event = db.prepare('INSERT INTO events(session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  const item = db.prepare(`INSERT INTO agent_inbox (id, dedupe_key, session_id, kind, text, wakes, chain_id, state, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`);
  for (let j = 0; j < 5; j++) agent.run('a' + j, 'Name ' + j, 'test', 'parent' + j, j);
  let rooms = 0;
  let rows = 0;
  return {
    // Use non-waking queued items so periodic reconciliation leaves the snapshot intact.
    seed: db.transaction((count, done, active) => {
      for (let i = rooms; i < count; i++) {
        const roomId = 'r' + i;
        const title = 'Room ' + i;
        room.run(roomId, title, date);
        for (let j = 0; j < 5; j++) {
          const session = 's' + i + '_' + j;
          seat.run(roomId, 'a' + j, session, j);
          event.run(session, 'session_created', JSON.stringify({ kind: 'session_created', title, origin: { kind: 'room', roomId } }), date);
        }
      }
      rooms = count;
      for (let k = rows; k < done + active; k++) {
        const session = k < done ? 's' + (k % 2) + '_0' : 's' + (k % count) + '_' + (Math.floor(k / count) % 5);
        item.run('msg' + k, 'room:' + k, session, k < done ? 'room' : 'teammate', 'hello '.repeat(20), Number(k < done), 'chain' + k, k < done ? 'done' : 'waiting', date);
      }
      rows = done + active;
    }),
    async get(path) {
      const response = await fetch(daemon.url + '/v1/' + path, { headers: { Authorization: 'Bearer ' + daemon.token } });
      assert.equal(response.status, 200);
      return response.text();
    },
    async close() {
      db.close();
      await daemon.stop();
      rmSync(home, { recursive: true });
    },
  };
}

function stats(times) {
  times.sort((a, b) => a - b);
  return [times[Math.floor(times.length / 2)], times[0], times.at(-1)].map((n) => n.toFixed(2)).join('/');
}

const servers = [];
try {
  for (const build of process.argv.slice(2, 4)) servers.push(await start(build));
  assert.equal(servers.length, 2);
  // Finish startup discovery before timing the rooms or closing a short-lived fixture.
  await Promise.all(servers.map((server) => server.get('skills')));
  console.log('rooms done waiting path baseline candidate (median/min/max ms, n=' + samples + ')');
  for (const shape of [[2, 20, 0], [50, 20, 0], [50, 20000, 0], [50, 20000, 500]]) {
    for (const server of servers) server.seed(...shape);
    for (const path of ['rooms', 'rooms/r0']) {
      const times = [[], []];
      const expected = await servers[0].get(path);
      assert.equal(await servers[1].get(path), expected);
      for (let i = 0; i < samples; i++) {
        for (const index of i % 2 ? [1, 0] : [0, 1]) {
          const before = performance.now();
          const body = await servers[index].get(path);
          times[index].push(performance.now() - before);
          assert.equal(body, expected);
        }
      }
      console.log(...shape, path, ...times.map(stats));
    }
  }
} finally {
  for (const server of servers) await server.close();
}
