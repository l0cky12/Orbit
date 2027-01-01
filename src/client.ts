import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { Agent, request, type IncomingMessage } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Socket } from 'node:net';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { readEndpoint } from './config.js';
import type { StopResult } from './engine.js';
import type { AgentEvent } from './events.js';
import { readSession } from './home/account.js';

const IDENTITY_TIMEOUT_MS = 10_000;

type Outgoing = { method?: string; headers?: Record<string, string>; body?: string | Buffer | IncomingMessage; signal?: AbortSignal };

/*
 * The identity check. endpoint.json outlives agentd, so any program of any user can be listening on the port it names.
 *
 *   GET /identity?nonce=<nonce>     without an Authorization header
 *   200, body = <proof>             64 lowercase hex digits and nothing else
 *
 *   nonce = 32 random bytes as 64 lowercase hex digits, new for each connection
 *   proof = hex(HMAC-SHA256(key, message))
 *   key = the text of the token file without surrounding whitespace, as UTF-8 (not hex-decoded)
 *   message = nonce + ":" + port, with the port in decimal
 *
 * The daemon must take the port from its own socket, never from the Host header. Otherwise a program on the old port could
 * pass the nonce on to a daemon on another port and return an answer that is valid here.
 * The daemon must keep the connection open after its answer, because the token is sent only on the connection that was checked.
 */
const proofOf = (token: string, nonce: string, port: string) => createHmac('sha256', token).update(`${nonce}:${port}`).digest('hex');

function sameText(given: string, wanted: string): boolean {
  const [a, b] = [Buffer.from(given), Buffer.from(wanted)];
  return a.length === b.length && timingSafeEqual(a, b);
}

/* It never opens a second connection, since another program could have taken the port after the check. */
class SingleConnection extends Agent {
  #opened = false;

  constructor() {
    super({ keepAlive: true, maxSockets: 1 });
  }

  override createConnection(...[options, callback]: Parameters<Agent['createConnection']>): ReturnType<Agent['createConnection']> {
    if (this.#opened) {
      callback?.(new Error('it closed the connection after the identity check, so the token was not sent'), new Socket());
      return undefined;
    }
    this.#opened = true;
    return super.createConnection(options, callback);
  }
}

function send(agent: Agent | false, url: URL, { body, ...options }: Outgoing): Promise<IncomingMessage> {
  return new Promise((resolve, reject) => {
    const connect = url.protocol === 'https:' ? httpsRequest : request;
    const outgoing = connect(url, { ...options, agent })
      .on('response', resolve)
      .on('error', reject)
      .on('close', () => reject(new Error('it closed the connection without an answer')));
    if (body && typeof body !== 'string' && !Buffer.isBuffer(body)) {
      body.once('error', () => outgoing.destroy());
      body.pipe(outgoing);
    } else outgoing.end(body);
  });
}

class UnprovenDaemon extends Error {
  constructor(url: string, reason: string) {
    super(`the program at ${url} did not prove that it is your agentd, so the token was not sent: ${reason}. Start agentd, or update it if it is running.`);
  }
}

export class ApiClient {
  readonly #url: string;
  readonly #token: string;
  readonly #identityPort: number | undefined;
  #remote = false;

  /** `identityPort` is the port that the daemon proves when a tunnel gives it another one here. */
  constructor(url: string, token: string, identityPort?: number) {
    this.#identityPort = identityPort;
    this.#url = url;
    this.#token = token;
  }

  static fromHome(home: string): ApiClient {
    const session = readSession(home);
    if (!session) return ApiClient.local(home);
    const client = new ApiClient(session.server, session.token);
    client.#remote = true;
    return client;
  }

  /** A daemon behind the relay of a cloud computer. The address comes from the cloud account of the user. */
  static at(url: string, token: string): ApiClient {
    const client = new ApiClient(url, token);
    client.#remote = true;
    return client;
  }

  static local(home: string): ApiClient {
    if (!existsSync(join(home, 'endpoint.json'))) throw new Error(`no daemon has run with home ${home}; start one with agentd`);
    return new ApiClient(readEndpoint(home), readFileSync(join(home, 'token'), 'utf8').trim());
  }

  async call<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
    const response = await this.#request(path, { method, ...(body === undefined ? {} : { body: JSON.stringify(body) }), ...(signal ? { signal } : {}) });
    return (await json(response)) as T;
  }

  async stopTurn(sessionId: string, turnId?: string): Promise<StopResult> {
    const { result } = await this.call<{ result: StopResult }>('POST', `/v1/sessions/${encodeURIComponent(sessionId)}/stop`, { turnId });
    return result;
  }

  async *events(sessionId: string | null, after = 0, signal?: AbortSignal): AsyncGenerator<AgentEvent> {
    const path = sessionId === null ? '/v1/stream' : `/v1/sessions/${encodeURIComponent(sessionId)}/stream`;
    const response = await this.#request(path, { headers: { 'last-event-id': String(after) }, ...(signal ? { signal } : {}) });
    let buffered = '';
    for await (const chunk of response.setEncoding('utf8') as AsyncIterable<string>) {
      buffered += chunk;
      const frames = buffered.split('\n\n');
      buffered = frames.pop() ?? '';
      for (const frame of frames) {
        const data = frame.split('\n').find((line) => line.startsWith('data: '));
        if (data) yield JSON.parse(data.slice('data: '.length)) as AgentEvent;
      }
    }
  }

  async request(path: string, outgoing: Outgoing, beforeSend?: () => void): Promise<IncomingMessage> {
    if (!path.startsWith('/')) throw new Error('Expected an absolute API path.');
    const headers = { ...outgoing.headers, authorization: `Bearer ${this.#token}`, connection: 'close' };
    const url = new URL(`${this.#url}${path}`);
    if (this.#remote) return send(false, url, { ...outgoing, headers: { 'content-type': 'application/json', ...headers } });
    const connection = new SingleConnection();
    try {
      await this.#checkIdentity(connection, outgoing.signal);
      beforeSend?.();
      return await send(connection, url, { ...outgoing, headers });
    } catch (error) {
      connection.destroy();
      if (error instanceof UnprovenDaemon) throw error;
      throw new Error(`cannot reach the daemon at ${this.#url}: ${String(error)}`);
    }
  }

  async #request(path: string, outgoing: Outgoing): Promise<IncomingMessage> {
    const response = await this.request(path, outgoing);
    const status = response.statusCode ?? 0;
    if (status < 200 || status > 299) {
      const { error } = (await json(response).catch(() => ({}))) as { error?: string };
      throw new Error(`${status}: ${error ?? response.statusMessage}`);
    }
    return response;
  }

  async #checkIdentity(connection: SingleConnection, signal?: AbortSignal): Promise<void> {
    const nonce = randomBytes(32).toString('hex');
    const url = new URL(`${this.#url}/identity?nonce=${nonce}`);
    const wanted = proofOf(this.#token, nonce, this.#identityPort?.toString() ?? (url.port || '80'));
    const timeout = AbortSignal.timeout(IDENTITY_TIMEOUT_MS);
    let given = '';
    try {
      const response = await send(connection, url, { signal: signal ? AbortSignal.any([signal, timeout]) : timeout });
      if (response.statusCode !== 200) throw new UnprovenDaemon(this.#url, `it answered ${response.statusCode} to the identity check`);
      for await (const chunk of response.setEncoding('latin1') as AsyncIterable<string>) {
        given += chunk;
        if (given.length > wanted.length) break;
      }
    } catch (error) {
      if (timeout.aborted) throw new UnprovenDaemon(this.#url, 'it did not answer the identity check in time');
      throw error;
    }
    if (!sameText(given, wanted)) throw new UnprovenDaemon(this.#url, 'its answer to the identity check is wrong');
  }
}
