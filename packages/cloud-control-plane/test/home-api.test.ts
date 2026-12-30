import { createServer } from 'node:http';
import { once } from 'node:events';
import { gzipSync } from 'node:zlib';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import { createRemoteJWKSet } from 'jose';
import { expect, it, onTestFinished, vi } from 'vitest';
import { connectVerifier } from '../src/connect-token.ts';
import { baseEnv } from './env.ts';
import { PASSWORD, start } from './harness.ts';
import { serve } from './server.ts';

const email = 'ada@example.com';
const credentials = { email, password: PASSWORD };
type Login = { account: { id: string; email: string }; token: string };

it('separates Cloud management credentials, workspace sessions and ordinary box connections', async () => {
  const { ask, customer, service, provider } = await start();
  const ada = await customer(email);
  const enter = (password = PASSWORD) => ask<Login>('POST', '/v1/home/login', '', { ...credentials, password });
  expect((await enter('incorrect')).status).toBe(401);
  expect((await enter()).status).toBe(402);
  expect(provider.calls).toEqual([]);
  let ready = false;
  const box = await serve((method, url) => {
    if (method === 'POST' && url.pathname === '/v1/sessions/follow-ups/pause') return { body: { paused: true } };
    expect([method, url.pathname]).toEqual(['GET', '/v1/health']);
    return ready ? { body: { status: 'ok' } } : { status: 401 };
  });
  onTestFinished(() => box.close());
  provider.createBox = async () => ({ url: box.url });
  await ada.subscribe('starter');
  expect((await enter()).status).toBe(503);
  await service.boxes.idle();
  expect((await enter()).status).toBe(503);
  ready = true;
  const { body, status } = await enter();
  expect(status).toBe(200);
  expect(body).toEqual({ account: { id: expect.any(String), email }, token: expect.stringMatching(/^oh_[\w-]{43}$/) });
  expect((await ask('GET', '/v1/home/account', body.token)).body).toEqual({ account: body.account });
  expect((await ask('GET', '/v1/home/account', ada.token)).status).toBe(401);
  expect((await ask('GET', '/v1/home/profile', ada.token)).status).toBe(401);
  expect((await ask('GET', '/v1/home/account')).status).toBe(401);
  expect((await ask('DELETE', '/v1/home/session', body.token)).body).toEqual({ ok: true });
  expect((await ask('GET', '/v1/home/account', body.token)).status).toBe(401);
  expect((await ask('GET', '/v1/account', ada.token)).status).toBe(200);
});

it('passes gzip through only for negotiated Library transfers and rejects unexpected encodings', async () => {
  const { ask, send, customer, service, provider } = await start();
  const ada = await customer(email);
  await ada.subscribe('starter');
  const box = createServer((request, response) => {
    if (request.url === '/v1/health') return response.end('{"status":"ok"}');
    const gzip = request.headers['accept-encoding'] === 'gzip';
    const body = Buffer.from('Library text');
    if (gzip || request.url?.includes('unexpected')) {
      response.writeHead(200, { 'content-encoding': 'gzip', 'content-type': 'application/octet-stream' });
      return response.end(gzipSync(body));
    }
    response.writeHead(200, { 'content-type': 'application/octet-stream', 'content-length': body.length });
    response.end(body);
  });
  box.listen(0, '127.0.0.1');
  await once(box, 'listening');
  onTestFinished(() => { box.close(); box.closeAllConnections(); });
  provider.createBox = async () => ({ url: 'http://127.0.0.1:' + (box.address() as AddressInfo).port });
  const login = () => ask<Login>('POST', '/v1/home/login', '', credentials);
  await login();
  await service.boxes.idle();
  const { body: { token } } = await login();
  const read = (path: string, encoding = 'gzip') => send('GET', path, token, undefined, { 'accept-encoding': encoding });
  for (const route of ['content', 'preview']) {
    const response = await read('/v1/library/' + route + '?path=file.txt');
    expect(response.headers.get('content-encoding')).toBe('gzip');
    expect(await response.text()).toBe('Library text');
  }
  for (const response of [await read('/v1/agents'), await read('/v1/library/content?path=file.txt', 'gzip, deflate')]) {
    expect(response.headers.has('content-encoding')).toBe(false);
    expect(response.headers.get('content-length')).toBe('12');
    expect(await response.text()).toBe('Library text');
  }
  expect((await read('/v1/library/content?path=unexpected.txt', 'identity')).status).toBe(503);
});

it('uses an account-bound, single-request grant and closes only that device’s stream on sign-out', async () => {
  const { ask, send, customer, service, provider } = await start();
  const users = [await customer(email), await customer('bob@example.com')];
  for (const user of users) await user.subscribe('starter');
  const checks = new Map<string, ReturnType<typeof connectVerifier>>();
  const keys = createRemoteJWKSet(new URL('/.well-known/jwks.json', service.url));
  const requests: string[] = [];
  const pausedAccounts: string[] = [];
  provider.createBox = async (id) => {
    vi.useFakeTimers({ now: Date.now() - 60_000, toFake: ['Date'] });
    const verify = connectVerifier({ issuer: baseEnv.PUBLIC_ORIGIN, boxId: id, keys });
    vi.useRealTimers();
    checks.set(id, verify);
    const box = createServer(async (request, response) => {
      const token = request.headers.authorization?.slice(7) ?? '';
      const route = request.method + ' ' + request.url;
      const { accountId } = await verify(token, route);
      if (route === 'GET /v1/health') return response.end('{"status":"ok"}');
      requests.push(route);
      expect(request.headers.cookie).toBeUndefined();
      expect(request.headers['x-forwarded-host']).toBeUndefined();
      expect(token.startsWith('oh_')).toBe(false);
      await expect(verify(token, route)).rejects.toThrow('already used');
      if (route === 'POST /v1/sessions/follow-ups/pause') {
        pausedAccounts.push(accountId);
        return response.end('{"paused":true}');
      }
      if (request.url === '/v1/stream') {
        response.writeHead(200, { 'content-type': 'text/event-stream' });
        response.write('data: ' + request.headers['last-event-id'] + '\n\n');
        return;
      }
      response.writeHead(200, { 'content-type': 'application/json', 'set-cookie': 'never=forward' });
      response.end(JSON.stringify({ accountId, data: await text(request) }));
    });
    box.listen(0, '127.0.0.1');
    await once(box, 'listening');
    onTestFinished(() => { box.close(); box.closeAllConnections(); });
    return { url: 'http://127.0.0.1:' + (box.address() as AddressInfo).port };
  };
  async function login(email: string) {
    const open = () => ask<Login>('POST', '/v1/home/login', '', { email, password: PASSWORD });
    const result = await open();
    if (result.status === 200) return result.body;
    expect(result.status).toBe(503);
    await service.boxes.idle();
    return (await open()).body;
  }
  const a = await login(email);
  const b = await login('bob@example.com');
  const laptop = await login(email);
  expect(checks.size).toBe(2);
  expect(a.account).not.toEqual(b.account);
  expect(laptop.account).toEqual(a.account);
  for (const { account, token } of [a, b, laptop]) {
    const reply = await send('POST', '/v1/sessions', token, { title: 'chat' }, { cookie: 'secret', 'x-forwarded-host': 'unknown' });
    expect(reply.headers.has('set-cookie')).toBe(false);
    expect(await reply.json()).toEqual({ accountId: account.id, data: '{"title":"chat"}' });
  }
  for (const path of ['/v1/account', '/v1/boxes', '/v1/sessions/current', '/v1/billing/portal']) {
    expect((await send('POST', path, a.token)).status).toBe(404);
  }
  const stream = await send('GET', '/v1/stream', a.token, undefined, { 'last-event-id': '13' });
  const reader = stream.body!.getReader();
  expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: 13\n\n');
  expect((await ask('DELETE', '/v1/home/session', a.token)).status).toBe(200);
  await expect(reader.read()).rejects.toThrow();
  expect((await ask('GET', '/v1/agents', a.token)).status).toBe(401);
  expect((await ask('GET', '/v1/agents', laptop.token)).body).toMatchObject({ accountId: a.account.id });
  expect(requests).toEqual(['POST /v1/sessions', 'POST /v1/sessions', 'POST /v1/sessions', 'GET /v1/stream', 'POST /v1/sessions/follow-ups/pause', 'GET /v1/agents']);
  expect(pausedAccounts).toEqual([a.account.id]);
});
