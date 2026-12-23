import { randomBytes } from 'node:crypto';
import { auth, extractWWWAuthenticateParams, type OAuthClientProvider, type OAuthDiscoveryState } from '@modelcontextprotocol/sdk/client/auth.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { isLoopback, isPrivateUrl, type OAuth } from './store.js';

const FETCH_TIMEOUT_MS = 15_000;

export class SignInNeeded extends Error {}

export type Grant = Pick<OAuth, 'client' | 'tokens' | 'expiresAt'>;
export type PendingLogin = { url: string; state: string; finish(code: string): Promise<Grant> };

function fetchFor(serverUrl: string): FetchLike {
  const mayUse = (url: string | URL) => isPrivateUrl(url) && (!isLoopback(url) || isLoopback(serverUrl));
  return async (url, init) => {
    if (!mayUse(url)) throw new Error('the server points its sign-in at an address that is not https');
    const response = await fetch(url, { ...init, redirect: init?.method === 'POST' ? 'error' : 'follow', signal: AbortSignal.timeout(FETCH_TIMEOUT_MS) });
    if (!mayUse(response.url)) throw new Error('the server sends its sign-in to an address that is not https');
    return response;
  };
}

const metadata = (redirectUrl: string) => ({
  client_name: 'Orbit',
  redirect_uris: [redirectUrl],
  grant_types: ['authorization_code', 'refresh_token'],
  response_types: ['code'],
  token_endpoint_auth_method: 'none',
});

function providerFor(grant: Grant, redirectUrl: string, redirect: (url: URL) => void, refuse: () => never) {
  return {
    redirectUrl,
    clientMetadata: metadata(redirectUrl),
    clientInformation: () => grant.client,
    saveClientInformation: (client) => void (grant.client = client),
    tokens: () => grant.tokens,
    saveTokens: (tokens) => {
      grant.tokens = tokens;
      if (tokens.expires_in === undefined) delete grant.expiresAt;
      else grant.expiresAt = Date.now() + tokens.expires_in * 1_000;
    },
    redirectToAuthorization: redirect,
    saveCodeVerifier: () => undefined,
    codeVerifier: () => '',
    invalidateCredentials: refuse,
  } satisfies OAuthClientProvider;
}

export async function refreshGrant(serverUrl: string, { client, tokens, scope }: OAuth): Promise<Grant> {
  if (!client || !tokens?.refresh_token) throw new SignInNeeded('the sign-in has expired; sign in again');
  const grant: Grant = { client, tokens };
  const provider = providerFor(
    grant,
    'http://127.0.0.1/oauth/callback',
    () => {
      throw new Error('the sign-in could not be renewed right now');
    },
    () => {
      throw new SignInNeeded('the server no longer accepts this sign-in; sign in again');
    },
  );
  await auth(provider, { serverUrl, fetchFn: fetchFor(serverUrl), ...(scope && { scope }) });
  return grant;
}

async function challengeOf(serverUrl: string, fetchFn: FetchLike) {
  const response = await fetchFn(serverUrl, { headers: { accept: 'text/event-stream' } });
  await response.body?.cancel();
  return response.status === 401 ? extractWWWAuthenticateParams(response) : {};
}

export async function beginLogin(serverUrl: string, saved: OAuth, redirectUrl: string): Promise<PendingLogin> {
  const fetchFn = fetchFor(serverUrl);
  const { resourceMetadataUrl, scope: askedScope } = await challengeOf(serverUrl, fetchFn);
  const scope = saved.scope ?? askedScope;
  const options = { serverUrl, fetchFn, ...(resourceMetadataUrl && { resourceMetadataUrl }), ...(scope && { scope }) };

  const state = randomBytes(32).toString('base64url');
  const grant: Grant = saved.ownClient && saved.client ? { client: saved.client } : {};
  let page: URL | undefined;
  let verifier = '';
  let discovery: OAuthDiscoveryState | undefined;
  const provider: OAuthClientProvider = {
    ...providerFor(
      grant,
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
    saveDiscoveryState: (found) => void (discovery = found),
    discoveryState: () => discovery,
  };
  await auth(provider, options);
  if (!page || !isPrivateUrl(page)) throw new Error('the server gave no https address to sign in at');
  for (const [name, value] of Object.entries(saved.authorizeParams)) page.searchParams.set(name, value);

  return {
    url: page.href,
    state,
    async finish(code) {
      await auth(provider, { ...options, authorizationCode: code });
      return grant;
    },
  };
}
