import { createPublicKey, hash, randomUUID, type KeyObject } from 'node:crypto';
import { calculateJwkThumbprint, exportJWK, jwtVerify, SignJWT, type JSONWebKeySet, type JWTVerifyGetKey } from 'jose';

const ALGORITHM = 'EdDSA';
export const CONNECT_SECONDS = 120;
const CLOCK_TOLERANCE_SECONDS = 5;

const audienceOf = (boxId: string, route?: string) =>
  route === undefined ? `orbit-box:${boxId}` : `orbit-home:${boxId}:${hash('sha256', route)}`;

export interface ConnectToken {
  readonly token: string;
  readonly expiresAt: string;
}

export interface ConnectTokens {
  readonly jwks: JSONWebKeySet;
  sign(accountId: string, boxId: string, route?: string): Promise<ConnectToken>;
}

export async function connectTokens(key: KeyObject, issuer: string): Promise<ConnectTokens> {
  const jwk = await exportJWK(createPublicKey(key));
  const kid = await calculateJwkThumbprint(jwk);
  return {
    jwks: { keys: [{ ...jwk, kid, alg: ALGORITHM, use: 'sig' }] },
    async sign(accountId, boxId, route) {
      const issuedAt = Math.floor(Date.now() / 1000);
      const expiresAt = issuedAt + CONNECT_SECONDS;
      const token = await new SignJWT()
        .setProtectedHeader({ alg: ALGORITHM, kid })
        .setIssuer(issuer)
        .setAudience(audienceOf(boxId, route))
        .setSubject(accountId)
        .setJti(randomUUID())
        .setIssuedAt(issuedAt)
        .setExpirationTime(expiresAt)
        .sign(key);
      return { token, expiresAt: new Date(expiresAt * 1000).toISOString() };
    },
  };
}

export function connectVerifier({ keys, issuer, boxId }: { keys: JWTVerifyGetKey; issuer: string; boxId: string }) {
  const used = new Map<string, number>();
  const startedAt = Math.floor(Date.now() / 1000);
  return async (token: string, route?: string): Promise<{ accountId: string }> => {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: [ALGORITHM],
      issuer,
      audience: audienceOf(boxId, route),
      requiredClaims: ['sub', 'jti', 'exp', 'iat'],
      maxTokenAge: CONNECT_SECONDS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
    });
    const { sub = '', jti = '', exp = 0, iat = 0 } = payload;
    // `used` is empty after a restart, so a token from before it could work twice. The clocks can differ, so the first seconds count as before.
    if (iat <= startedAt + CLOCK_TOLERANCE_SECONDS) throw new Error('This connection token is older than the box. Open the box again.');
    const now = Date.now() / 1000;
    for (const [id, until] of used) if (until < now) used.delete(id);
    if (used.has(jti)) throw new Error('This connection token was already used.');
    used.set(jti, exp + CLOCK_TOLERANCE_SECONDS);
    return { accountId: sub };
  };
}
