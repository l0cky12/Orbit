import { CompactEncrypt } from 'jose';
import type { Credentials } from './config';
import { importAppKey } from './flow';
import { PROVIDERS, type ProviderId } from './providers';

type Grant =
  | { grant_type: 'authorization_code'; code: string; code_verifier: string; redirect_uri: string }
  | { grant_type: 'refresh_token'; refresh_token: string };

type TokenResponse = Record<string, unknown>;

/** `unavailable` means that the provider gave no verdict, so the same grant can work later. */
export type TokenResult = { kind: 'granted'; token: TokenResponse } | { kind: 'refused'; error: string } | { kind: 'unavailable' };

const PROVIDER_TIMEOUT_MS = 10_000;
const ERROR_CODE = /^[a-z0-9_]{1,64}$/;

export const errorCode = (value: unknown): string => (typeof value === 'string' && ERROR_CODE.test(value) ? value : 'provider_error');

async function postForm(url: string, form: Record<string, string>): Promise<{ status: number; body: unknown } | null> {
  try {
    const response = await fetch(url, {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: new URLSearchParams(form),
      // A followed redirect would send the client secret to another address.
      redirect: 'manual',
      signal: AbortSignal.timeout(PROVIDER_TIMEOUT_MS),
    });
    return { status: response.status, body: await response.json() };
  } catch {
    return null;
  }
}

const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === 'object' && value !== null && !Array.isArray(value);

export async function requestToken(provider: ProviderId, { clientId, clientSecret }: Credentials, grant: Grant): Promise<TokenResult> {
  const reply = await postForm(PROVIDERS[provider].tokenUrl, { client_id: clientId, client_secret: clientSecret, ...grant });
  if (!reply || !isRecord(reply.body) || reply.status === 429 || reply.status >= 500 || (reply.status >= 300 && reply.status < 400)) {
    return { kind: 'unavailable' };
  }
  // GitHub and Slack report a refused grant with status 200.
  const { body, status } = reply;
  if (status >= 400 || 'error' in body || typeof body.access_token !== 'string') return { kind: 'refused', error: errorCode(body.error) };
  return { kind: 'granted', token: body };
}

/** Encrypts to the key that the app made for this flow, so another program that receives the redirect cannot read the tokens. */
export const sealForApp = async (provider: ProviderId, token: TokenResponse, appKey: string): Promise<string> =>
  new CompactEncrypt(new TextEncoder().encode(JSON.stringify({ provider, token })))
    .setProtectedHeader({ alg: 'ECDH-ES', enc: 'A256GCM' })
    .encrypt(await importAppKey(appKey));
