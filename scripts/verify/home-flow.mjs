import assert from 'node:assert/strict';
import { execFile, fork, spawn } from 'node:child_process';
import { once } from 'node:events';
import { readdirSync, readFileSync } from 'node:fs';
import { request } from 'node:http';
import { join } from 'node:path';
import { setTimeout as delay } from 'node:timers/promises';
import { promisify } from 'node:util';
import Database from 'better-sqlite3';
import { cloudSource, installCloud } from './cloud-flow.mjs';
import { Agent, listen, root, until } from './harness.mjs';
import { startControl } from './tailscale-flow.mjs';

const profile = '/v1/home/profile';
const task = { title: 'Plan the workshop', step: 'Check dates', progress: 0.25 };
const bot = {
  id: 'pip', name: 'Pip', instructions: 'Take notes.', selection: null,
  profile: {
    shape: 'pebble', color: 'green', about: '', language: 'en', voice: { name: 'Pip', speed: 1 },
    tasks: [task], suggestions: [],
  },
};
const password = 'temporary skydocked cloud account';
const keyPath = '/v1/providers/openai/key';
const testKey = 'test-only-cloud-key-012345';
const configured = async (api) => (await api.call('GET', '/v1/providers')).api.find(({ provider }) => provider === 'openai').key.configured;

async function container(home, url, env, image) {
  const { ApiClient } = await import('../../dist/client.js');
  const name = 'verify-home-' + env.ORBIT_BOX_ID;
  const docker = (...args) => promisify(execFile)('docker', args, { env: { ...process.env, ...env }, timeout: 30_000 });
  // Mount over the image's private home. A runner with a different UID cannot traverse it to reach a nested mount.
  const boxHome = '/home/orbit';
  // The control plane and the container use loopback for the signing keys and API.
  await docker('create', '--name', name, '--network', 'host', '--cap-drop', 'ALL', '--security-opt', 'no-new-privileges', '--user', process.getuid() + ':' + process.getgid(),
    '--volume', home + ':' + boxHome, '--env', 'HOME=' + boxHome, '--env', 'AGENTD_HOME=' + boxHome,
    ...Object.keys(env).flatMap((key) => ['--env', key]), image);
  const agent = {
    home,
    async boot() {
      await docker('start', name);
      await until('the packaged box', () => fetch(url + '/healthz').then((response) => response.ok, () => false));
      this.client = ApiClient.local(home);
    },
    shutDown: () => docker('stop', name),
  };
  const stop = () => docker('rm', '--force', '--volumes', name);
  try {
    await agent.boot();
    return { agent, url, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function startBox(context, env) {
  const agent = new Agent({ ...context, managedAccountId: env.ORBIT_HOME_ACCOUNT_ID });
  const url = 'http://127.0.0.1:' + env.ORBIT_BOX_PORT;
  if (process.env.SKYDOCKED_HOME_TEST_IMAGE) return container(agent.home, url, env, process.env.SKYDOCKED_HOME_TEST_IMAGE);
  await agent.boot();
  const bridge = spawn(process.execPath, [join(root, 'docker/orbit-box-debian13/bridge.mjs')], {
    env: { ...env, HOME: agent.home, AGENTD_HOME: agent.home, ORBIT_RUN: agent.home },
    stdio: ['ignore', 'ignore', 'inherit'],
  });
  const closed = once(bridge, 'close');
  const stop = async () => {
    bridge.kill();
    await closed;
    await agent.shutDown();
  };
  try {
    await until('the box bridge', () => {
      if (bridge.exitCode !== null) throw new Error('the bridge exited');
      return fetch(url + '/healthz').then((response) => response.ok, () => false);
    });
    return { agent, url, stop };
  } catch (error) {
    await stop();
    throw error;
  }
}

async function testCloud(context) {
  await installCloud();
  const child = fork(join(cloudSource, 'test/home-stand-in.ts'));
  const closed = once(child, 'exit');
  const [service] = await Promise.race([once(child, 'message'), closed.then(() => { throw new Error('the test Cloud service stopped'); })]);
  const boxes = new Map();
  const starting = [];
  let failure;
  child.on('message', ({ env }) => {
    starting.push(startBox(context, env).then((box) => boxes.set(env.ORBIT_HOME_ACCOUNT_ID, box), (error) => { failure = error; }));
  });
  const post = (path, body, token) => fetch(service.url + '/v1/' + path, {
    method: 'POST', body: JSON.stringify(body), headers: token ? { authorization: 'Bearer ' + token } : {},
  });
  const signIn = (email) => post('home/login', { email, password });
  return {
    boxes, server: service.url,
    async enroll(email) {
      const account = await post('accounts', { email, password });
      assert.equal(account.status, 201);
      const { token } = await account.json();
      const checkout = await post('billing/checkout', { plan: 'starter' }, token);
      assert.equal(checkout.status, 201);
      const { url } = await checkout.json();
      assert.equal(new URL(url).origin, service.stripe);
      assert.equal((await fetch(url)).status, 200);
      assert.equal((await signIn(email)).status, 503);
    },
    async ready(count) {
      // Wait for the test host. Retrying passwords during a slow boot consumes the sign-in limit.
      await until('the account boxes to be ready', () => {
        if (failure) throw failure;
        return boxes.size === count;
      }, 45_000);
    },
    async login(email) {
      return until('a verified box connection', async () => {
        if (failure) throw failure;
        const response = await signIn(email);
        const data = await response.json();
        if (response.status === 503 && data.error === 'home_starting') {
          await delay(1000);
          return false;
        }
        assert.equal(response.status, 200, data.error);
        return data;
      });
    },
    async stop() {
      if (child.connected) child.disconnect();
      await closed;
      await Promise.all(starting);
      await Promise.all([...boxes.values()].map((box) => box.stop()));
    },
  };
}

async function privateBox(box) {
  const { signTicket } = await import('../../dist/boxes/ticket.js');
  const token = readFileSync(join(box.agent.home, 'token'), 'utf8').trim();
  const headers = { authorization: 'Bearer ' + token };
  for (const path of ['/desktop/vnc.html', '/v1/sessions']) {
    const response = await fetch(box.url + path, { headers });
    assert.equal(response.status, 401);
  }
  const socket = request(box.url + '/desktop/socket?ticket=' + signTicket(token), {
    headers: { Connection: 'Upgrade', Upgrade: 'websocket' }, signal: AbortSignal.timeout(3000),
  });
  const answer = once(socket, 'response');
  socket.end();
  const [response] = await answer;
  assert.equal(response.resume().statusCode, 401);
}

async function pairPhone(server, email) {
  const { tsImport } = await import('tsx/esm/api');
  const { createConnection } = await tsImport('../../apps/mobile/src/state/connection.ts', import.meta.url);
  const { memoryVault, randomBytes } = await tsImport('../../apps/mobile/test/helpers.ts', import.meta.url);
  const network = { offline: false };
  const phone = createConnection({
    vault: memoryVault(), randomBytes,
    async fetch(url, init) {
      if (network.offline) throw new TypeError('Phone offline');
      return fetch(url, init);
    },
  });
  await phone.signIn(server, email, password);
  const { current } = phone.store.get();
  assert.equal(current.status, 'connected');
  return { phone, client: current.client, network };
}

async function checkPhoneResult(client, run, marker) {
  const runs = await client.runs(run.routineId);
  assert.equal(runs.length, 1);
  const [seen] = runs;
  assert.equal(seen.id, run.id);
  assert.equal(seen.sessionId, run.sessionId);
  assert.equal(seen.startedAt, run.startedAt);
  assert.equal(seen.trigger, 'schedule');
  assert.equal(seen.outcome, 'completed');
  const replies = (await client.events(seen.sessionId, 0)).filter((event) => event.kind === 'assistant_message');
  assert.equal(replies.length, 1);
  assert.equal(replies[0].turnId, run.id);
  assert.deepEqual(replies[0].content, [{ type: 'text', text: marker }]);
}

async function joinFromPhone({ phone, client }, chat, desktop) {
  assert.deepEqual(await client.agents(), [{ id: bot.id, name: bot.name, sessionId: chat }]);
  assert.equal((await client.memories())[0].text, 'Friday workshop');
  assert.ok((await client.events(chat, 0)).some((event) => event.text === 'Laptopnotes'));
  const message = { text: 'Phonenotes', turnId: 'phone-retry' };
  assert.equal((await client.post(chat, message)).result, 'started');
  await until('the reply on the phone', async () => (await client.session(chat)).status === 'idle');
  assert.equal((await client.post(chat, message)).result, 'duplicate');
  assert.equal(await phone.forget(), true);
  assert.equal((await desktop.call('GET', '/v1/search?query=Phonenotes')).total, 1);
}

async function roundTrip(context, cloud) {
  const { ApiClient } = await import('../../dist/client.js');
  const { createPrivate, sessionPath } = await import('../../dist/home/account.js');
  const { step } = context;
  const email = 'desktop@example.com';
  const other = 'elsewhere@example.com';
  const desktop = new Agent(context);
  const laptop = new Agent(context);
  async function device(install, email) {
    const { account, token } = await cloud.login(email);
    createPrivate(install.home, sessionPath(install.home), { server: cloud.server, token });
    return { account, token, api: ApiClient.fromHome(install.home) };
  }
  const send = async (api, id, text) => {
    const path = '/v1/sessions/' + id;
    await api.call('POST', path + '/messages', { text });
    await until('the fake provider to finish', async () => (await api.call('GET', path)).status === 'idle');
  };
  await step('two test subscriptions each get a private workspace', async () => {
    await Promise.all([cloud.enroll(email), cloud.enroll(other)]);
    await cloud.ready(2);
  });
  const { account, token, api: first } = await step('a device connects through Cloud, the box bridge and agentd', () => device(desktop, email));
  assert.equal(cloud.boxes.size, 2);
  const box = cloud.boxes.get(account.id);
  await step('the dedicated box refuses ordinary relay and desktop access', () => privateBox(box));
  await step('opening the account before moving leaves it empty', async () => {
    assert.deepEqual(await first.call('GET', '/v1/home/revision'), { revision: 0 });
    assert.deepEqual((await first.call('GET', profile)).bots, []);
  });
  await step('managed Home reaches private hosts only through a connector that signs in through Cloud', async () => {
    const check = (host) => first.call('POST', '/v1/boxes/hosts/check', { name: 'lab', ...host });
    const network = async () => (await first.call('GET', '/v1/boxes/network')).network;
    const unlisted = { platform: 'pve', address: 'https://192.0.2.1:8006' };
    assert.deepEqual(await first.call('GET', '/v1/boxes'), { hosts: [] });
    await assert.rejects(check({ address: 'unix:///var/run/docker.sock' }), /Home runs in the cloud/);
    assert.equal((await network()).connected, false);
    await assert.rejects(check(unlisted), /Start the connector/);
    const { runConnector } = await import('../../dist/home/network.js');
    const lines = [];
    const stop = new AbortController();
    const running = runConnector({ folder: desktop.home, server: cloud.server, token, signal: stop.signal, log: (line) => lines.push(line) });
    try {
      await until('the connector', async () => (await network()).connected);
      await assert.rejects(check(unlisted));
      assert.ok(lines.includes('Refused: 192.0.2.1:8006 is not allowed on this computer.'), lines.join(' '));
    } finally {
      stop.abort();
      await running;
    }
  });
  const vaultPath = '/v1/home/vault';
  const clientId = crypto.randomUUID();
  const vault = (api, input, client = clientId) => api.call('POST', vaultPath, { client, input });
  const unlock = { action: 'unlock', passphrase: 'synthetic vault passphrase' };
  let grant;
  await step('managed Home identifies its placement and keeps the encrypted Vault separate from Bots', async () => {
    const access = await first.call('GET', '/v1/home/capabilities');
    assert.equal(access.deployment, 'managed');
    assert.equal(access.boxes, true);
    assert.equal(access.byoBoxes, true);
    assert.equal(access.vault, true);
    assert.ok(Array.isArray((await first.call('GET', '/v1/byo-boxes')).clouds));
    grant = await vault(first, unlock);
    await vault(first, { ...grant, action: 'add', entry: { category: 'login', title: 'Travel', password: 'synthetic-login-only' } });
    await assert.rejects(vault(first, { ...grant, action: 'list' }, crypto.randomUUID()), /403/);
    const overview = await vault(first, { ...grant, action: 'list' });
    assert.equal(overview.entries[0].title, 'Travel');
    assert.ok(!JSON.stringify(overview).includes('synthetic-login-only'));
  });
  const realSlot = process.env.SKYDOCKED_HOME_TEST_REAL_SLOT === '1';
  const marker = 'overnight-' + crypto.randomUUID();
  let chat, plan, event, previous;
  await step('desktop moves its chat, memory, task and routines, then shuts down', async () => {
    await desktop.boot();
    const local = ApiClient.local(desktop.home);
    await local.call('PUT', keyPath, { value: 'test-only-local-key-012345' });
    assert.equal(await configured(local), true);
    chat = (await local.call('POST', '/v1/sessions', {})).id;
    await send(local, chat, 'Desknotes');
    await local.call('POST', '/v1/memories', { text: 'Friday workshop' });
    plan = await local.call('POST', '/v1/routines', { title: 'Daily notes', prompt: `${marker}\nrecall ${marker}`, schedule: { kind: 'interval', everySeconds: realSlot ? 60 : 86400 } });
    event = await local.call('POST', '/v1/routines', { title: 'On delivery', prompt: 'Review', schedule: { kind: 'event', source: { kind: 'webhook' } } });
    const path = '/v1/routines/' + event.id;
    previous = await local.call('POST', path + '/run');
    await until('the local run to finish', async () => (await local.call('GET', path + '/runs')).runs[0]?.outcome === 'completed');
    await local.call('PUT', '/v1/agents', { agents: [{ id: bot.id, name: bot.name, instructions: bot.instructions, sessionId: chat }] });
    const move = { server: cloud.server, token, accountId: account.id, bots: [bot], byBot: { pip: chat }, botByRoutine: { [plan.id]: 'pip', [event.id]: 'pip' } };
    assert.deepEqual(await local.call('POST', '/v1/home/move', move), { ok: true });
    await assert.rejects(local.call('POST', '/v1/memories', { text: 'stale' }), /409/);
    assert.equal((await first.call('GET', profile)).byBot.pip, chat);
    await desktop.shutDown();
  });
  await step('a provider key stays local until the owner sets up a separate one on the box', async () => {
    assert.equal(await configured(first), false);
    const saved = await first.call('PUT', keyPath, { value: testKey });
    assert.equal(saved.key.configured, true);
    assert.equal(saved.models[0].id, 'gpt-5.5');
    assert.equal(JSON.stringify(saved).includes(testKey), false);
  });
  const tailscale = async (api) => (await api.call('GET', '/v1/connectors')).connectors.find(({ name }) => name === 'tailscale');
  const tailnetFolders = () => readdirSync(join(box.agent.home, 'tailscale'));
  await step('Tailscale connects on the box, after a sign-in on the device', async () => {
    await first.call('POST', '/v1/connectors', { preset: 'tailscale', values: {} });
    const { connector } = await first.call('POST', '/v1/connectors/tailscale/login', {});
    assert.equal((await fetch(connector.login.url)).status, 200);
    const { server, tools } = await until('the box to join the tailnet', async () => {
      const seen = await tailscale(first);
      return seen.status === 'connected' && seen;
    });
    assert.deepEqual(server.accounts.map(({ status, tailnet }) => [status, tailnet]), [['connected', 'skydocked-test.ts.net']]);
    assert.ok(tools.length > 0);
    assert.equal(tailnetFolders().length, 1);
  });
  const history = '/v1/routines/' + plan.id + '/runs';
  const mobile = process.env.SKYDOCKED_HOME_TEST_MOBILE === '1' && await step('pair the iPhone client before the slot', () => pairPhone(cloud.server, email));
  if (mobile) {
    assert.equal((await mobile.client.overview()).configured.provider, 'fake');
    assert.deepEqual(await mobile.client.runs(plan.id), []);
    mobile.network.offline = true;
    await assert.rejects(mobile.client.runs(plan.id));
    assert.equal(mobile.phone.store.get().reach.status, 'offline');
  }
  const due = realSlot ? plan.nextRunAt : new Date(Date.now() - 1000).toISOString();
  if (realSlot) {
    assert.ok(Date.parse(due) > Date.now());
    await delay(Date.parse(due) - Date.now());
  } else {
    const db = new Database(join(box.agent.home, 'agentd.sqlite'));
    try {
      db.prepare('UPDATE routines SET next_run_at = ? WHERE id = ?').run(due, plan.id);
    } finally {
      db.close();
    }
  }
  const scheduled = await step('Home runs the scheduled slot once with the desktop daemon stopped', async () => {
    await until('scheduled run', async () => (await box.agent.client.call('GET', history)).runs[0]?.outcome === 'completed');
    const { runs } = await box.agent.client.call('GET', history);
    assert.equal(runs.length, 1);
    assert.equal(runs[0].scheduledFor, due);
    assert.equal(runs[0].reply, marker);
    return runs[0];
  });
  if (mobile) await step(`phone reconnects at ${new Date().toISOString()} for ${marker} run ${scheduled.id} due ${due}, started ${scheduled.startedAt}`, async () => {
    assert.equal(mobile.phone.store.get().reach.status, 'offline');
    mobile.network.offline = false;
    await checkPhoneResult(mobile.client, scheduled, marker);
    assert.equal(mobile.phone.store.get().reach.status, 'online');
  });
  const second = await step('a fresh laptop reads the same work and saves an edit', async () => {
    const { api } = await device(laptop, email);
    const saved = await api.call('GET', profile);
    assert.deepEqual(await api.call('GET', '/v1/home/revision'), { revision: saved.revision });
    assert.equal(await configured(api), true);
    assert.equal(saved.byBot.pip, chat);
    assert.equal(saved.botByRoutine[plan.id], 'pip');
    assert.equal(saved.botByRoutine[event.id], 'pip');
    assert.deepEqual(saved.bots[0].profile.tasks, [task]);
    assert.equal((await api.call('GET', '/v1/search?query=Desknotes')).total, 1);
    assert.equal((await api.call('GET', '/v1/memories')).memories[0].text, 'Friday workshop');
    await send(api, chat, 'Laptopnotes');
    const updated = { ...bot.profile, tasks: [{ ...task, step: 'Send invitations', progress: 0.75 }] };
    await api.call('PUT', profile, { revision: saved.revision, bots: [{ ...bot, name: 'Pip on the laptop', profile: updated }] });
    return api;
  });
  await step('the laptop sees event history, with its local-only trigger paused', async () => {
    const path = '/v1/routines/' + event.id;
    const moved = await second.call('GET', path);
    assert.equal(moved.paused, true);
    assert.equal(moved.nextRunAt, null);
    assert.equal((await second.call('GET', path + '/runs')).runs[0].sessionId, previous.sessionId);
    const baseUpdatedAt = moved.updatedAt;
    await assert.rejects(second.call('PATCH', path, { baseUpdatedAt, paused: false }), /409.*event/i);
    const timed = await second.call('PATCH', path, { baseUpdatedAt, schedule: plan.schedule, paused: false });
    assert.ok(timed.nextRunAt);
    await assert.rejects(first.call('PATCH', path, { baseUpdatedAt, paused: true }), /409/);
  });
  await step('a restart keeps the changes and refuses a stale edit', async () => {
    await box.agent.shutDown();
    await assert.rejects(first.call('GET', profile), /503/);
    if (mobile) {
      await assert.rejects(mobile.client.runs(plan.id));
      assert.equal(mobile.phone.store.get().reach.status, 'offline');
    }
    await box.agent.boot();
    const back = ApiClient.fromHome(desktop.home);
    const current = await until('the restarted bridge to accept new grants', () => back.call('GET', profile).catch(async (error) => {
      if (!error.message.includes('503')) throw error;
      await delay(500);
      return false;
    }));
    await assert.rejects(vault(back, { ...grant, action: 'list' }), /403/);
    grant = await vault(back, unlock);
    assert.equal((await vault(back, { ...grant, action: 'list' })).entries[0].title, 'Travel');
    await until('the box to join the tailnet again without a sign-in', async () => (await tailscale(back)).status === 'connected');
    assert.equal(current.bots[0].name, 'Pip on the laptop');
    assert.deepEqual(current.bots[0].profile.tasks, [{ ...task, step: 'Send invitations', progress: 0.75 }]);
    assert.deepEqual((await back.call('GET', '/v1/routines/' + event.id)).schedule, plan.schedule);
    assert.equal(await configured(back), true);
    assert.equal(current.byBot.pip, chat);
    assert.equal((await back.call('GET', '/v1/search?query=Laptopnotes')).total, 1);
    assert.equal((await back.call('GET', history)).runs.length, 1);
    await back.call('PUT', profile, { revision: current.revision, bots: [bot] });
    await assert.rejects(second.call('PUT', profile, { revision: current.revision, bots: [{ ...bot, name: 'Out of date' }] }), /409/);
    await second.call('DELETE', '/v1/home/session');
    await assert.rejects(second.call('GET', profile), /401/);
    assert.equal((await back.call('GET', profile)).bots[0].name, bot.name);
  });
  if (mobile) {
    await step('the reconnected phone sees the same scheduled result once', async () => {
      await checkPhoneResult(mobile.client, scheduled, marker);
      assert.equal(mobile.phone.store.get().reach.status, 'online');
    });
    await step('the iPhone client opens the laptop chat and a retried message reaches the desktop once', () =>
      joinFromPhone(mobile, chat, first));
  }
  await step('a headless client signs in without a local daemon and sees the same chat and memory', async () => {
    const terminal = new Agent(context);
    const login = promisify(execFile)(process.execPath, ['dist/cli.js', 'home', 'login', cloud.server, email], {
      cwd: root, env: { HOME: terminal.home, AGENTD_HOME: terminal.home, PATH: process.env.PATH }, timeout: 30_000,
    });
    login.child.stdin.end(password + '\n');
    assert.ok((await login).stdout.includes(email));
    assert.ok((await terminal.cli('home', 'status')).includes(email));
    assert.ok((await terminal.cli('sessions')).includes(chat));
    assert.match(await terminal.cli('memory', 'search', 'workshop'), /Friday workshop/);
    await terminal.cli('home', 'logout');
    assert.equal((await first.call('GET', profile)).byBot.pip, chat);
  });
  await step('removing the Tailscale account on the device signs the box out of the tailnet', async () => {
    const [{ id }] = (await tailscale(first)).server.accounts;
    await first.call('DELETE', '/v1/connectors/tailscale/accounts/' + id);
    await until('the keys to go', () => tailnetFolders().length === 0);
  });
  await step('another account sees no chat, bots, memory or routines', async () => {
    const { api } = await device(new Agent(context), other);
    await assert.rejects(vault(api, { ...grant, action: 'list' }), /403/);
    assert.deepEqual(await vault(api, { action: 'status' }), { initialized: false });
    assert.equal(await configured(api), false);
    assert.deepEqual((await api.call('GET', profile)).bots, []);
    assert.deepEqual((await api.call('GET', '/v1/memories')).memories, []);
    assert.deepEqual((await api.call('GET', '/v1/routines')).routines, []);
    await assert.rejects(api.call('GET', '/v1/sessions/' + chat), /404/);
  });
  await step('the owner can remove the provider key', async () => {
    await first.call('DELETE', keyPath);
    assert.equal(await configured(first), false);
  });
}

export const homeFlow = {
  name: 'home',
  async run(context) {
    const provider = await listen(async (req, res) => {
      if (req.url !== '/v1/models' || req.headers.authorization !== 'Bearer ' + testKey) return res.writeHead(401).end();
      res.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify({ data: [{ id: 'gpt-5.5' }] }));
    });
    const config = { providers: [{ kind: 'openai', baseURL: provider.url + '/v1' }] };
    let control, cloud;
    try {
      control = await context.step('Tailscale control server starts', startControl);
      cloud = await testCloud({ ...context, config: { ...config, tailscaleControlUrl: control.address } });
      await roundTrip({ ...context, config }, cloud);
    } finally {
      provider.close();
      await cloud?.stop();
      await control?.close();
    }
  },
};
