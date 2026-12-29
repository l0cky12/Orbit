// Run after building both checkouts:
// taskset -c 8 node scripts/bench-room-list.mjs /path/to/base/dist /path/to/candidate/dist [rounds]
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { copyFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { Agent, get } from 'node:http';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const at = '2026-12-20T12:00:00.000Z';
const load = (build, name) => import(pathToFileURL(join(build, name + '.js')).href);

async function seed(build, database, rooms, seats, agents) {
  const { openDatabase } = await load(build, 'db');
  const { createTables } = await load(build, 'multi-agent/schema');
  const db = openDatabase(database);
  try {
    createTables(db);
    const agent = db.prepare('INSERT INTO agents (id, name, instructions, selection, session_id, position) VALUES (?, ?, ?, NULL, ?, ?)');
    const room = db.prepare('INSERT INTO rooms VALUES (?, ?, ?)');
    const seat = db.prepare('INSERT INTO room_members VALUES (?, ?, ?, ?, 0)');
    const event = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
    const message = db.prepare('INSERT INTO room_messages (id, room_id, kind, author_id, author_name, text, chain_id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)');
    const append = (sessionId, body) => event.run(sessionId, body.kind, JSON.stringify(body), at);
    return db.transaction(() => {
      for (let i = 0; i < agents; i++) agent.run('agent-' + i, 'Bot ' + i, 'Review the draft.', 'chat-' + i, i);
      return Array.from({ length: rooms }, (_, i) => {
        const id = 'room-' + i;
        const title = 'Room ' + i;
        room.run(id, title, at);
        const members = Array.from({ length: seats }, (_, j) => {
          const bot = (i + seats - j) % agents;
          const agentId = 'agent-' + bot;
          const sessionId = id + '-seat-' + j;
          seat.run(id, agentId, sessionId, j);
          append(sessionId, { kind: 'session_created', title, origin: { kind: 'room', roomId: id } });
          for (let k = 0; k < 12; k++) {
            const turnId = 'turn-' + k;
            append(sessionId, { kind: 'turn_started', turnId, text: 'Review the latest draft.', context: '' });
            append(sessionId, { kind: 'turn_ended', turnId, status: 'completed', reason: '' });
          }
          return { id: agentId, name: 'Bot ' + bot, sessionId, status: 'idle', runs: [] };
        });
        const author = members[0];
        const requestId = id + '-request';
        const lastMessage = { id: id + '-reply', kind: 'agent', authorId: author.id, authorName: author.name, text: 'I reviewed the draft. '.repeat(36), at, requestId };
        const seq = Number(message.run(lastMessage.id, id, lastMessage.kind, author.id, author.name, lastMessage.text, requestId, at).lastInsertRowid);
        return { id, title, createdAt: at, members, replyMode: 'auto', speakerId: null, lastMessage: { ...lastMessage, seq } };
      });
    })();
  } finally {
    db.close();
  }
}

function request(daemon, agent) {
  const start = performance.now();
  return new Promise((resolve, reject) => {
    const req = get(daemon.url + '/v1/rooms', { agent, headers: { Authorization: 'Bearer ' + daemon.token }, timeout: 10_000 }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => resolve({ ms: performance.now() - start, status: res.statusCode, reused: req.reusedSocket, body: Buffer.concat(chunks) }));
      res.on('error', reject);
    });
    req.on('timeout', () => req.destroy(new Error('HTTP timeout')));
    req.on('error', reject);
  });
}

async function sample(build, fixture) {
  const { startDaemon } = await load(build, 'daemon');
  const expected = JSON.parse(readFileSync(join(fixture, 'expected.json'), 'utf8'));
  const daemon = await startDaemon(fixture, {
    keychain: 'encrypted-file', presets: [], cliFolders: [],
    google: { desktopClientFile: pathToFileURL(join(fixture, 'absent-oauth.json')), urls: {} },
  });
  const agent = new Agent({ keepAlive: true, maxSockets: 1 });
  try {
    const rows = [];
    for (const phase of ['cold', 'warmup', 'warm']) {
      const count = { cold: 1, warmup: 4, warm: 6 }[phase];
      for (let i = 0; i < count; i++) {
        const { body, status, reused, ms } = await request(daemon, agent);
        assert.equal(status, 200);
        assert.equal(reused, phase !== 'cold');
        assert.deepEqual(JSON.parse(body), { rooms: expected });
        if (phase !== 'warmup') rows.push({ phase, ms, status, bytes: body.length, digest: createHash('sha256').update(body).digest('hex') });
      }
    }
    console.log(JSON.stringify(rows));
  } finally {
    agent.destroy();
    await daemon.stop();
  }
}

async function compare(base, candidate, rounds) {
  const output = mkdtempSync(join(tmpdir(), 'bench-room-list-'));
  try {
    for (const [rooms, seats, agents] of [[4, 3, 8], [100, 4, 180]]) {
      const database = join(output, 'seed.sqlite');
      const expected = await seed(base, database, rooms, seats, agents);
      let digest;
      for (let round = 0; round < rounds; round++) {
        for (const side of round % 2 ? ['candidate', 'base'] : ['base', 'candidate']) {
          const fixture = join(output, 'daemon');
          mkdirSync(fixture);
          try {
            copyFileSync(database, join(fixture, 'agentd.sqlite'));
            writeFileSync(join(fixture, 'config.json'), JSON.stringify({ provider: { kind: 'fake' }, port: 0 }));
            writeFileSync(join(fixture, 'expected.json'), JSON.stringify(expected));
            const raw = execFileSync(process.execPath, [fileURLToPath(import.meta.url), '--sample', side === 'base' ? base : candidate, fixture], {
              env: { PATH: process.env.PATH, NODE_ENV: 'production', HOME: fixture, TMPDIR: fixture, XDG_CONFIG_HOME: fixture, XDG_DATA_HOME: fixture, XDG_CACHE_HOME: fixture },
              encoding: 'utf8', stdio: ['ignore', 'pipe', 'inherit'], timeout: 30_000,
            });
            for (const row of JSON.parse(raw)) {
              digest ??= row.digest;
              assert.equal(row.digest, digest);
              console.log(JSON.stringify({ side, round, rooms, seats: rooms * seats, ...row }));
            }
          } finally {
            rmSync(fixture, { recursive: true, force: true });
          }
        }
      }
      rmSync(database);
    }
  } finally {
    rmSync(output, { recursive: true, force: true });
  }
}

const args = process.argv.slice(2);
if (args[0] === '--sample') await sample(args[1], args[2]);
else {
  const [base, candidate, rounds = '6'] = args;
  assert.ok(base && candidate && Number.isSafeInteger(Number(rounds)) && Number(rounds) > 0, 'usage: node scripts/bench-room-list.mjs BASE_DIST CANDIDATE_DIST [rounds]');
  await compare(resolve(base), resolve(candidate), Number(rounds));
}
