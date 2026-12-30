import { request } from 'node:http';
import { it } from 'vitest';
import { DockerEngine } from './docker-engine.js';
import { FakeClouds, FLY_TOKEN, HETZNER_TOKEN } from './fake-clouds.js';
import { GITHUB_TOKEN, MockGitHub } from './mock-github.js';
import { MockHttpMcp } from './mock-http-mcp.js';

it('requires the Docker method and complete route before changing a volume or container', async ({ expect, onTestFinished }) => {
  const engine = await DockerEngine.start();
  onTestFinished(engine.close);
  const send = (method: string, path: string, body?: object) => new Promise((resolve, reject) => {
    request({ method, path: '/v1.41' + path, socketPath: engine.socket }, (response) => {
      response.resume();
      resolve(response.statusCode);
    }).on('error', reject).end(JSON.stringify(body));
  });
  engine.volumes.set('data', {});
  expect(await send('GET', '/volumes/data')).toBe(404);
  expect(engine.volumes.has('data')).toBe(true);
  expect(await send('DELETE', '/volumes/data')).toBe(204);
  expect(engine.volumes.has('data')).toBe(false);
  expect(await send('POST', '/containers/create?name=demo', { HostConfig: { PortBindings: {} } })).toBe(201);
  expect(await send('POST', '/containers/demo/strat')).toBe(404);
  expect(await send('GET', '/containers/demo/start')).toBe(404);
  expect(await send('DELETE', '/containers/demo/start')).toBe(404);
  expect(engine.only().state).toBe('created');
  expect(await send('POST', '/containers/demo/start')).toBe(204);
  expect(engine.only().state).toBe('running');
  expect(await send('POST', '/containers/demo/stop')).toBe(204);
  expect(engine.only().state).toBe('exited');
  expect(await send('DELETE', '/containers/demo')).toBe(204);
  expect(engine.containers.size).toBe(0);
});

it('keeps Fly apps and machines intact on lookups and unknown actions', async ({ expect }) => {
  const clouds = new FakeClouds();
  const send = (method: string, path = '') => clouds.fetch('https://api.machines.dev/v1/apps/demo' + path, { method, headers: { authorization: 'FlyV1 ' + FLY_TOKEN } });
  const machine = { id: 'one', state: 'started', region: 'iad', config: {} };
  clouds.apps.push({ name: 'demo', network: 'demo', secrets: {}, ips: [], volumes: [], machines: [] });
  expect((await send('GET')).status).toBe(200);
  expect(clouds.apps).toHaveLength(1);
  clouds.apps[0]!.machines.push(machine);
  expect((await send('GET', '/machines/one')).status).toBe(200);
  expect((await send('POST', '/machines/one/stpo')).status).toBe(404);
  expect((await send('POST', '/machines/one/stop/extra')).status).toBe(404);
  expect(machine.state).toBe('started');
  expect((await send('POST', '/machines/one/stop')).status).toBe(200);
  expect(machine.state).toBe('stopping');
  expect((await send('DELETE', '?force=true')).status).toBe(202);
  expect(clouds.apps).toHaveLength(0);
});

it('changes a Hetzner server only on explicit action and delete requests', async ({ expect }) => {
  const clouds = new FakeClouds();
  const send = (method: string, path = '') => clouds.fetch('https://api.hetzner.cloud/v1/servers/1' + path, { method, headers: { authorization: 'Bearer ' + HETZNER_TOKEN } });
  clouds.servers.push({ id: 1, name: 'demo', status: 'running', labels: {}, server_type: {}, location: {}, userData: '', firewalls: [] });
  expect((await send('GET')).status).toBe(200);
  expect((await send('POST', '/actions/typo')).status).toBe(404);
  expect((await send('DELETE', '/actions/shutdown')).status).toBe(404);
  expect(clouds.servers[0]?.status).toBe('running');
  expect((await send('POST', '/actions/shutdown')).status).toBe(201);
  expect(clouds.servers[0]?.status).toBe('stopping');
  expect((await send('DELETE')).status).toBe(200);
  expect(clouds.servers).toHaveLength(0);
});

it('changes the GitHub page tag when only the last entry changes', async ({ expect }) => {
  const github = await MockGitHub.start();
  const get = (tag = '') => fetch(github.url + '/repos/ana/site/issues', { headers: { authorization: 'Bearer ' + GITHUB_TOKEN, 'if-none-match': tag } });
  const prefix = 'x'.repeat(3000);
  github.set('/issues', [prefix, 'old']);
  const first = await get();
  expect(first.status).toBe(200);
  const tag = first.headers.get('etag')!;
  github.set('/issues', [prefix, 'new']);
  const changed = await get(tag);
  expect(changed.status).toBe(200);
  expect(await changed.json()).toEqual([prefix, 'new']);
  const next = changed.headers.get('etag')!;
  expect(next).not.toBe(tag);
  expect((await get(next)).status).toBe(304);
});

it('rejects an unknown MCP method without recording a tool call', async ({ expect }) => {
  const mock = await MockHttpMcp.start({ sessions: false });
  const send = async (method: string) => (await fetch(mock.url, {
    method: 'POST', body: JSON.stringify({ jsonrpc: '2.0', id: 7, method, params: { name: 'read_note' } }),
  })).json();
  expect(await send('tools/typo')).toMatchObject({ jsonrpc: '2.0', id: 7, error: { code: -32601 } });
  expect(mock.calls).toEqual([]);
  expect(await send('tools/call')).toMatchObject({ id: 7, result: { content: [{ text: 'read_note ran' }] } });
  expect(mock.calls).toEqual(['read_note']);
});
