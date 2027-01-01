import assert from 'node:assert/strict';
import { generateKeyPairSync, hash, randomUUID } from 'node:crypto';
import test from 'node:test';
import { createLocalJWKSet, exportJWK, SignJWT } from 'jose';
import { connectVerifier } from '../docker/orbit-box-debian13/connect-token.mjs';

const issuer = 'https://cloud.skydocked.test';
const route = 'GET /v1/sessions';
const home = (path) => `orbit-home:mine:${hash('sha256', path)}`;
const { privateKey, publicKey } = generateKeyPairSync('ed25519');
const keys = createLocalJWKSet({ keys: [{ ...(await exportJWK(publicKey)), kid: 'cloud', alg: 'EdDSA' }] });

const now = 1_800_000_000;
const sign = ({ aud = 'orbit-box:mine', iss = issuer, iat = now, key = privateKey } = {}) =>
  new SignJWT().setProtectedHeader({ alg: 'EdDSA', kid: 'cloud' }).setIssuer(iss).setAudience(aud).setSubject('ada').setJti(randomUUID())
    .setIssuedAt(iat).setExpirationTime(iat + 120).sign(key);

function boxStartedAt(t, seconds) {
  t.mock.timers.enable({ apis: ['Date'], now: seconds * 1000 });
  const check = connectVerifier({ keys, issuer, boxId: 'mine' });
  t.mock.timers.setTime(now * 1000);
  return check;
}

test('a connection token opens its box once', async (t) => {
  const check = boxStartedAt(t, now - 60);
  const token = await sign();
  assert.deepEqual(await check(token), { accountId: 'ada' });
  await assert.rejects(check(token), /already used/);
});

test('a Home token works only for the request it was signed for', async (t) => {
  const check = boxStartedAt(t, now - 60);
  assert.deepEqual(await check(await sign({ aud: home(route) }), route), { accountId: 'ada' });
  await assert.rejects(check(await sign({ aud: home(route) }), 'DELETE /v1/sessions'), /aud/);
  await assert.rejects(check(await sign({ aud: home(route) })), /aud/);
  await assert.rejects(check(await sign(), route), /aud/);
});

test('a token of another box, issuer or key is refused', async (t) => {
  const check = boxStartedAt(t, now - 60);
  await assert.rejects(check(await sign({ aud: 'orbit-box:other' })), /aud/);
  await assert.rejects(check(await sign({ iss: 'https://elsewhere.test' })), /iss/);
  await assert.rejects(check(await sign({ key: generateKeyPairSync('ed25519').privateKey })), /signature/);
});

test('a token ends after two minutes, with room for a clock that is a little slow', async (t) => {
  const check = boxStartedAt(t, now - 600);
  await assert.rejects(check(await sign({ iat: now - 130 })), /exp/);
  assert.deepEqual(await check(await sign({ iat: now + 3 })), { accountId: 'ada' });
});

test('a token from before a restart does not work again', async (t) => {
  for (const seconds of [-4, 0, 4]) {
    await assert.rejects(boxStartedAt(t, now + seconds)(await sign()), /older than the box/);
    t.mock.timers.reset();
  }
});
