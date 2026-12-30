import { request as httpRequest, type IncomingMessage, type ServerResponse } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { pipeline } from 'node:stream/promises';
import type { Accounts } from './accounts.ts';
import type { Boxes } from './boxes.ts';
import type { ConnectTokens } from './connect-token.ts';
import { ApiError } from './errors.ts';
import type { Account } from './store.ts';

const identity = ({ id, email }: Account) => ({ id, email });
const unavailable = () => new ApiError(503, 'home_unavailable', 'Skydocked Cloud is waiting for your workspace. Try again shortly.');

function boxOrigin(address: string) {
  const url = URL.parse(address);
  if (!url || url.origin !== address || (url.protocol !== 'https:' && !(url.protocol === 'http:' && url.hostname === '127.0.0.1'))) throw unavailable();
  return url;
}

export class Homes {
  readonly #accounts: Accounts;
  readonly #boxes: Boxes;
  readonly #tokens: ConnectTokens;
  readonly #streams = new Map<ServerResponse, string>();

  constructor(accounts: Accounts, boxes: Boxes, tokens: ConnectTokens) {
    this.#accounts = accounts;
    this.#boxes = boxes;
    this.#tokens = tokens;
  }

  async login(email: string, password: string) {
    const account = await this.#accounts.verify(email, password).catch((error: unknown) => {
      if (error instanceof ApiError && error.code === 'wrong_credentials') throw new ApiError(401, error.code, error.message);
      throw error;
    });
    await this.#boxes.ensureHome(account.id);
    // A running VM may still be starting the bridge. Verify the authenticated path before a client can pause a local move.
    const box = this.#boxes.home(account.id);
    const grant = await this.#tokens.sign(account.id, box.id, 'GET /v1/health');
    const ready = await fetch(new URL('/v1/health', boxOrigin(box.url)), {
      headers: { authorization: 'Bearer ' + grant.token },
      signal: AbortSignal.timeout(5_000),
      redirect: 'error',
    }).then(async (response) => {
      await response.body?.cancel();
      return response.status === 200;
    }).catch(() => false);
    if (!ready || this.#boxes.home(account.id).id !== box.id) throw new ApiError(503, 'home_starting', 'Skydocked Cloud is starting your workspace. Try again in a minute.');
    return { account: identity(account), token: this.#accounts.openHome(account) };
  }

  account(token: string) {
    const account = this.#accounts.homeOf(token);
    if (!account) throw new ApiError(401, 'signed_out', 'Sign in to Skydocked Cloud.');
    return identity(account);
  }

  async logout(token: string) {
    const account = this.account(token);
    this.#accounts.signOut(token);
    for (const [response, session] of this.#streams) if (token === session) response.destroy();
    await this.#pauseFollowUps(account.id).catch(() => {});
    return { ok: true };
  }

  async #pauseFollowUps(accountId: string) {
    const path = '/v1/sessions/follow-ups/pause';
    const box = this.#boxes.home(accountId);
    const grant = await this.#tokens.sign(accountId, box.id, 'POST ' + path);
    const response = await fetch(new URL(path, boxOrigin(box.url)), {
      method: 'POST',
      headers: { authorization: 'Bearer ' + grant.token },
      signal: AbortSignal.timeout(4_000),
      redirect: 'error',
    });
    await response.body?.cancel();
  }

  async forward(request: IncomingMessage, response: ServerResponse, token: string): Promise<void> {
    const account = this.account(token);
    const { method, url: path = '' } = request;
    if (!method || !path.startsWith('/v1/') || /[\\#\s]/.test(path) || /^\/v1\/(?:accounts?|billing|boxes|stripe|sessions\/current)(?:$|[/?])/.test(path)) {
      throw new ApiError(404, 'not_found', 'There is no such workspace endpoint.');
    }
    const box = this.#boxes.home(account.id);
    const url = boxOrigin(box.url);
    const grant = await this.#tokens.sign(account.id, box.id, method + ' ' + path);
    if (response.destroyed) return;
    this.account(token);
    if (this.#boxes.home(account.id).id !== box.id) throw unavailable();

    const closed = new AbortController();
    this.#streams.set(response, token);
    response.once('close', () => closed.abort());
    const validate = setInterval(() => {
      try {
        if (this.#boxes.home(this.account(token).id).id !== box.id) response.destroy();
      } catch {
        response.destroy();
      }
    }, 15_000);
    try {
      const headers: Record<string, string> = { authorization: 'Bearer ' + grant.token, 'content-type': 'application/json' };
      const gzip = method === 'GET' && /^\/v1\/library\/(?:content|preview)\?/.test(path) && request.headers['accept-encoding'] === 'gzip';
      if (gzip) headers['accept-encoding'] = 'gzip';
      const cursor = request.headers['last-event-id'];
      if (typeof cursor === 'string' && /^\d+$/.test(cursor)) headers['last-event-id'] = cursor;
      const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
      const upstream = await new Promise<IncomingMessage>((resolve, reject) => {
        const outgoing = send(url, { path, method, headers, signal: closed.signal }, resolve);
        outgoing.once('error', reject);
        outgoing.setTimeout(150_000, () => outgoing.destroy(new Error('No answer from the workspace.')));
        request.once('error', () => outgoing.destroy());
        if (method === 'GET') outgoing.end();
        else request.pipe(outgoing);
      });
      const status = upstream.statusCode ?? 502;
      if ((status >= 300 && status < 400) || status === 401) {
        upstream.destroy();
        throw unavailable();
      }
      const type = upstream.headers['content-type']?.split(';')[0];
      const encoding = upstream.headers['content-encoding'];
      if (encoding !== undefined && encoding !== 'identity') {
        if (!gzip || status !== 200 || encoding !== 'gzip') {
          upstream.destroy();
          throw unavailable();
        }
        response.setHeader('content-encoding', 'gzip');
      } else if (type === 'application/octet-stream' && upstream.headers['content-length'] !== undefined) {
        response.setHeader('content-length', upstream.headers['content-length']);
      }
      response.writeHead(status, {
        'cache-control': 'no-store',
        'content-type': type === 'text/event-stream' || type === 'application/octet-stream' ? type : 'application/json',
        'x-accel-buffering': 'no',
        'x-content-type-options': 'nosniff',
      });
      response.flushHeaders();
      await pipeline(upstream, response);
    } catch {
      if (!response.headersSent && !response.destroyed) throw unavailable();
      response.destroy();
    } finally {
      closed.abort();
      clearInterval(validate);
      this.#streams.delete(response);
    }
  }
}
