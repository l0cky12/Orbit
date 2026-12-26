// Run from the repo root with the baseline build in .ah-base and the candidate in dist.
// Each child starts a fresh daemon. Seeding after startup isolates the history route from turn recovery.
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import assert from 'node:assert/strict';

const [build, size, mode] = process.argv.slice(2);
if (!build) {
  for (const size of ['typical', 'huge'])
    for (const mode of ['empty', 'sparse', 'dense']) {
      const runs = { '.ah-base': [], dist: [] };
      let expected;
      for (const dir of ['.ah-base', 'dist', 'dist', '.ah-base', '.ah-base', 'dist', 'dist', '.ah-base']) {
        const r = JSON.parse(execFileSync(process.execPath, [process.argv[1], dir, size, mode], { encoding: 'utf8' }));
        expected ??= r.hash;
        assert.equal(r.hash, expected);
        runs[dir].push(r);
      }
      console.log(size, mode, runs.dist[0].decisions, 'decisions');
      for (const [format, cold] of [
        ['json', true],
        ['json', false],
        ['csv', false],
      ]) {
        const stats = (rows) => {
          const values = rows.flatMap((r) => (cold ? r[format].slice(0, 1) : r[format].slice(1))).sort((a, b) => a - b);
          const mid = values.length / 2;
          const median = (values[mid - 1] + values[mid]) / 2;
          return { median, range: [values[0], values.at(-1)], n: values.length };
        };
        const base = stats(runs['.ah-base']);
        const candidate = stats(runs.dist);
        console.log(format, cold ? 'first' : 'warm', {
          base,
          candidate,
          savedMs: base.median - candidate.median,
          speedup: base.median / candidate.median,
        });
      }
    }
  process.exit(0);
}
const mod = (name) => import(join(process.cwd(), build, name + '.js'));
const { openDatabase } = await mod('db');
const { startDaemon } = await mod('daemon');
const [sessions, turns] = size === 'typical' ? [20, 10] : [50, 200];
const home = mkdtempSync('/tmp/history-');
writeFileSync(join(home, 'config.json'), JSON.stringify({ provider: { kind: 'fake' }, port: 0 }));
const daemon = await startDaemon(home);
const db = openDatabase(join(home, 'agentd.sqlite'));
try {
  const stmt = db.prepare('INSERT INTO events(session_id,kind,body,created_at) VALUES (?,?,?,?)');
  const date = '2026-12-20T12:00:00.000Z';
  let decisions = 0;
  db.transaction(() => {
    for (let i = 0; i < sessions; i++) {
      const add = (body) => stmt.run('s' + i, body.kind, JSON.stringify(body), date);
      add({ kind: 'session_created', title: 'Project ' + i, origin: { kind: 'chat' } });
      add({ kind: 'segment_started', system: 'You are helpful.', summary: null, tools: [] });
      for (let j = 0; j < turns; j++) {
        const turnId = 't' + j;
        add({ kind: 'turn_started', turnId, text: 'Review the project changes for task ' + j, context: 'workspace' });
        add({
          kind: 'assistant_message',
          turnId,
          content: [
            { type: 'text', text: 'The patch adds support for exports. ' + 'Check the output for stale rows and update the file. '.repeat(8) },
          ],
          stopReason: 'end_turn',
          model: 'fake',
          usage: { contextTokens: j * 100, outputTokens: 90 },
        });
        const pending = i === 0 && j === turns - 1;
        if (mode === 'dense' || (mode === 'sparse' && (pending || (i * turns + j) % 50 === 0))) {
          const ids = { turnId, callId: 'call' + j };
          const k = decisions % 4;
          add({ ...ids, kind: 'tool_call', tool: 'write_file', input: {}, access: 'needs_approval' });
          if (pending || k < 2) add({ ...ids, kind: 'waiting_approval', reason: 'write' });
          if (pending) continue;
          if (k !== 3) add({ ...ids, kind: 'approval_decided', decision: k === 1 ? 'deny' : 'approve', note: '=a,"b"' });
          add({ ...ids, kind: 'tool_result', status: k % 2 ? 'denied' : 'ok', output: 'result' });
          decisions++;
        }
        add({ kind: 'turn_ended', turnId, status: 'completed', reason: '' });
      }
    }
  })();
  const hash = createHash('sha256');
  const times = { json: [], csv: [] };
  for (const format of ['json', 'csv'])
    for (let n = 0; n < 6; n++) {
      const start = performance.now();
      const res = await fetch(daemon.url + '/v1/approvals/history?format=' + format, { headers: { Authorization: 'Bearer ' + daemon.token } });
      const body = await res.text();
      const entries = format === 'json' ? JSON.parse(body).entries : null;
      times[format].push(performance.now() - start);
      assert.ok(res.ok);
      if (entries) assert.equal(entries.length, decisions);
      hash.update(body);
    }
  console.log(JSON.stringify({ ...times, decisions, hash: hash.digest('hex') }));
} finally {
  db.close();
  await daemon.stop();
  rmSync(home, { recursive: true });
}
