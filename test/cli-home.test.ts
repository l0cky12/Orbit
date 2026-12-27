import { existsSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { it } from 'vitest';
import { ApiClient } from '../src/client.js';
import { loadAccount, sessionPath } from '../src/home/account.js';
import { startHomeGateway } from '../src/home/gateway.js';
import { listen } from '../src/http.js';
import { finished, makeHome, onFileFinished, runCli, startCli, startInProcess, type Home } from './helpers.js';

const email = 'owner@example.net';
const password = 'a private test password';

function withPassword(home: Home, ...args: string[]) {
  const child = startCli(home, ['home', ...args]);
  child.stdin.end(password + '\n');
  return finished(child);
}

it('uses one private Home on two successive CLI devices while status and doctor still check the local daemon', async ({ expect }) => {
  const host = makeHome();
  const { daemon } = await startInProcess(host);
  const init = await withPassword(host, 'init', email, '0');
  expect(init).toMatchObject({ code: 0, stderr: '' });
  expect(init.stdout).not.toContain(password);
  expect((await withPassword(host, 'init', 'other@example.net', '0')).code).toBe(1);
  const gateway = await startHomeGateway(loadAccount(host.path), daemon);
  if (!gateway) throw new Error('gateway disabled');
  onFileFinished(async () => gateway.close());

  const first = makeHome();
  const loggedIn = await withPassword(first, 'login', gateway.url, email);
  expect(loggedIn).toMatchObject({ code: 0, stderr: '' });
  const path = join(first.path, 'home-session.json');
  const saved = readFileSync(path, 'utf8');
  const { token } = JSON.parse(saved) as { token: string };
  expect(statSync(path).mode & 0o777).toBe(0o600);
  for (const secret of [password, daemon.token]) expect(saved).not.toContain(secret);
  for (const secret of [password, daemon.token, token]) expect(loggedIn.stdout).not.toContain(secret);
  expect((await runCli(first, 'home', 'status')).stdout).toContain(email);
  const api = ApiClient.fromHome(first.path);
  const session = await runCli(first, 'new', 'test across devices');
  expect(session).toMatchObject({ code: 0, stderr: '' });
  expect((await runCli(first, 'send', session.stdout.trim(), 'hello')).stdout).toContain('[turn completed]');
  expect((await runCli(first, 'memory', 'add', 'The meeting is on Thursday')).code).toBe(0);
  expect((await runCli(first, 'home', 'logout')).code).toBe(0);
  expect(existsSync(path)).toBe(false);
  await expect(api.call('GET', '/v1/health')).rejects.toThrow('401');

  const next = makeHome();
  await startInProcess(next);
  expect((await withPassword(next, 'login', gateway.url, email)).code).toBe(0);
  expect((await runCli(next, 'sessions')).stdout).toContain('test across devices');
  expect((await runCli(next, 'memory', 'search', 'Thursday')).stdout).toContain('The meeting is on Thursday');
  expect(JSON.parse((await runCli(next, 'status', '--json')).stdout)).toMatchObject({ state: 'running', counts: { sessions: 0 } });
  expect((await runCli(next, 'home', 'logout')).code).toBe(0);
  expect((await runCli(next, 'sessions')).stdout).toBe('');
  expect((await runCli(next, 'home', 'status')).stdout).toContain('Not signed in');
  expect((await withPassword(next, 'login', gateway.url, email)).code).toBe(0);
  gateway.close();
  expect((await runCli(next, 'sessions')).code).toBe(1);
  expect((await runCli(next, 'doctor')).code).toBe(0);
  expect((await runCli(next, 'home', 'logout')).stderr).toContain('Signed out locally');
  expect((await runCli(next, 'sessions')).code).toBe(0);
});

it('explains Cloud setup on a headless machine without saving an incomplete sign-in', async ({ expect }) => {
  const home = makeHome();
  const server = createServer();
  const url = await listen(server, 0);
  onFileFinished(async () => server.close());
  for (const [status, error, message] of [
    [402, 'no_plan', 'Choose a plan'],
    [409, 'quota_reached', 'one free box'],
    [402, 'payment_due', 'payment details'],
    [402, 'box_suspended', 'kept your files'],
    [503, 'home_starting', 'starting your workspace'],
    [503, 'home_failed', 'unavailable'],
    [503, 'home_unavailable', 'unavailable'],
    [503, 'other', 'HTTP 503'],
  ] as const) {
    server.once('request', (_, response) => response.writeHead(status).end(JSON.stringify({ error, message: 'untrusted answer' })));
    const result = await withPassword(home, 'login', url, email);
    expect(result.code).toBe(1);
    expect(result.stderr).toContain(message);
    expect(result.stderr).not.toContain('untrusted answer');
    expect(existsSync(sessionPath(home.path))).toBe(false);
  }
});

it('rejects passwords in arguments, unsafe server origins and redirects before saving a session', async ({ expect }) => {
  const home = makeHome();
  const attempts: string[] = [];
  const server = createServer((request, response) => {
    attempts.push(request.url ?? '');
    if (request.url === '/v1/home/login') response.writeHead(307, { location: '/elsewhere' });
    response.end();
  });
  const url = await listen(server, 0);
  onFileFinished(async () => server.close());
  const argv = await runCli(home, 'home', 'login', url, email, password);
  expect(argv.code).toBe(1);
  expect(argv.stderr).not.toContain(password);
  for (const server of ['http://example.com', 'http://localhost:7721', 'http://127.1', 'http://2130706433', 'https://user@example.com', url + '/path', url + '?query', url + '#fragment']) {
    expect((await withPassword(home, 'login', server, email)).stderr).toContain('HTTPS');
  }
  expect((await withPassword(home, 'login', url, email)).code).toBe(1);
  expect(attempts).toEqual(['/v1/home/login']);
  expect(existsSync(join(home.path, 'home-session.json'))).toBe(false);
});
