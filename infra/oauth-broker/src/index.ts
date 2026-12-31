import { type Env, readCredentials, readDesktopClient, readPublicOrigin, readStateKey, readTurnstile } from './config';
import { BrokerError } from './errors';
import { challengeFor, clearedCookie, createVerifier, parseFlowRequest, readVerifier, signState, verifierCookie, verifyState } from './flow';
import { isProviderId, PROVIDERS, type ProviderId } from './providers';
import { enforceRateLimit } from './rate-limit';
import { errorCode, requestToken, sealForApp, type TokenResult } from './tokens';
import { challengePage, requireHuman, TURNSTILE_FIELD } from './turnstile';

interface Call {
  request: Request;
  env: Env;
  provider: ProviderId;
  params: URLSearchParams;
  ip: string;
}

const MAX_REFRESH_BODY_BYTES = 8_192;

const callbackUrl = (env: Env, provider: ProviderId) => `${readPublicOrigin(env)}/oauth/${provider}/callback`;

const redirect = (location: string, cookie: string) => new Response(null, { status: 302, headers: { location, 'set-cookie': cookie } });

function logTokenFailure(action: string, provider: ProviderId, result: Exclude<TokenResult, { kind: 'granted' }>) {
  console.warn({ event: 'token_request_failed', action, provider, error: result.kind === 'refused' ? result.error : 'provider_unavailable' });
}

async function start({ env, provider, params, ip }: Call): Promise<Response> {
  const { clientId } = readCredentials(env, provider);
  const flow = await parseFlowRequest(params);
  const turnstile = readTurnstile(env);
  if (turnstile) {
    const token = params.get(TURNSTILE_FIELD);
    if (!token) return challengePage(turnstile, flow);
    await requireHuman(turnstile, token, ip);
  }

  const { authorizeUrl, authorizeParams, scopes, scopeSeparator } = PROVIDERS[provider];
  const verifier = createVerifier();
  const challenge = await challengeFor(verifier);
  const query = new URLSearchParams({
    ...authorizeParams,
    response_type: 'code',
    client_id: clientId,
    redirect_uri: callbackUrl(env, provider),
    ...(scopes.length && { scope: scopes.join(scopeSeparator) }),
    state: await signState({ ...flow, challenge }, provider, readStateKey(env)),
    code_challenge: challenge,
    code_challenge_method: 'S256',
  });
  return redirect(`${authorizeUrl}?${query}`, verifierCookie(challenge, verifier));
}

async function callback({ request, env, provider, params }: Call): Promise<Response> {
  const flow = await verifyState(params.get('state') ?? '', provider, readStateKey(env));
  const verifier = await readVerifier(request.headers.get('cookie'), flow.challenge);
  const backToApp = (outcome: { tokens: string } | { error: string }) =>
    redirect(`${flow.returnTo}?${new URLSearchParams({ provider, state: flow.appState, ...outcome })}`, clearedCookie(flow.challenge));

  const code = params.get('code');
  if (params.has('error') || !code) return backToApp({ error: errorCode(params.get('error')) });

  const result = await requestToken(provider, readCredentials(env, provider), {
    grant_type: 'authorization_code',
    code,
    code_verifier: verifier,
    redirect_uri: callbackUrl(env, provider),
  });
  if (result.kind === 'granted') return backToApp({ tokens: await sealForApp(provider, result.token, flow.appKey) });
  logTokenFailure('callback', provider, result);
  return backToApp({ error: result.kind === 'refused' ? result.error : 'provider_unavailable' });
}

async function readRefreshToken(request: Request): Promise<string> {
  const invalid = new BrokerError(400, 'invalid_request', 'Send {"refresh_token": "..."} as application/json.');
  // A web page cannot send this content type to another origin without a CORS preflight, which the broker never allows.
  if (request.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase() !== 'application/json') throw invalid;
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of request.body ?? []) {
    size += chunk.byteLength;
    if (size > MAX_REFRESH_BODY_BYTES) throw new BrokerError(413, 'request_too_large', 'The request is too large.');
    chunks.push(chunk);
  }
  try {
    const token = JSON.parse(await new Blob(chunks).text())?.refresh_token;
    if (typeof token === 'string' && token) return token;
  } catch {
    throw invalid;
  }
  throw invalid;
}

async function refresh({ request, env, provider }: Call): Promise<Response> {
  const credentials = readCredentials(env, provider);
  const result = await requestToken(provider, credentials, { grant_type: 'refresh_token', refresh_token: await readRefreshToken(request) });
  if (result.kind === 'granted') return Response.json(result.token);
  logTokenFailure('refresh', provider, result);
  if (result.kind === 'refused') return Response.json({ error: result.error }, { status: 400 });
  return Response.json({ error: 'provider_unavailable' }, { status: 502 });
}

const notFound = () => new BrokerError(404, 'not_found', 'There is nothing here.');

async function desktopClient({ env, provider }: Call): Promise<Response> {
  if (provider !== 'google') throw notFound();
  return Response.json(readDesktopClient(env));
}

const ROUTES = {
  start: { method: 'GET', handle: start },
  callback: { method: 'GET', handle: callback },
  refresh: { method: 'POST', handle: refresh },
  'desktop-client': { method: 'GET', handle: desktopClient },
} as const;

async function route(request: Request, env: Env): Promise<Response> {
  const { pathname, searchParams: params } = new URL(request.url);
  const [, provider = '', action = ''] = /^\/oauth\/([^/]+)\/(start|callback|refresh|desktop-client)$/.exec(pathname) ?? [];
  if (!isProviderId(provider)) throw notFound();
  const { method, handle } = ROUTES[action as keyof typeof ROUTES];
  if (request.method !== method) throw new BrokerError(405, 'method_not_allowed', `Use ${method}.`, { allow: method });
  const ip = request.headers.get('cf-connecting-ip') ?? 'unknown';
  await enforceRateLimit(env.RATE_LIMITER, action, ip);
  return handle({ request, env, provider, params, ip });
}

function errorResponse(error: unknown): Response {
  if (!(error instanceof BrokerError)) {
    // Only the name is logged because the message can quote request data.
    console.error({ event: 'unexpected_error', name: error instanceof Error ? error.name : typeof error });
    return Response.json({ error: 'internal_error' }, { status: 500 });
  }
  const { status, code, message, headers } = error;
  if (status === 500) {
    console.error({ event: code, message });
    return Response.json({ error: code }, { status });
  }
  return Response.json({ error: code, message }, { status, headers });
}

export default {
  async fetch(request, env) {
    const response = await route(request, env).catch(errorResponse);
    response.headers.set('cache-control', 'no-store');
    response.headers.set('referrer-policy', 'no-referrer');
    response.headers.set('x-content-type-options', 'nosniff');
    return response;
  },
} satisfies ExportedHandler<Env>;
