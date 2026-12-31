import { BrokerError } from './errors';
import type { ProviderId } from './providers';

type CredentialName = `${Uppercase<ProviderId>}_CLIENT_${'ID' | 'SECRET'}`;

export type Env = {
  PUBLIC_ORIGIN: string;
  STATE_SIGNING_KEY: string;
  RATE_LIMITER: RateLimit;
  GOOGLE_DESKTOP_CLIENT_ID?: string;
  GOOGLE_DESKTOP_CLIENT_SECRET?: string;
  TURNSTILE_SITE_KEY?: string;
  TURNSTILE_SECRET_KEY?: string;
} & Partial<Record<CredentialName, string>>;

export interface Credentials {
  clientId: string;
  clientSecret: string;
}

export interface Turnstile {
  siteKey: string;
  secretKey: string;
}

const MIN_KEY_LENGTH = 32;

const misconfigured = (message: string) => new BrokerError(500, 'broker_misconfigured', message);

export function readPublicOrigin({ PUBLIC_ORIGIN: value }: Env): string {
  const url = URL.parse(value);
  const local = url?.protocol === 'http:' && url.hostname === 'localhost';
  if (url?.origin !== value || !(url.protocol === 'https:' || local)) {
    throw misconfigured('PUBLIC_ORIGIN must be an https origin without a path, or http://localhost:<port>.');
  }
  return value;
}

export function readStateKey({ STATE_SIGNING_KEY: value }: Env): Uint8Array {
  if (!value || value.length < MIN_KEY_LENGTH) throw misconfigured(`STATE_SIGNING_KEY needs at least ${MIN_KEY_LENGTH} characters.`);
  return new TextEncoder().encode(value);
}

export function readTurnstile({ TURNSTILE_SITE_KEY: siteKey, TURNSTILE_SECRET_KEY: secretKey }: Env): Turnstile | null {
  if (!siteKey && !secretKey) return null;
  if (!siteKey || !secretKey) throw misconfigured('Set both TURNSTILE_SITE_KEY and TURNSTILE_SECRET_KEY, or neither.');
  return { siteKey, secretKey };
}

export function readCredentials(env: Env, provider: ProviderId): Credentials {
  const prefix = provider.toUpperCase() as Uppercase<ProviderId>;
  const clientId = env[`${prefix}_CLIENT_ID`];
  const clientSecret = env[`${prefix}_CLIENT_SECRET`];
  if (!clientId || !clientSecret) throw new BrokerError(503, 'provider_not_configured', `This broker has no ${provider} app.`);
  return { clientId, clientSecret };
}

/** The client that every Skydocked package contains. Google does not treat the secret of a Desktop app as confidential. */
export function readDesktopClient({ GOOGLE_DESKTOP_CLIENT_ID: id, GOOGLE_DESKTOP_CLIENT_SECRET: secret }: Env) {
  if (!id || !secret) throw new BrokerError(503, 'provider_not_configured', 'This broker has no Google Desktop client.');
  return { id, secret };
}
