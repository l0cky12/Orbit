import { once } from 'node:events';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { describe, it } from 'vitest';
import { startDaemon } from '../src/daemon.js';
import { makeHome, onFileFinished, type Home } from './helpers.js';

const TOKEN = 'ocs_stand-in-session-token-0123456789';
const CONNECT = 'aGVhZGVy.cGF5bG9hZA.c2lnbmF0dXJl';
const ACCOUNT = {
  email: 'ada@example.com',
  plan: 'pro',
  standing: 'good',
  quota: 3,
  endsAt: null,
  plans: [{ id: 'pro', name: 'Pro', boxes: 3 }],
  boxes: [
    { id: 'b1', name: 'Box 1', status: 'running', createdAt: '2026-12-25T10:00:00.000Z' },
    { id: 'b2', name: 'Skydocked Home', status: 'running', createdAt: '2026-12-25T10:00:00.000Z', isHome: true },
  ],
};

type Answer = [status: number, body: unknown];

async function skydockedCloud(answers: Record<string, Answer> = {}) {
  const seen: { line: string; authorization: string | undefined; body: unknown }[] = [];
  const routes: Record<string, Answer> = {
    'POST /v1/sessions': [201, { token: TOKEN, account: ACCOUNT }],
    'POST /v1/accounts': [201, { token: TOKEN, account: ACCOUNT }],
    'DELETE /v1/sessions/current': [200, { signedOut: true }],
    'GET /v1/account': [200, { ...ACCOUNT, internal: 'not for the window' }],
    'POST /v1/billing/checkout': [201, { url: 'https://checkout.stripe.com/c/pay/cs_1#fragment' }],
    'POST /v1/boxes/b1/connect': [201, { url: 'https://orbit-box-b1.fly.dev', token: CONNECT, expiresAt: '2026-12-25T10:02:00.000Z' }],
    ...answers,
  };
  const server = createServer(async (request, response) => {
    const line = `${request.method} ${request.url}`;
    seen.push({ line, authorization: request.headers.authorization, body: request.method === 'POST' ? await json(request) : undefined });
    const [status, body] = routes[line] ?? [404, { error: 'not_found', message: 'There is nothing here.' }];
    response.writeHead(status, { 'content-type': 'application/json' }).end(JSON.stringify(body));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onFileFinished(async () => {
    server.closeAllConnections();
    server.close();
  });
  return { url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`, seen, routes };
}

async function daemonFor(home: Home) {
  const daemon = await startDaemon(home.path, { keychain: 'encrypted-file' });
  let stopped: Promise<void> | undefined;
  const stop = () => (stopped ??= daemon.stop());
  onFileFinished(stop);
  const ask = async (method: string, body?: unknown) => {
    const response = await fetch(`${daemon.url}/v1/cloud`, {
      method,
      headers: { authorization: `Bearer ${daemon.token}` },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    return { status: response.status, body: (await response.json()) as { state?: string; error?: string; open?: string | null; view?: unknown } };
  };
  return { view: () => ask('GET'), act: (action: unknown) => ask('POST', action), stop };
}

const signIn = { kind: 'sign_in', email: 'ada@example.com', password: 'correct horse battery' };

function filesIn(folder: string): string[] {
  return readdirSync(folder, { recursive: true, encoding: 'utf8' }).map((name) => join(folder, name)).filter((path) => statSync(path).isFile());
}

describe.concurrent('Skydocked Cloud', () => {
  it('is off until config.json has its address', async ({ expect }) => {
    const daemon = await daemonFor(makeHome());
    expect(await daemon.view()).toEqual({ status: 200, body: { state: 'not_configured' } });
    expect((await daemon.act(signIn)).body.error).toMatch(/set cloudUrl in config\.json/);
  });

  it('keeps the session in the keychain over a restart, and never as plain text or in an answer', async ({ expect }) => {
    const cloud = await skydockedCloud();
    const home = makeHome({ cloudUrl: cloud.url });
    const first = await daemonFor(home);
    expect(await first.view()).toEqual({ status: 200, body: { state: 'signed_out' } });
    const signedIn = await first.act(signIn);
    expect(signedIn).toEqual({ status: 200, body: { view: { state: 'signed_in', account: ACCOUNT }, open: null } });
    await first.stop();
    const leaks = filesIn(home.path).filter((path) => /ocs_stand-in|correct horse/.test(readFileSync(path, 'latin1')));
    expect(leaks).toEqual([]);
    const second = await daemonFor(home);
    expect(await second.view()).toEqual({ status: 200, body: { state: 'signed_in', account: ACCOUNT } });
    expect(cloud.seen.at(-1)).toMatchObject({ line: 'GET /v1/account', authorization: `Bearer ${TOKEN}` });
  });

  it('keeps the payment block on a failed creation in the desktop account', async ({ expect }) => {
    const account = { ...ACCOUNT, standing: 'past_due', boxes: [{ ...ACCOUNT.boxes[0], status: 'failed', paymentDue: true }] };
    const cloud = await skydockedCloud({ 'GET /v1/account': [200, account] });
    const daemon = await daemonFor(makeHome({ cloudUrl: cloud.url }));
    await daemon.act(signIn);
    expect((await daemon.view()).body).toEqual({ state: 'signed_in', account });
  });

  it('gives the pages for a plan and for a box, with the box token in the fragment', async ({ expect }) => {
    const cloud = await skydockedCloud();
    const daemon = await daemonFor(makeHome({ cloudUrl: cloud.url }));
    await daemon.act(signIn);
    expect((await daemon.act({ kind: 'choose_plan', plan: 'pro' })).body.open).toBe('https://checkout.stripe.com/c/pay/cs_1#fragment');
    expect(cloud.seen).toContainEqual({ line: 'POST /v1/billing/checkout', authorization: `Bearer ${TOKEN}`, body: { plan: 'pro' } });
    expect((await daemon.act({ kind: 'open_box', id: 'b1' })).body.open).toBe(`https://orbit-box-b1.fly.dev/connect#token=${CONNECT}`);
  });

  it('shows the account that an action on a box returns, also when Skydocked Cloud then goes away', async ({ expect }) => {
    const boxes = [...ACCOUNT.boxes, { id: 'b2', name: 'Box 2', status: 'a_status_from_the_future', createdAt: '2026-12-25T10:05:00.000Z' }];
    const cloud = await skydockedCloud({ 'POST /v1/boxes': [202, { ...ACCOUNT, plan: 'enterprise', boxes }] });
    const daemon = await daemonFor(makeHome({ cloudUrl: cloud.url }));
    await daemon.act(signIn);
    cloud.routes['GET /v1/account'] = [503, {}];
    expect((await daemon.act({ kind: 'create_box', name: 'Box 2' })).body.view).toEqual({ state: 'signed_in', account: { ...ACCOUNT, plan: 'enterprise', boxes } });
    expect((await daemon.act({ kind: 'choose_plan', plan: 'pro' })).status).toBe(502);
    expect(cloud.seen.map(({ line }) => line)).not.toContain('POST /v1/billing/checkout');
  });

  it('opens no page that is not on the web', async ({ expect }) => {
    const cloud = await skydockedCloud({ 'POST /v1/billing/checkout': [201, { url: 'file:///etc/passwd' }] });
    const daemon = await daemonFor(makeHome({ cloudUrl: cloud.url }));
    await daemon.act(signIn);
    expect((await daemon.act({ kind: 'choose_plan', plan: 'pro' })).status).toBe(502);
  });

  it('passes on the reason of a refusal, and says when Skydocked Cloud is away', async ({ expect }) => {
    const cloud = await skydockedCloud({ 'POST /v1/boxes': [409, { error: 'quota_reached', message: 'Your plan includes 3 boxes.' }] });
    const daemon = await daemonFor(makeHome({ cloudUrl: cloud.url }));
    await daemon.act(signIn);
    expect(await daemon.act({ kind: 'create_box', name: 'Box 4' })).toEqual({ status: 400, body: { error: 'Your plan includes 3 boxes.' } });
    const away = await daemonFor(makeHome({ cloudUrl: 'http://127.0.0.1:9' }));
    expect(await away.act(signIn)).toEqual({ status: 502, body: { error: 'Skydocked Cloud did not answer. Check the connection, then try again.' } });
  });

  it('signs out here even when Skydocked Cloud does not answer, and when it ended the session', async ({ expect }) => {
    const cloud = await skydockedCloud({ 'DELETE /v1/sessions/current': [503, {}] });
    const daemon = await daemonFor(makeHome({ cloudUrl: cloud.url }));
    await daemon.act(signIn);
    expect((await daemon.act({ kind: 'sign_out' })).body.view).toEqual({ state: 'signed_out' });
    expect((await daemon.view()).body).toEqual({ state: 'signed_out' });
    await daemon.act(signIn);
    cloud.routes['GET /v1/account'] = [401, { error: 'signed_out', message: 'Sign in first.' }];
    expect((await daemon.view()).body).toEqual({ state: 'signed_out' });
    cloud.routes['GET /v1/account'] = [200, ACCOUNT];
    expect((await daemon.view()).body).toEqual({ state: 'signed_out' });
  });

  it('refuses an action that it does not know, without quoting the password', async ({ expect }) => {
    const daemon = await daemonFor(makeHome({ cloudUrl: 'http://127.0.0.1:9' }));
    const refused = await daemon.act({ ...signIn, kind: 'sign_in', extra: true });
    expect(refused.status).toBe(400);
    expect(JSON.stringify(refused.body)).not.toContain('correct horse');
    expect((await daemon.act({ kind: 'delete_box', id: '../account' })).status).toBe(400);
  });
});
