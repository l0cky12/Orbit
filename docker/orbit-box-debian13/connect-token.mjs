import { hash } from 'node:crypto';
import { jwtVerify } from 'jose';

// The control plane signs these tokens. A change here must match src/connect-token.ts in the private Skydocked-cloud repository.
const CONNECT_SECONDS = 120;
const CLOCK_TOLERANCE_SECONDS = 5;

const audienceOf = (boxId, route) => (route === undefined ? `orbit-box:${boxId}` : `orbit-home:${boxId}:${hash('sha256', route)}`);

export function connectVerifier({ keys, issuer, boxId }) {
  const used = new Map();
  const startedAt = Math.floor(Date.now() / 1000);
  return async (token, route) => {
    const { payload } = await jwtVerify(token, keys, {
      algorithms: ['EdDSA'],
      issuer,
      audience: audienceOf(boxId, route),
      requiredClaims: ['sub', 'jti', 'exp', 'iat'],
      maxTokenAge: CONNECT_SECONDS,
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
    });
    const { sub, jti, exp, iat } = payload;
    // `used` is empty after a restart, so a token from before it could work twice. The clocks can differ, so the first seconds count as before.
    if (iat <= startedAt + CLOCK_TOLERANCE_SECONDS) throw new Error('This connection token is older than the box. Open the box again.');
    const now = Date.now() / 1000;
    for (const [id, until] of used) if (until < now) used.delete(id);
    if (used.has(jti)) throw new Error('This connection token was already used.');
    used.set(jti, exp + CLOCK_TOLERANCE_SECONDS);
    return { accountId: sub };
  };
}
