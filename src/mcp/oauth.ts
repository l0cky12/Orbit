import { randomBytes } from 'node:crypto';
import { auth, extractWWWAuthenticateParams, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { OAuthError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { capped } from './fetch.js';
import { grantSecrets, isLoopback, isPrivateUrl, type Grant, type OAuth } from './store.js';

const FETCH_TIMEOUT_MS = 15_000;

export class SignInNeeded extends Error {}

type Hide = (secrets: string[]) => void;
export type PendingLogin = { url: string; state: string; finish(code: string): Promise<Grant> };

function fetchFor(serverUrl: string): FetchLike {
  const mayUse = (url: string | URL) => isPrivateUrl(url) && (!isLoopback(url) || isLoopback(serverUrl));
  return async (url, init) => {
    if (!mayUse(url)) throw new Error('the server points its sign-in at an address that is not https');
    const response = await fetch(url, { ...init, redirect: init?.method === 'POST' ? 'error' : 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!mayUse(response.url)) throw new Error('the server sends its sign-in to an address that is not https');
    return capped(response);
  };
}

async function authorize(...request: Parameters<typeof auth>): Promise<void> {
  try {
    await auth(...request);
  } catch (error) {
    if (error instanceof OAuthError) error.message = error.message.replace(/ Raw body: .*/s, '') || error.errorCode;
    throw error;
  }
}

function providerFor(grant: Grant, hide: Hide, redirectUrl: string, redirect: (url: URL) => void, refuse: () => never) {
  return {
    redirectUrl,
    clientMetadata: {
      client_name: 'Orbit',
      redirect_uris: [redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    clientInformation: () => grant.client,
    saveClientInformation: (client) => {
      hide(grantSecrets({ client }));
      grant.client = client;
    },
    tokens: () => grant.tokens,
    saveTokens: (tokens) => {
      hide(grantSecrets({ tokens }));
      grant.tokens = tokens;
      if (tokens.expires_in === undefined) delete grant.expiresAt;
      else grant.expiresAt = Date.now() + tokens.expires_in * 1_000;
    },
    discoveryState: () => grant.discovery,
    saveDiscoveryState: (found) => void (grant.discovery = found),
    redirectToAuthorization: redirect,
    saveCodeVerifier: () => undefined,
    codeVerifier: () => '',
    invalidateCredentials: refuse,
  } satisfies OAuthClientProvider;
}

export async function refreshGrant(serverUrl: string, { client, tokens, discovery, scope }: OAuth, hide: Hide): Promise<Grant> {
  if (!client || !tokens?.refresh_token || !discovery) throw new SignInNeeded('the sign-in has expired; sign in again');
  const grant: Grant = { client, tokens, discovery };
  const provider = providerFor(
    grant,
    hide,
    'http://127.0.0.1/oauth/callback',
    () => {
      throw new Error('the sign-in could not be renewed right now');
    },
    () => {
      throw new SignInNeeded('the server no longer accepts this sign-in; sign in again');
    },
  );
  await authorize(provider, { serverUrl, fetchFn: fetchFor(serverUrl), ...(scope && { scope }) });
  return grant;
}

async function challengeOf(serverUrl: string, fetchFn: FetchLike) {
  const response = await fetchFn(serverUrl, { headers: { accept: 'text/event-stream' } });
  await response.body?.cancel();
  return response.status === 401 ? extractWWWAuthenticateParams(response) : {};
}

export async function beginLogin(serverUrl: string, saved: OAuth, redirectUrl: string, hide: Hide): Promise<PendingLogin> {
  const fetchFn = fetchFor(serverUrl);
  const { resourceMetadataUrl, scope: askedScope } = await challengeOf(serverUrl, fetchFn);
  const scope = saved.scope ?? askedScope;
  const options = { serverUrl, fetchFn, ...(resourceMetadataUrl && { resourceMetadataUrl }), ...(scope && { scope }) };

  const state = randomBytes(32).toString('base64url');
  const grant: Grant = saved.ownClient && saved.client ? { client: saved.client } : {};
  let page: URL | undefined;
  let verifier = '';
  const provider: OAuthClientProvider = {
    ...providerFor(
      grant,
      hide,
      redirectUrl,
      (url) => {
        page = url;
      },
      () => {
        throw new Error('the server refused the sign-in; check the client ID and secret, then try again');
      },
    ),
    state: () => state,
    saveCodeVerifier: (value) => void (verifier = value),
    codeVerifier: () => verifier,
  };
  await authorize(provider, options);
  if (!page || !isPrivateUrl(page)) throw new Error('the server gave no https address to sign in at');
  for (const [name, value] of Object.entries(saved.authorizeParams)) page.searchParams.set(name, value);

  return {
    url: page.href,
    state,
    async finish(code) {
      await authorize(provider, { ...options, authorizationCode: code });
      return grant;
    },
  };
}
