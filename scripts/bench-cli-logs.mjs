import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

const [baseline, candidate, count = '20'] = process.argv.slice(2);
assert(baseline && candidate, 'Usage: node scripts/bench-cli-logs.mjs BASELINE_DIST_CLI CANDIDATE_DIST_CLI [SAMPLES]');
const samples = Number(count);
assert(Number.isSafeInteger(samples) && samples >= 5, 'Use at least five samples');
const builds = [['baseline', resolve(baseline)], ['candidate', resolve(candidate)]];
const time = '2026-05-01T00:00:03.000Z';
const row = (index) => JSON.stringify({ time, level: 'info', message: `daemon started ${index}`, port: 12345 }) + '\n';
const expected = Buffer.from(Array.from({ length: 100 }, (_, index) => `${time} info daemon started ${index}\n`).join(''));
const recent = Array.from({ length: 100 }, (_, index) => row(index));
const home = mkdtempSync(join(tmpdir(), 'bench-cli-logs-'));
const log = join(home, 'agentd.log');
const cases = [
  ['small', row(-1).repeat(20) + recent.join('')],
  ['huge', row(-1).repeat(14_900) + recent.join('')],
  ['malformed', row(-1).repeat(14_900) + recent.join('{"broken":\r\n') + '{"unfinished":'],
];

try {
  for (const [fixture, input] of cases) {
    writeFileSync(log, input);
    for (let sample = 0; sample < samples; sample++) {
      for (const [build, path] of sample % 2 === 0 ? builds : builds.toReversed()) {
        const start = performance.now();
        const child = spawn(process.execPath, [path, 'logs', '--file', log, '--lines', '100'], {
          env: { PATH: process.env.PATH, HOME: home, AGENTD_HOME: home },
          stdio: ['ignore', 'pipe', 'pipe'],
        });
        let firstMs;
        const stdout = [];
        const stderr = [];
        child.stdout.on('data', (chunk) => {
          firstMs ??= performance.now() - start;
          stdout.push(chunk);
        });
        child.stderr.on('data', (chunk) => stderr.push(chunk));
        const [code, signal] = await once(child, 'close');
        const ms = performance.now() - start;
        const output = Buffer.concat(stdout);
        assert.equal(code, 0, `${build} ${fixture}: ${signal ?? Buffer.concat(stderr).toString()}`);
        assert.equal(stderr.length, 0);
        assert(output.equals(expected), `${build} ${fixture}: unexpected stdout`);
        console.log(JSON.stringify({ build, fixture, sample, ms, firstMs, bytes: output.length, records: 100, code }));
      }
    }
  }
} finally {
  rmSync(home, { recursive: true, force: true });
}
