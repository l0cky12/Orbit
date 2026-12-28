// Node 24, from two production builds:
// taskset -c 5 node scripts/bench-provider-skill-refresh.mjs <baseline-dist> <candidate-dist> [rounds=5] [sizes=24,500] [fixture=normal] [mode=timing]
import assert from 'node:assert/strict';
import { fork } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import fsp from 'node:fs/promises';
import { Session } from 'node:inspector/promises';
import { syncBuiltinESMExports } from 'node:module';
import os from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

const digest = (data) => createHash('sha256').update(data).digest('hex');
const slugFor = (i) => 'synthetic-' + String(i).padStart(4, '0');
const providerHomes = ['claude', 'codex', 'grok', 'opencode'];
const helperNames = ['reference-a.md', 'reference-b.md', 'reference-c.md'];

function fixture(root, size, scenario) {
  const helpers = helperNames.map((name, i) => {
    const bytes = scenario === 'large' ? Buffer.alloc(1_048_576, 65 + i) : Buffer.from(('sample helper ' + i + '\n').repeat(512));
    return { name, bytes, hash: digest(bytes) };
  });
  return Array.from({ length: size }, (_, i) => {
    const slug = slugFor(i);
    const provider = providerHomes[scenario === 'split' ? i % providerHomes.length : 0];
    const dir = join(root, 'stage', provider, slug);
    fs.mkdirSync(dir, { recursive: true });
    const source = '---\nname: Synthetic ' + i + '\ndescription: Example operation ' + i + '\n---\n\n'
      + 'Read the sample instructions.\n'.repeat(126);
    fs.writeFileSync(join(dir, 'SKILL.md'), source);
    for (const { name, bytes } of helpers) fs.writeFileSync(join(dir, name), bytes);
    return { slug, id: digest(JSON.stringify([slug, source, ...helpers.map(({ name, hash }) => [name, hash])])) };
  });
}

function traceReads() {
  let counts;
  let seen;
  const count = (key, n = 1) => { if (counts) counts[key] = (counts[key] ?? 0) + n; };
  const allocations = new WeakMap();
  const alloc = Buffer.allocUnsafe;
  Buffer.allocUnsafe = function (size) {
    const buffer = alloc(size);
    allocations.set(buffer, size);
    return buffer;
  };
  for (const method of ['existsSync', 'lstatSync', 'realpathSync']) {
    const original = fs[method];
    fs[method] = Object.assign(function (...args) {
      count(method);
      return original.apply(this, args);
    }, original);
  }
  const readdir = fsp.readdir;
  fsp.readdir = function (...args) {
    count('readdir');
    return readdir.apply(this, args);
  };
  const open = fsp.open;
  fsp.open = async function (...args) {
    count('open');
    const handle = await open.apply(this, args);
    if (!counts) return handle;
    for (const method of ['stat', 'close']) {
      const original = handle[method];
      handle[method] = function (...args) {
        count(method);
        return original.apply(this, args);
      };
    }
    const read = handle.read;
    handle.read = async function (buffer, offset, length) {
      count('read');
      count('bytesRequested', length);
      if (!seen.has(buffer)) {
        seen.add(buffer);
        assert(allocations.has(buffer), 'read buffer allocation was not counted');
        count('readBuffers');
        count('readBufferCapacity', allocations.get(buffer));
      }
      const result = await read.call(this, buffer, offset, length);
      count('bytesRead', result.bytesRead);
      return result;
    };
    return handle;
  };
  syncBuiltinESMExports();
  return {
    start() { counts = {}; seen = new WeakSet(); },
    stop() {
      const result = counts;
      counts = seen = undefined;
      return result;
    },
  };
}

async function worker(build, root, mode) {
  os.homedir = () => join(root, 'os-home');
  syncBuiltinESMExports();
  for (const [i, key] of ['CLAUDE_CONFIG_DIR', 'CODEX_HOME', 'GROK_HOME', 'OPENCODE_CONFIG_DIR'].entries()) {
    process.env[key] = join(root, providerHomes[i]);
    fs.mkdirSync(process.env[key]);
  }
  const systemFetch = globalThis.fetch;
  globalThis.fetch = (url, ...args) => {
    assert.equal(new URL(url instanceof Request ? url.url : url).hostname, '127.0.0.1');
    return systemFetch(url, ...args);
  };
  const trace = mode === 'trace' ? traceReads() : undefined;
  const profiler = mode === 'trace' ? new Session() : undefined;
  if (profiler) {
    profiler.connect();
    await profiler.post('Profiler.enable');
  }
  const load = (module) => import(pathToFileURL(join(build, module + '.js')));
  const { startDaemon } = await load('daemon');
  const { ApiClient } = await load('client');
  const home = join(root, 'daemon');
  fs.mkdirSync(home);
  fs.writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  const daemon = await startDaemon(home, { presets: [], keychain: 'encrypted-file', cliFolders: [] });
  const api = new ApiClient(daemon.url, daemon.token);
  assert.deepEqual(await api.call('GET', '/v1/pulled-skills'), { skills: [], broken: [] });
  process.on('message', async (kind) => {
    try {
      if (kind === 'stop') {
        profiler?.disconnect();
        await daemon.stop();
        process.disconnect();
        return;
      }
      if (profiler) await profiler.post('Profiler.start');
      trace?.start();
      const cpu = process.cpuUsage();
      const start = performance.now();
      const { skills, broken } = await api.call('POST', '/v1/pulled-skills/refresh');
      const ms = performance.now() - start;
      const { user, system } = process.cpuUsage(cpu);
      const counts = trace?.stop();
      let profile;
      if (profiler) {
        ({ profile } = await profiler.post('Profiler.stop'));
      }
      process.send({ ms, cpuMs: (user + system) / 1000, userMs: user / 1000, systemMs: system / 1000, counts, profile,
        skills: skills.map(({ slug, id }) => ({ slug, id })), broken });
    } catch (error) {
      process.send({ error: error.stack });
    }
  });
  process.send({});
}

async function run(build, label, round, size, scenario, mode) {
  const root = fs.mkdtempSync(join(os.tmpdir(), 'provider-skill-refresh-'));
  const expected = fixture(root, size, scenario);
  const log = fs.openSync(join(root, 'daemon.log'), 'w');
  const child = fork(fileURLToPath(import.meta.url), ['worker', build, root, mode], {
    stdio: ['ignore', log, log, 'ipc'],
    env: { PATH: process.env.PATH, LANG: 'C.UTF-8', NODE_ENV: 'production', HOME: root },
  });
  fs.closeSync(log);
  const exited = new Promise((done) => child.once('exit', done));
  const request = (kind) => new Promise((done, reject) => {
    const fail = (code) => reject(new Error('worker exited ' + code));
    child.once('exit', fail);
    child.once('message', (message) => {
      child.off('exit', fail);
      if (message.error) reject(new Error(message.error));
      else done(message);
    });
    if (kind) child.send(kind);
  });
  try {
    await request();
    for (const provider of providerHomes) {
      const staged = join(root, 'stage', provider);
      if (fs.existsSync(staged)) fs.renameSync(staged, join(root, provider, 'skills'));
    }
    for (const kind of ['cold', 'warm']) {
      const { skills, broken, profile, ...data } = await request(kind);
      assert.deepEqual(broken, []);
      assert.deepEqual(skills, expected);
      if (profile && process.env.SKILLS_REFRESH_PROFILES) {
        fs.writeFileSync(join(process.env.SKILLS_REFRESH_PROFILES, label + '-' + size + '-' + round + '-' + kind + '.cpuprofile'), JSON.stringify(profile));
      }
      console.log(JSON.stringify({ label, round, size, scenario, mode, kind, ...data, rows: skills.length, errors: 0,
        resultHash: digest(JSON.stringify(skills)) }));
    }
  } catch (error) {
    console.error(fs.readFileSync(join(root, 'daemon.log'), 'utf8'));
    throw error;
  } finally {
    if (child.connected) child.send('stop');
    await exited;
    fs.rmSync(root, { recursive: true, force: true });
  }
}

const [base, candidate, repetitions = '5', fixtureSizes = '24,500', scenario = 'normal', mode = 'timing'] = process.argv.slice(2);
if (base === 'worker') {
  await worker(candidate, repetitions, fixtureSizes);
} else {
  const rounds = Number(repetitions);
  const sizes = fixtureSizes.split(',').map(Number);
  assert(base && candidate && Number.isSafeInteger(rounds) && rounds > 0 && sizes.every((size) => Number.isSafeInteger(size) && size > 0));
  assert(['normal', 'large', 'split'].includes(scenario) && ['timing', 'trace'].includes(mode));
  const builds = [[resolve(base), 'baseline'], [resolve(candidate), 'candidate']];
  console.log(JSON.stringify({ node: process.version, rounds, sizes, scenario, mode }));
  for (let round = 1; round <= rounds; round++) {
    for (const size of round % 2 ? sizes : sizes.toReversed()) {
      for (const [build, label] of round % 2 ? builds : builds.toReversed()) {
        await run(build, label, round, size, scenario, mode);
      }
    }
  }
}
