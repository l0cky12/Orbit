import { generateKeyPairSync } from 'node:crypto';
import { createLocalJWKSet, createRemoteJWKSet, decodeJwt, type JSONWebKeySet } from 'jose';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { CONNECT_SECONDS, connectTokens, connectVerifier } from '../src/connect-token.ts';
import { baseEnv } from './env.ts';
import { start } from './harness.ts';

const issuer = baseEnv.PUBLIC_ORIGIN;
const pair = () => generateKeyPairSync('ed25519').privateKey;

afterEach(() => void vi.useRealTimers());

function verifierOfOldBox(options: Parameters<typeof connectVerifier>[0]) {
  vi.useFakeTimers({ now: Date.now() - 60_000, toFake: ['Date'] });
  const check = connectVerifier(options);
  vi.useRealTimers();
  return check;
}

describe('connection tokens', () => {
  it('open the box they were made for, checked with the published key', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    await ada.subscribe('starter');
    await ada.create();
    const [box] = (await ada.settled()).boxes;
    const boxId = box?.id ?? '';
    const { status, body } = await ada.act('POST', `/v1/boxes/${boxId}/connect`);
    expect([status, body.url]).toEqual([201, `https://${boxId}.boxes.test`]);
    const { exp = 0, iat = 0, sub } = decodeJwt(body.token);
    expect(exp - iat).toBe(CONNECT_SECONDS);
    expect(new Date(exp * 1000).toISOString()).toBe(body.expiresAt);

    const keys = createRemoteJWKSet(new URL(`${skydocked.service.url}/.well-known/jwks.json`));
    const check = verifierOfOldBox({ keys, issuer, boxId });
    expect(await check(body.token)).toEqual({ accountId: sub });
    await expect(check(body.token)).rejects.toThrow('already used');
    const jwks = (await skydocked.ask<JSONWebKeySet>('GET', '/.well-known/jwks.json')).body;
    expect(JSON.stringify(jwks)).not.toContain('"d"');
  });

  it('do not open another box, after their time, or with the key of someone else', async () => {
    const tokens = await connectTokens(pair(), issuer);
    const stranger = await connectTokens(pair(), issuer);
    const check = verifierOfOldBox({ keys: createLocalJWKSet(tokens.jwks), issuer, boxId: 'mine' });
    await expect(check((await tokens.sign('ada', 'other')).token)).rejects.toThrow(/aud/);
    await expect(check((await stranger.sign('ada', 'mine')).token)).rejects.toThrow(/no applicable key/);
    const elsewhere = await connectTokens(pair(), 'https://elsewhere.test');
    await expect(verifierOfOldBox({ keys: createLocalJWKSet(elsewhere.jwks), issuer, boxId: 'mine' })((await elsewhere.sign('ada', 'mine')).token)).rejects.toThrow(/iss/);
    const { token } = await tokens.sign('ada', 'mine');
    vi.useFakeTimers({ now: Date.now() + (CONNECT_SECONDS + 10) * 1000, toFake: ['Date'] });
    await expect(check(token)).rejects.toThrow(/exp/);
  });

  it.each([-4, 0, 4])('do not work again after a restart, when the clock of the box is %i seconds off', async (seconds) => {
    const tokens = await connectTokens(pair(), issuer);
    const options = { keys: createLocalJWKSet(tokens.jwks), issuer, boxId: 'mine' };
    const { token } = await tokens.sign('ada', 'mine');
    await verifierOfOldBox(options)(token);
    vi.useFakeTimers({ now: Date.now() + seconds * 1000, toFake: ['Date'] });
    await expect(connectVerifier(options)(token)).rejects.toThrow('older than the box');
  });

  it('allow for a clock that is a little slow', async () => {
    const tokens = await connectTokens(pair(), issuer);
    const check = verifierOfOldBox({ keys: createLocalJWKSet(tokens.jwks), issuer, boxId: 'mine' });
    const { token } = await tokens.sign('ada', 'mine');
    vi.useFakeTimers({ now: Date.now() - 3_000, toFake: ['Date'] });
    expect(await check(token)).toEqual({ accountId: 'ada' });
  });

  it('are refused for a box that is not ready, and for the box of someone else', async () => {
    const skydocked = await start();
    const ada = await skydocked.customer();
    const eve = await skydocked.customer('eve@example.com');
    await ada.subscribe('starter');
    skydocked.provider.failing.add('create');
    await ada.create();
    const [box] = (await ada.settled()).boxes;
    expect((await ada.act('POST', `/v1/boxes/${box?.id}/connect`)).body.error).toBe('box_not_ready');
    for (const [method, path] of [['POST', '/connect'], ['POST', '/restart'], ['DELETE', '']] as const) {
      const refused = await eve.act(method, `/v1/boxes/${box?.id}${path}`);
      expect([refused.status, refused.body.error]).toEqual([404, 'no_such_box']);
    }
  });
});
