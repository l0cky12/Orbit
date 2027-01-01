import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { appendFileSync, createWriteStream, mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { tmpdir } from 'node:os';
import { delimiter, dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { finished } from 'node:stream/promises';
import { setTimeout as sleep } from 'node:timers/promises';
import { fileURLToPath } from 'node:url';

export const root = dirname(dirname(dirname(fileURLToPath(import.meta.url))));
export const call = (tool, input) => `call ${tool} ${JSON.stringify(input)}`;

const commandTimeoutMs = 30_000;
const stepTimeoutMs = 60_000;
const liveProcesses = new Set();
const temporaryHomes = new Set();

// Each child leads its own process group, so this also ends the MCP servers agentd started.
function killGroup({ pid }) {
  try {
    process.kill(-pid, 'SIGKILL');
  } catch (error) {
    if (error.code !== 'ESRCH') throw error;
  }
}

process.once('exit', () => {
  for (const child of liveProcesses) killGroup(child);
  for (const home of temporaryHomes) rmSync(home, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

export async function until(what, probe, timeoutMs = 20_000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    const value = await probe();
    if (value) return value;
    await sleep(25);
  }
  throw new Error(`timed out waiting for ${what}`);
}

function start(file, args, env, options = {}) {
  const child = spawn(process.execPath, [file, ...args], { cwd: root, env, detached: true, stdio: ['ignore', 'pipe', 'pipe'], ...options });
  liveProcesses.add(child);
  const closed = once(child, 'close').finally(() => liveProcesses.delete(child));
  return { child, closed };
}

// Both test servers announce their address on stdout before accepting requests.
export async function readyHelper(child, timeoutMs = 20_000) {
  const closed = new Promise(resolve => child.once('close', resolve));
  const lines = createInterface({ input: child.stdout });
  const close = async () => {
    const force = setTimeout(() => child.kill('SIGKILL'), 2_000);
    try {
      if (child.stdin) child.stdin.end();
      else child.kill();
      await closed;
    } finally {
      clearTimeout(force);
    }
  };
  const { promise, resolve, reject } = Promise.withResolvers();
  const fail = reason => reject(new Error(`helper did not announce an address: ${reason}`));
  const eof = () => fail('stdout closed');
  const exit = (code, signal) => fail(signal ?? code);
  const line = value => value.trim() ? resolve(value) : fail('empty line');
  const timer = setTimeout(() => fail('startup timed out'), timeoutMs);
  child.once('error', reject);
  child.once('exit', exit);
  lines.once('error', reject);
  lines.once('close', eof);
  lines.once('line', line);
  try {
    return { address: await promise, close };
  } catch (error) {
    child.kill('SIGKILL');
    await closed;
    throw error;
  } finally {
    clearTimeout(timer);
    child.off('error', reject);
    child.off('exit', exit);
    lines.off('error', reject);
    lines.off('close', eof);
    lines.off('line', line);
    lines.close();
  }
}

export class Agent {
  #daemon = null;
  #entry;
  #env;
  #folder;

  constructor({ entry, folder, config, managedAccountId }) {
    this.home = realpathSync(mkdtempSync(join(tmpdir(), 'verify-live-')));
    temporaryHomes.add(this.home);
    writeFileSync(join(this.home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' }, ...config }));
    this.programs = join(this.home, 'bin');
    this.#env = { PATH: `${this.programs}${delimiter}${process.env.PATH}`, HOME: this.home, AGENTD_HOME: this.home };
    if (process.platform === 'win32') {
      // The Windows sandbox needs its AppContainer directory. Keep the test profile separate.
      Object.assign(this.#env, { LOCALAPPDATA: process.env.LOCALAPPDATA, USERPROFILE: join(this.home, 'profile'), SKYDOCKED_AGENTD_PARENT: '1' });
    }
    if (managedAccountId) this.#env.ORBIT_HOME_ACCOUNT_ID = managedAccountId;
    this.#entry = entry;
    this.#folder = folder;
  }

  #log(text) {
    appendFileSync(join(this.#folder, 'transcript.txt'), `${text.trimEnd()}\n\n`);
  }

  async boot() {
    const { ApiClient } = await import('../../dist/client.js');
    // Windows terminates the process immediately on SIGTERM. Use the desktop parent's EOF signal.
    const options = process.platform === 'win32' ? { stdio: 'pipe', windowsHide: true } : {};
    const { child, closed } = start(this.#entry, [], this.#env, options);
    let output = '';
    const file = createWriteStream(join(this.#folder, 'daemon.log'), { flags: 'a' });
    for (const stream of [child.stdout, child.stderr]) {
      stream.on('data', (chunk) => {
        output += chunk;
        file.write(chunk);
      });
    }
    // Observe write errors immediately, even when shutdown is still minutes away.
    const written = finished(file, { cleanup: true }).catch(error => error);
    child.once('close', () => file.end());
    this.#daemon = { child, closed, written };
    await until('the daemon to start', () => {
      if (child.exitCode !== null || child.signalCode !== null) throw new Error(`the daemon exited (${child.signalCode ?? child.exitCode}): ${output.slice(-600)}`);
      return output.includes('"daemon started"');
    });
    this.client = ApiClient.fromHome(this.home);
    this.url = JSON.parse(readFileSync(join(this.home, 'endpoint.json'), 'utf8')).url;
    this.#log(`# agentd started, pid ${child.pid}`);
  }

  async shutDown() {
    if (!this.#daemon) return;
    const { child, closed, written } = this.#daemon;
    this.#daemon = null;
    const force = setTimeout(() => killGroup(child), 10_000);
    if (child.stdin) child.stdin.end();
    else child.kill('SIGTERM');
    const [code, signal] = await closed.finally(() => clearTimeout(force));
    const error = await written;
    if (error) throw error;
    this.#log(`# agentd stopped (${signal ?? code})`);
    if (code !== 0) throw new Error(`agentd did not shut down cleanly (${signal ?? code})`);
  }

  /** Ends agentd as a power cut would. */
  async crash() {
    const { child, closed } = this.#daemon;
    this.#daemon = null;
    killGroup(child);
    await closed;
    this.#log('# agentd killed');
  }

  async runCli(...args) {
    const { child, closed } = start('dist/cli.js', args, this.#env, { timeout: commandTimeoutMs, killSignal: 'SIGKILL' });
    let output = '';
    for (const stream of [child.stdout, child.stderr]) stream.on('data', (chunk) => (output += chunk));
    const [code, signal] = await closed;
    this.#log(`$ agentctl ${args.map((arg) => (/^[\w./:-]+$/.test(arg) ? arg : JSON.stringify(arg))).join(' ')}\n${output}[exit ${signal ?? code}]`);
    return { code, output };
  }

  async watch(args, whileWatching) {
    const { child, closed } = start('dist/cli.js', ['watch', ...args], this.#env);
    let output = '';
    child.stdout.on('data', (chunk) => (output += chunk));
    try {
      await whileWatching((text) => until(`agentctl watch to print ${text}`, () => output.includes(text)));
    } finally {
      child.kill();
      await closed;
      this.#log(`$ agentctl ${['watch', ...args].join(' ')}\n${output}[stopped]`);
    }
  }

  async cli(...args) {
    const { code, output } = await this.runCli(...args);
    if (code !== 0) throw new Error(`agentctl ${args[0]} exited with ${code}: ${output}`);
    return output.trim();
  }

  async http(method, path, body) {
    const answer = await this.client.call(method, path, body);
    this.#log(`${method} ${path}${body ? ` ${JSON.stringify(body)}` : ''}\n${JSON.stringify(answer, null, 2)}`);
    return answer;
  }

  session = (id) => this.http('GET', `/v1/sessions/${id}`);
  events = async (id) => (await this.client.call('GET', `/v1/sessions/${id}/events`)).events;
  results = async (id) => (await this.events(id)).filter(({ kind }) => kind === 'tool_result').map(({ status, output }) => ({ status, output }));

  async stop(id) {
    const { result } = await this.http('POST', `/v1/sessions/${id}/stop`, {});
    return result;
  }

  async nextApproval() {
    const [session, callId] = (await this.cli('approvals')).split(/\s+/);
    if (!callId) throw new Error('no call is waiting for approval');
    return [session, callId];
  }

  async saveEvents() {
    if (!this.#daemon || !this.client) return;
    const { sessions } = await this.client.call('GET', '/v1/sessions');
    const saved = {};
    for (const { id } of sessions) saved[id] = await this.events(id);
    writeFileSync(join(this.#folder, 'events.json'), `${JSON.stringify(saved, null, 2)}\n`);
  }

  async close() {
    try {
      await this.saveEvents();
    } finally {
      await this.shutDown();
    }
  }
}

export async function listen(handle) {
  const server = createServer((request, response) => {
    handle(request, response).catch((error) => response.writeHead(500).end(error.message));
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close().closeAllConnections() };
}

// The page never holds agentd's token, so its server adds the token to each request.
export const servePage = (agent) =>
  listen(async (request, response) => {
    if (!request.url.startsWith('/v1/')) {
      return response.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(join(root, 'app/dist/index.html')));
    }
    const answer = await fetch(`${agent.url}${request.url}`, {
      method: request.method,
      headers: { authorization: `Bearer ${readFileSync(join(agent.home, 'token'), 'utf8').trim()}` },
      ...(request.method === 'GET' ? {} : { body: await new Response(request).text() }),
    });
    response.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text());
  });

export const daemonFlow = (flow) => ({
  name: flow.name,
  async run({ step, folder, entry }) {
    const { config = () => ({}), causes = [], run } = flow;
    const agent = new Agent({ entry, folder, config: config() });
    try {
      await step('agentd starts with the fake provider', () => agent.boot());
      await run({ agent, step, folder });
      await step('agentd shuts down and logged no error that the flow did not cause', async () => {
        await agent.close();
        const errors = readFileSync(join(folder, 'daemon.log'), 'utf8').split('\n').filter((line) => line.includes('"level":"error"') && !causes.some((cause) => line.includes(cause)));
        if (errors.length > 0) throw new Error(errors.join('\n'));
      });
    } finally {
      await agent.close().catch((error) => appendFileSync(join(folder, 'transcript.txt'), `# cleanup failed: ${error.message}\n`));
    }
  },
});

export async function runFlow({ name, run }, { entry, artifacts }) {
  const folder = join(artifacts, name);
  mkdirSync(folder, { recursive: true });
  const steps = [];
  const step = async (title, action) => {
    const started = performance.now();
    const record = { name: title, status: 'failed', ms: 0 };
    steps.push(record);
    try {
      const late = sleep(stepTimeoutMs, null, { ref: false }).then(() => {
        throw new Error(`the step took longer than ${stepTimeoutMs / 1000} s`);
      });
      const value = await Promise.race([action(), late]);
      record.status = 'passed';
      return value;
    } finally {
      record.ms = Math.round(performance.now() - started);
    }
  };
  try {
    await run({ step, folder, entry });
    return { name, status: 'passed', steps };
  } catch (error) {
    return { name, status: 'failed', steps, error: error.stack };
  }
}
