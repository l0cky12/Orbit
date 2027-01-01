import { base64url, errors, jwtVerify, SignJWT } from 'jose';
import { BrokerError } from './errors';
import type { ProviderId } from './providers';

/** What the app asked for at /start. It travels inside the signed state, so /callback can trust it. */
export interface FlowRequest {
  returnTo: string;
  appKey: string;
  appState: string;
}

interface Flow extends FlowRequest {
  challenge: string;
}

export const FLOW_SECONDS = 600;
const STATE_TYPE = 'orbit-oauth-state+jwt';

const RETURN_TARGET = /^(?:(?:skydocked|orbit):\/\/oauth\/callback|http:\/\/(?:127\.0\.0\.1|\[::1\]|localhost):([1-9]\d{3,4})\/oauth\/callback)$/;
const APP_STATE = /^[\w-]{22,128}$/;
const P256_POINT = /^[\w-]{87}$/;

// The whole string is matched and never parsed as a URL, so a browser that parses it differently cannot be sent elsewhere.
export function isReturnTarget(value: string): boolean {
  const match = RETURN_TARGET.exec(value);
  return match !== null && Number(match[1] ?? 0) <= 65_535;
}

export const importAppKey = (point: string): Promise<CryptoKey> =>
  crypto.subtle.importKey('raw', base64url.decode(point), { name: 'ECDH', namedCurve: 'P-256' }, false, []);

export async function parseFlowRequest(params: URLSearchParams): Promise<FlowRequest> {
  const single = (name: string) => {
    const values = params.getAll(name);
    return values.length === 1 ? values[0]! : '';
  };
  const invalid = (message: string) => new BrokerError(400, 'invalid_request', message);

  const returnTo = single('return_to');
  if (!isReturnTarget(returnTo)) throw invalid('return_to must be skydocked://oauth/callback or a loopback /oauth/callback URL with a port.');
  const appState = single('app_state');
  if (!APP_STATE.test(appState)) throw invalid('app_state must be 22 to 128 base64url characters.');
  const appKey = single('app_key');
  const onCurve = P256_POINT.test(appKey) && (await importAppKey(appKey).then(() => true, () => false));
  if (!onCurve) throw invalid('app_key must be an uncompressed P-256 public key in base64url.');
  return { returnTo, appKey, appState };
}

export const createVerifier = (): string => base64url.encode(crypto.getRandomValues(new Uint8Array(32)));

export const challengeFor = async (verifier: string): Promise<string> =>
  base64url.encode(new Uint8Array(await crypto.subtle.digest('SHA-256', new TextEncoder().encode(verifier))));

export const signState = (flow: Flow, provider: ProviderId, key: Uint8Array): Promise<string> =>
  new SignJWT({ ...flow })
    .setProtectedHeader({ alg: 'HS256', typ: STATE_TYPE })
    .setAudience(provider)
    .setExpirationTime(`${FLOW_SECONDS}s`)
    .sign(key);

// jose checks the HMAC with crypto.subtle.verify, which compares in constant time.
export async function verifyState(state: string, provider: ProviderId, key: Uint8Array): Promise<Flow> {
  try {
    const { payload } = await jwtVerify<Flow>(state, key, {
      algorithms: ['HS256'],
      typ: STATE_TYPE,
      audience: provider,
      requiredClaims: ['exp'],
    });
    return payload;
  } catch (error) {
    if (error instanceof errors.JWTExpired) throw new BrokerError(400, 'state_expired', 'This sign-in took too long. Start again in Skydocked.');
    if (error instanceof errors.JOSEError) throw new BrokerError(400, 'invalid_state', 'This sign-in link is not valid. Start again in Skydocked.');
    throw error;
  }
}

// One cookie per flow, so two sign-ins in one browser do not overwrite each other.
const cookieName = (challenge: string) => `__Host-orbit_oauth_${challenge.slice(0, 16)}`;

const cookie = (challenge: string, value: string, maxAge: number) =>
  `${cookieName(challenge)}=${value}; Path=/; Max-Age=${maxAge}; HttpOnly; Secure; SameSite=Lax`;

export const verifierCookie = (challenge: string, verifier: string): string => cookie(challenge, verifier, FLOW_SECONDS);

export const clearedCookie = (challenge: string): string => cookie(challenge, '', 0);

/** Finds the verifier in the browser that started the flow. A state from another browser has no matching cookie. */
export async function readVerifier(cookieHeader: string | null, challenge: string): Promise<string> {
  const prefix = `${cookieName(challenge)}=`;
  const verifier = cookieHeader
    ?.split('; ')
    .find((pair) => pair.startsWith(prefix))
    ?.slice(prefix.length);
  if (!verifier || (await challengeFor(verifier)) !== challenge) {
    throw new BrokerError(400, 'wrong_browser', 'Finish the sign-in in the browser that started it, or start again in Skydocked.');
  }
  return verifier;
}
