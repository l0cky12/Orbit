import { randomBytes } from 'node:crypto';
import { auth, extractWWWAuthenticateParams, refreshAuthorization, type OAuthClientProvider } from '@modelcontextprotocol/sdk/client/auth.js';
import { InvalidClientError, InvalidGrantError, OAuthError, UnauthorizedClientError } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import { guarded } from './fetch.js';
import { grantSecrets, isLoopback, isPrivateUrl, type Grant, type OAuth } from './store.js';

const FETCH_TIMEOUT_MS = 15_000;
const MAX_REDIRECTS = 5;
const REFUSALS = [InvalidGrantError, InvalidClientError, UnauthorizedClientError];

export class SignInNeeded extends Error {}

type Hide = (secrets: string[]) => void;
export type PendingLogin = { url: string; state: string; finish(code: string): Promise<Grant> };

function fetchFor(serverUrl: string): FetchLike {
  const mayUse = (url: string | URL) => isPrivateUrl(url) && (!isLoopback(url) || isLoopback(serverUrl));
  return async (url, init) => {
    const signal = AbortSignal.timeout(FETCH_TIMEOUT_MS);
    let target = new URL(url);
    for (let hop = 0; hop <= MAX_REDIRECTS; hop++) {
      if (!mayUse(target)) throw new Error('the server points its sign-in at an address that is not https');
      const response = await fetch(target, { ...init, redirect: init?.method === 'POST' ? 'error' : 'manual', signal });
      const location = response.status >= 300 && response.status < 400 ? response.headers.get('location') : null;
      if (location === null) return guarded(response);
      await response.body?.cancel();
      target = new URL(location, target);
    }
    throw new Error('the server redirects its sign-in too many times');
  };
}

async function withoutServerText<T>(request: Promise<T>): Promise<T> {
  try {
    return await request;
  } catch (error) {
    if (!(error instanceof Error)) throw new Error('the sign-in server sent an error that cannot be read');
    if (error instanceof OAuthError) error.message = `the sign-in server answered ${/^HTTP \d{3}(?=:)/.exec(error.message)?.[0] ?? error.errorCode}`;
    throw error;
  }
}

function setTokens(grant: Grant, tokens: NonNullable<Grant['tokens']>, hide: Hide): void {
  hide(grantSecrets({ tokens }));
  grant.tokens = tokens;
  if (tokens.expires_in === undefined) delete grant.expiresAt;
  else grant.expiresAt = Date.now() + tokens.expires_in * 1_000;
}

export async function refreshGrant(serverUrl: string, { client, tokens, discovery }: OAuth, hide: Hide): Promise<Grant> {
  if (!client || !tokens?.refresh_token || !discovery) throw new SignInNeeded('the sign-in has expired; sign in again');
  const { authorizationServerUrl, authorizationServerMetadata: metadata, resourceMetadata } = discovery;
  const request = refreshAuthorization(authorizationServerUrl, {
    clientInformation: client,
    refreshToken: tokens.refresh_token,
    fetchFn: fetchFor(serverUrl),
    ...(metadata && { metadata }),
    ...(resourceMetadata && { resource: resourceMetadata.resource }),
  });
  try {
    const grant: Grant = { client, discovery };
    setTokens(grant, await withoutServerText(request), hide);
    return grant;
  } catch (error) {
    if (REFUSALS.some((refusal) => error instanceof refusal)) throw new SignInNeeded('the server no longer accepts this sign-in; sign in again');
    throw error;
  }
}

const FIRST_REQUEST = {
  method: 'POST',
  headers: { accept: 'application/json, text/event-stream', 'content-type': 'application/json' },
  body: JSON.stringify({
    jsonrpc: '2.0',
    id: 1,
    method: 'initialize',
    params: { protocolVersion: LATEST_PROTOCOL_VERSION, capabilities: {}, clientInfo: { name: 'agentd', version: '0.1.0' } },
  }),
};

async function challengeOf(serverUrl: string, fetchFn: FetchLike, request: RequestInit) {
  const response = await fetchFn(serverUrl, request);
  await response.body?.cancel();
  return response.status === 401 ? extractWWWAuthenticateParams(response) : {};
}

async function signInHints(serverUrl: string, fetchFn: FetchLike) {
  const first = await challengeOf(serverUrl, fetchFn, { headers: { accept: 'text/event-stream' } });
  if (first.resourceMetadataUrl && first.scope) return first;
  const second = await challengeOf(serverUrl, fetchFn, FIRST_REQUEST).catch(() => ({}) as typeof first);
  return { resourceMetadataUrl: first.resourceMetadataUrl ?? second.resourceMetadataUrl, scope: first.scope ?? second.scope };
}

export async function beginLogin(serverUrl: string, saved: OAuth, redirectUrl: string, hide: Hide): Promise<PendingLogin> {
  const fetchFn = fetchFor(serverUrl);
  const { resourceMetadataUrl, scope: askedScope } = await signInHints(serverUrl, fetchFn);
  const scope = saved.scope ?? askedScope;
  const options = { serverUrl, fetchFn, ...(resourceMetadataUrl && { resourceMetadataUrl }), ...(scope && { scope }) };

  const state = randomBytes(32).toString('base64url');
  const grant: Grant = saved.ownClient && saved.client ? { client: saved.client } : {};
  let page: URL | undefined;
  let verifier = '';
  const provider: OAuthClientProvider = {
    redirectUrl,
    clientMetadata: {
      client_name: 'Skydocked',
      redirect_uris: [redirectUrl],
      grant_types: ['authorization_code', 'refresh_token'],
      response_types: ['code'],
      token_endpoint_auth_method: 'none',
    },
    state: () => state,
    clientInformation: () => grant.client,
    saveClientInformation: (client) => {
      hide(grantSecrets({ client }));
      grant.client = client;
    },
    tokens: () => grant.tokens,
    saveTokens: (tokens) => setTokens(grant, tokens, hide),
    discoveryState: () => grant.discovery,
    saveDiscoveryState: (found) => void (grant.discovery = found),
    redirectToAuthorization: (url) => void (page = url),
    saveCodeVerifier: (value) => void (verifier = value),
    codeVerifier: () => verifier,
    invalidateCredentials: () => {
      throw new Error('the server refused the sign-in; check the client ID and secret, then try again');
    },
  };
  await withoutServerText(auth(provider, options));
  if (!page || !isPrivateUrl(page)) throw new Error('the server gave no https address to sign in at');
  for (const [name, value] of Object.entries(saved.authorizeParams)) page.searchParams.set(name, value);

  return {
    url: page.href,
    state,
    async finish(code) {
      await withoutServerText(auth(provider, { ...options, authorizationCode: code }));
      return grant;
    },
  };
}
