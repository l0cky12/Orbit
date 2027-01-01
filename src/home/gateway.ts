import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { pipeline } from 'node:stream/promises';
import { createGzip } from 'node:zlib';
import { ApiClient } from '../client.js';
import { isHomeEgress } from '../home-route.js';
import { KEY_PROVIDERS } from '../hosted-providers.js';
import { listen, VIA_HOME } from '../http.js';
import type { loadAccount } from './account.js';
import type { Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import { CLI_KINDS } from '../selection.js';

const HOME_CLIS: readonly string[] = CLI_KINDS;
const READ_ONLY = new Set(['health', 'stream', 'agents', 'providers', 'speech-providers', 'tools', 'search', 'link-preview', 'routine-runs', 'usage', 'working']);
const WORKSPACE = new Set([
  'sessions', 'approvals', 'rooms', 'subagents', 'memories', 'cron', 'routines', 'skills', 'pulled-skills', 'skill-packs',
  'library', 'attachments', 'pages', 'draft-cards', 'notifications', 'dictionary', 'transcriptions', 'voice',
]);
const SYNC = new Set(['GET /v1/home/sync', 'PUT /v1/home/sync', 'GET /v1/home/sync/history', 'PUT /v1/home/sync/history']);
const HOME = new Set(['POST /v1/home/avatar', 'GET /v1/home/revision', 'GET /v1/home/profile', 'PUT /v1/home/profile', 'GET /v1/home/import-capabilities', 'POST /v1/home/import', 'POST /v1/home/cancel']);

const BOXES = [
  'GET boxes', 'GET boxes/network', 'GET boxes/discovery', 'GET boxes/placement', 'PUT boxes/placement/default', 'PUT boxes/placement/bots/:',
  'POST boxes/hosts', 'POST boxes/hosts/check', 'POST boxes/hosts/:/provision', 'DELETE boxes/hosts/:',
  'GET boxes/hosts/:/boxes/:', 'POST boxes/hosts/:/boxes/:/start', 'POST boxes/hosts/:/boxes/:/stop', 'DELETE boxes/hosts/:/boxes/:',
  'DELETE boxes/hosts/:/boxes/:/instances/:',
].map((route) => route.split('/'));
const BYO = [
  'GET byo-boxes', 'PUT byo-boxes/:/token', 'DELETE byo-boxes/:/token', 'POST byo-boxes/:/boxes',
  'POST byo-boxes/:/boxes/:/start', 'POST byo-boxes/:/boxes/:/stop', 'POST byo-boxes/:/boxes/:/connect', 'DELETE byo-boxes/:/boxes/:',
].map((route) => route.split('/'));

type HomeAccess = { managed: true; cli: boolean } | { managed: false; cli: boolean; boxes: boolean; permissions: boolean; device: string };

function capabilities(policy: HomeAccess) {
  const { managed, cli } = policy;
  return {
    deployment: managed ? 'managed' : 'private', vault: true,
    boxes: managed || policy.boxes, byoBoxes: managed || policy.boxes, editPermissions: managed || policy.permissions,
    apiKeys: managed || cli, subscriptions: cli, codingAgents: !managed && cli,
  };
}

const APPS = [
  'GET connectors', 'POST connectors', 'PATCH connectors/:', 'DELETE connectors/:', 'POST connectors/:/reconnect', 'POST connectors/:/check',
  'POST connectors/:/login', 'POST connectors/:/login/code', 'POST connectors/:/login/cancel', 'POST connectors/:/accounts/:/login', 'DELETE connectors/:/accounts/:',
  'GET google', 'POST google/login', 'POST google/login/code', 'POST google/login/cancel', 'PUT google/accounts/:/nickname', 'PUT google/:/default',
  'DELETE google/:', 'DELETE google/:/accounts/:',
  'GET slack', 'POST slack/workspaces', 'DELETE slack/workspaces/:', 'PUT slack/workspaces/:/delivery', 'POST slack/triggers', 'PATCH slack/triggers/:', 'DELETE slack/triggers/:',
  'PUT skill-bundles/obsidian',
].map((route) => route.split('/'));

function matches(routes: string[][], method: string, [group = '', ...rest]: string[]): boolean {
  const asked = [`${method} ${group}`, ...rest];
  return routes.some((route) => route.length === asked.length && route.every((part, index) => part === ':' || part === asked[index]));
}

const ACCOUNTS = /^\/v1\/providers\/([a-z0-9-]+)\/accounts$/;
const AGENT_INSTALL = /^\/v1\/providers\/acp-[a-z0-9-]+\/install(?:\/cancel)?$/;

/** Which provider accounts another device may change. Without the opt-in of its owner, a private Home allows none and a managed one allows API keys. */
function allowsAccounts(target: string, managed: boolean, privateHomeCli: boolean): boolean {
  const provider = ACCOUNTS.exec(target)?.[1];
  if (provider === undefined) return false;
  if (KEY_PROVIDERS.includes(provider)) return managed || privateHomeCli;
  // A Skydocked Cloud box has no sandbox for a coding agent.
  return privateHomeCli && (HOME_CLIS.includes(provider) || (!managed && provider.startsWith('acp-')));
}

function allowed(method: string, target: string, access: ReturnType<typeof capabilities>): boolean {
  if (!target.startsWith('/v1/') || /[#\\\s]/.test(target)) return false;
  const [path = ''] = target.split('?', 1);
  const parts = path.slice(4).split('/');
  try {
    for (const part of parts) {
      const value = decodeURIComponent(part);
      if (!value || value === '.' || value === '..' || /[\p{Cc}/\\%?#]/u.test(value) || encodeURIComponent(value) !== part) return false;
    }
  } catch {
    return false;
  }
  const [group = ''] = parts;
  if (path === target) {
    if (access.boxes && matches(BOXES, method, parts)) return true;
    if (access.byoBoxes && matches(BYO, method, parts)) return true;
    if (path === '/v1/home/vault') return method === 'POST';
    if (path === '/v1/reminders/claim') return method === 'POST';
    if (path === '/v1/usage-limits' || path === '/v1/permissions') return method === 'GET' || method === 'PUT';
    if (access.apiKeys && (method === 'PUT' || method === 'DELETE')) {
      if (group === 'speech-providers' && parts.length === 3 && parts[2] === 'key') return true;
      if (group === 'providers' && parts.length === 3 && parts[2] === 'key') return KEY_PROVIDERS.includes(parts[1] ?? '');
    }
  }
  if (access.editPermissions && group === 'tools' && parts.length === 3 && parts[2] === 'rule') return method === 'PUT' || method === 'DELETE';
  if (group === 'voice-calls' && parts.length === 3) {
    const action = parts[2];
    return (method === 'GET' && (action === 'stream' || action === 'report'))
      || (method === 'POST' && (action === 'turns' || action === 'end'));
  }
  if (group === 'home') {
    const operation = `${method} ${target}`;
    return HOME.has(operation) || (access.deployment === 'private' && SYNC.has(operation));
  }
  if (group === 'point-and-chat') return method === 'POST' && parts.length === 1;
  if (group === 'triggers') return method === 'POST' && path === '/v1/triggers/test';
  if (path === target && matches(APPS, method, parts)) return true;
  if (READ_ONLY.has(group)) return method === 'GET' && parts.length === 1;
  return WORKSPACE.has(group) && ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(method);
}

function answer(response: ServerResponse, status: number, body: unknown): void {
  response.writeHead(status, { 'content-type': 'application/json' });
  response.end(JSON.stringify(body));
}

async function credentials(request: IncomingMessage): Promise<unknown> {
  const chunks: Buffer[] = [];
  let bytes = 0;
  for await (const chunk of request.iterator({ destroyOnReturn: false }) as AsyncIterable<Buffer>) {
    bytes += chunk.length;
    if (bytes > 8192) return null;
    chunks.push(chunk);
  }
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'));
  } catch {
    return null;
  }
}

function gzipLibrary(request: IncomingMessage, upstream: IncomingMessage): boolean {
  if (request.method !== 'GET' || request.headers['accept-encoding'] !== 'gzip' || upstream.statusCode !== 200) return false;
  const url = new URL(request.url ?? '', 'http://localhost');
  const path = url.searchParams.getAll('path').at(-1);
  if (!path || !/\.(?:html?|md|txt|css|csv|json|js|svg)$/i.test(path)) return false;
  const type = upstream.headers['content-type']?.split(';')[0];
  if (url.pathname === '/v1/library/preview') return type === 'application/json';
  const size = Number(upstream.headers['content-length']);
  return url.pathname === '/v1/library/content' && type === 'application/octet-stream' && size >= 32 * 1024 && size <= 8 * 1024 * 1024;
}

export async function forwardHome(api: ApiClient, request: IncomingMessage, response: ServerResponse, policy: HomeAccess) {
  const { managed, cli: privateHomeCli } = policy;
  const { method = '', url: target = '' } = request;
  const access = capabilities(policy);
  if (method === 'GET' && target === '/v1/home/capabilities') return answer(response, 200, access);
  if (method === 'PUT' && target === '/v1/permissions' && !access.editPermissions) {
    return answer(response, 403, { error: 'Ask the owner to enable SKYDOCKED_PRIVATE_HOME_PERMISSIONS on the Home server.' });
  }
  const accounts = method === 'POST' && allowsAccounts(target, managed, privateHomeCli);
  const agent = !managed && privateHomeCli && AGENT_INSTALL.test(target) && (method === 'POST' || (method === 'GET' && target.endsWith('/install')));
  if (!accounts && !agent && !(managed && isHomeEgress(method, target)) && !allowed(method, target, access)) return answer(response, 404, { error: 'No such Home endpoint.' });
  const closed = new AbortController();
  response.once('close', () => closed.abort());
  const headers: Record<string, string> = { 'content-type': 'application/json', [VIA_HOME]: policy.managed ? 'managed' : policy.device };
  const cursor = request.headers['last-event-id'];
  if (typeof cursor === 'string' && /^\d+$/.test(cursor)) headers['last-event-id'] = cursor;
  const upstream = await api.request(target, { method, headers, signal: closed.signal, ...(method !== 'GET' && { body: request }) });
  const status = upstream.statusCode ?? 502;
  if (status >= 300 && status < 400) {
    upstream.destroy();
    return answer(response, 502, { error: 'Unexpected redirect from the daemon.' });
  }
  if (upstream.headers['content-encoding'] !== undefined && upstream.headers['content-encoding'] !== 'identity') {
    upstream.destroy();
    return answer(response, 502, { error: 'Unexpected encoding from the daemon.' });
  }
  const type = upstream.headers['content-type']?.split(';')[0];
  const contentType = type === 'text/event-stream' || type === 'application/octet-stream' ? type : 'application/json';
  const gzip = gzipLibrary(request, upstream);
  if (gzip) response.setHeader('content-encoding', 'gzip');
  else if (contentType === 'application/octet-stream' && upstream.headers['content-length'] !== undefined) {
    response.setHeader('content-length', upstream.headers['content-length']);
  }
  response.writeHead(status, { 'content-type': contentType, 'x-accel-buffering': 'no' });
  response.flushHeaders();
  if (gzip) await pipeline(upstream, createGzip({ level: 1 }), response);
  else await pipeline(upstream, response);
}

export async function startHomeGateway(owner: ReturnType<typeof loadAccount>, daemon: { url: string; token: string }, logger?: Logger, privateHomeCli = false): Promise<null | { url: string; accountId: string; close(): void }> {
  if (!owner) return null;
  if (!/^http:\/\/127\.0\.0\.1:\d+$/.test(daemon.url)) throw new Error('Skydocked Home requires a loopback daemon.');
  const boxes = process.env.SKYDOCKED_PRIVATE_HOME_BOXES === '1';
  const permissions = process.env.SKYDOCKED_PRIVATE_HOME_PERMISSIONS === '1';
  const api = new ApiClient(daemon.url, daemon.token);
  const stopped = new AbortController();
  const active = new Map<ServerResponse, string>();
  const attempts: number[] = [];
  let signingIn = false;

  const handle = async (request: IncomingMessage, response: ServerResponse) => {
    const { method = '', url = '' } = request;
    const syncLogin = url === '/v1/home/sync/login';
    if (method === 'POST' && (syncLogin || url === '/v1/home/login')) {
      const input = await credentials(request);
      const now = Date.now();
      while (attempts[0] !== undefined && attempts[0] <= now - 60_000) attempts.shift();
      if (signingIn || attempts.length >= 6) return answer(response, 429, { error: 'Try signing in again later.' });
      attempts.push(now);
      signingIn = true;
      try {
        const login = await owner.login(input, stopped.signal, syncLogin);
        if (!login) return answer(response, 401, { error: 'Incorrect email or password.' });
        attempts.length = 0;
        return answer(response, 200, login);
      } finally {
        signingIn = false;
      }
    }
    const device = owner.authenticate(request.headers.authorization);
    if (!device) return answer(response, 401, { error: 'Sign in to Skydocked Home.' });
    if (method === 'GET' && url === '/v1/home/account') return answer(response, 200, { account: owner.account });
    if (method === 'DELETE' && url === '/v1/home/session') {
      owner.revoke(device.id, device.syncOnly);
      for (const [open, id] of active) if (id === device.id) open.destroy();
      if (!device.syncOnly) await api.call('POST', '/v1/sessions/follow-ups/pause').catch(() => {});
      return answer(response, 200, { ok: true });
    }
    if (device.syncOnly !== SYNC.has(`${method} ${url}`)) {
      return answer(response, 404, { error: 'No such Home endpoint.' });
    }
    active.set(response, device.id);
    const expiry = setTimeout(() => response.destroy(), device.expires - Date.now());
    response.once('close', () => {
      clearTimeout(expiry);
      active.delete(response);
    });
    await forwardHome(api, request, response, { managed: false, cli: privateHomeCli, boxes, permissions, device: device.id });
  };

  const server = createServer((request, response) => {
    response.setHeader('cache-control', 'no-store');
    response.setHeader('x-content-type-options', 'nosniff');
    // A transfer can reuse the previous connection. Every request still authenticates its device.
    if (!request.url?.startsWith('/v1/library') && !request.url?.startsWith('/v1/attachments')) response.setHeader('connection', 'close');
    handle(request, response).catch((error: unknown) => {
      logger?.error('Skydocked Home could not answer a request', describeError(error));
      if (response.headersSent || response.destroyed) response.destroy();
      else answer(response, 502, { error: 'Skydocked Home is unavailable.' });
    });
  });
  const url = await listen(server, owner.port);
  return {
    url,
    accountId: owner.account.id,
    close() {
      stopped.abort();
      server.close();
      server.closeAllConnections();
    },
  };
}
