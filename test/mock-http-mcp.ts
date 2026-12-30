import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onFileFinished } from './helpers.js';

type MockTool = { name: string; description: string; annotations?: Record<string, unknown>; outputSchema?: Record<string, unknown> };
type Answer = { status: number; headers?: Record<string, string>; body?: unknown; text?: string };
type RpcRequest = { id?: number; method: string; params?: { name?: string } };

export const STRAY_TOKEN = 'stray-4c1d9e';
const secret = (kind: string) => `mock-${kind}-${randomBytes(12).toString('hex')}`;
const s256 = (verifier: string) => createHash('sha256').update(verifier).digest('base64url');

async function readText(incoming: IncomingMessage): Promise<string> {
  let text = '';
  for await (const chunk of incoming) text += String(chunk);
  return text;
}

export class MockHttpMcp {
  tools: MockTool[] = [
    { name: 'read_note', description: 'Reads the note.', annotations: { readOnlyHint: true } },
    { name: 'write_note', description: 'Changes the note.', annotations: { readOnlyHint: false } },
    { name: 'show_headers', description: 'Shows the headers of the request.' },
  ];
  wanted: { header: string; value: string } | 'oauth' | null = null;
  client: { id: string; secret?: string } | null = null;
  publicClient = false;
  tokenLifetime = 3_600;
  refresh: 'works' | 'refused' | 'broken' | 'garbled' | 'garbled error' | 'described error' | 'unknown error' = 'works';
  refreshGate: Promise<void> = Promise.resolve();
  codeGate: Promise<void> = Promise.resolve();
  codesReceived = 0;
  acceptsTokens = true;
  givesRefreshTokens = true;
  acceptsOldRefreshTokens = false;
  redirects: Record<string, string> = {};
  readonly visited: string[] = [];
  listGate: Promise<void> = Promise.resolve();
  lists = 0;
  refusalGate: Promise<void> = Promise.resolve();
  refusals = 0;
  tokenPath = '/token';
  resourcePath = '/.well-known/oauth-protected-resource/mcp';
  getRefusal: 'full' | 'no scope' | 'bare' | 'none' = 'full';
  postRefusal: 'full' | 'moved' | 'cut off' = 'full';
  repeatsCredentials = false;
  describesSignIn = true;
  tokenEcho = false;
  tokenPadding = '';
  endless = false;
  structuredContent: unknown;
  sessions = true;
  down = false;
  silentOn: string | null = null;
  callStatus = 200;
  callGate: Promise<void> = Promise.resolve();
  unanswered = 0;
  streams = false;
  readonly calls: string[] = [];
  readonly issued: string[] = [];
  readonly authorizeRequests: URL[] = [];
  refreshes = 0;
  registrations = 0;
  url = '';
  #session = secret('session');
  readonly #open: ServerResponse[] = [];
  #accessToken = '';
  #refreshToken = '';
  readonly #grants = new Map<string, { challenge: string; redirect: string }>();

  static async start(setup: Partial<Pick<MockHttpMcp, 'wanted' | 'client' | 'publicClient' | 'tokenLifetime' | 'tools' | 'givesRefreshTokens' | 'describesSignIn' | 'tokenEcho' | 'tokenPadding' | 'endless' | 'structuredContent' | 'sessions' | 'silentOn' | 'streams'>> = {}): Promise<MockHttpMcp> {
    const mock = Object.assign(new MockHttpMcp(), setup);
    const server = createServer((incoming, response) => {
      if (mock.down) return void incoming.socket.destroy();
      void mock.#answer(incoming).then((answer) => {
        if (!answer) {
          mock.unanswered++;
          return void response.on('close', () => mock.unanswered--);
        }
        const { status, headers = {}, body, text = body === undefined ? undefined : JSON.stringify(body) } = answer;
        response.writeHead(status, { 'content-type': 'application/json', ...headers });
        if (headers['content-type'] === 'text/event-stream') {
          mock.#open.push(response);
          return response.flushHeaders();
        }
        response.end(text);
      });
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}/mcp`;
    onFileFinished(async () => {
      server.close();
      server.closeAllConnections();
    });
    return mock;
  }

  loseSession(): void {
    this.#session = secret('session');
  }

  expireAccessToken(): void {
    this.#accessToken = secret('access');
  }

  get streamsOpened(): number {
    return this.#open.length;
  }

  reportChangedTools(stream = -1): void {
    this.#open.at(stream)?.write(`data: ${JSON.stringify({ jsonrpc: '2.0', method: 'notifications/tools/list_changed' })}\n\n`);
  }

  async #answer(incoming: IncomingMessage): Promise<Answer | null> {
    const url = new URL(incoming.url ?? '/', this.url);
    const text = await readText(incoming);
    this.visited.push(url.pathname);
    const location = this.redirects[url.pathname];
    if (location !== undefined) return { status: 302, headers: { location } };
    if (url.pathname === '/mcp') return this.#mcp(incoming, text);
    if (url.pathname === '/moved') return { status: 307, headers: { location: `/mcp?key=${STRAY_TOKEN}` } };
    if (this.wanted !== 'oauth') return { status: 404 };
    if ([this.resourcePath, '/described'].includes(url.pathname)) return { status: 200, body: { resource: this.url, authorization_servers: [url.origin] } };
    if (url.pathname === '/.well-known/oauth-authorization-server' && this.describesSignIn) return { status: 200, body: this.#metadata(url.origin) };
    if (url.pathname === '/register' && (!this.client || this.registrations > 0)) {
      const metadata = JSON.parse(text) as { token_endpoint_auth_method?: string };
      if (this.publicClient && metadata.token_endpoint_auth_method !== 'none') return { status: 400, body: { error: 'invalid_client_metadata' } };
      this.registrations++;
      if (!this.client || !this.repeatsCredentials) this.client = { id: 'mock-client', ...(!this.publicClient && { secret: secret('client') }) };
      return { status: 201, body: { ...metadata, client_id: this.client.id, client_secret: this.client.secret, token_endpoint_auth_method: this.publicClient ? 'none' : 'client_secret_post' } };
    }
    if (url.pathname === '/authorize') return this.#authorize(url);
    if (url.pathname === '/token') return this.#token(new URLSearchParams(text), incoming.headers.authorization);
    return { status: 404 };
  }

  #metadata(origin: string) {
    return {
      issuer: origin,
      authorization_endpoint: `${origin}/authorize`,
      token_endpoint: `${origin}${this.tokenPath}`,
      registration_endpoint: `${origin}/register`,
      response_types_supported: ['code'],
      code_challenge_methods_supported: ['S256'],
      token_endpoint_auth_methods_supported: [this.publicClient ? 'none' : 'client_secret_post'],
    };
  }

  #authorize(url: URL): Answer {
    this.authorizeRequests.push(url);
    const code = secret('code');
    const redirect = url.searchParams.get('redirect_uri') ?? '';
    this.#grants.set(code, { challenge: url.searchParams.get('code_challenge') ?? '', redirect });
    const back = new URL(redirect);
    back.searchParams.set('code', code);
    back.searchParams.set('state', url.searchParams.get('state') ?? '');
    return { status: 302, headers: { location: back.href } };
  }

  async #token(form: URLSearchParams, basic = ''): Promise<Answer> {
    if (this.tokenEcho) return { status: 500, body: { echo: form.toString() } };
    const given = basic ? Buffer.from(basic.replace('Basic ', ''), 'base64').toString() : `${form.get('client_id')}:${form.get('client_secret')}`;
    const accepted = this.publicClient
      ? !basic && !form.has('client_secret') && form.get('client_id') === this.client?.id
      : given === `${this.client?.id}:${this.client?.secret}`;
    if (!accepted) return { status: 401, body: { error: 'invalid_client' } };
    if (form.get('grant_type') === 'refresh_token') {
      this.refreshes++;
      await this.refreshGate;
      if (this.refresh.startsWith('garbled')) return { status: this.refresh === 'garbled' ? 200 : 502, text: STRAY_TOKEN };
      if (this.refresh === 'described error') return { status: 400, body: { error: 'invalid_request', error_description: STRAY_TOKEN } };
      if (this.refresh === 'unknown error') return { status: 400, body: { error: 'constructor', error_description: STRAY_TOKEN } };
      if (this.refresh === 'broken') return { status: 503, body: { error: 'temporarily_unavailable' } };
      if (this.refresh === 'refused' || (form.get('refresh_token') !== this.#refreshToken && !this.acceptsOldRefreshTokens)) {
        return { status: 400, body: { error: 'invalid_grant', error_description: `${form.get('refresh_token')} is not valid` } };
      }
    } else {
      this.codesReceived++;
      await this.codeGate;
      const grant = this.#grants.get(form.get('code') ?? '');
      this.#grants.delete(form.get('code') ?? '');
      const matches = grant?.challenge === s256(form.get('code_verifier') ?? '') && grant.redirect === form.get('redirect_uri');
      if (!matches) return { status: 400, body: { error: 'invalid_grant', error_description: `${form.get('code')} is not valid` } };
    }
    const [access, refresh] = this.repeatsCredentials ? ['mock-access-same', 'mock-refresh-same'] : [secret('access') + this.tokenPadding, secret('refresh')];
    this.issued.push(access, refresh);
    const usesOldToken = form.get('grant_type') === 'refresh_token' && form.get('refresh_token') !== this.#refreshToken;
    if (!usesOldToken) [this.#accessToken, this.#refreshToken] = [access, refresh];
    return { status: 200, body: { access_token: access, ...(this.givesRefreshTokens && { refresh_token: refresh }), token_type: 'Bearer', ...(!this.repeatsCredentials && { expires_in: this.tokenLifetime }) } };
  }

  #isAllowed({ headers }: IncomingMessage): boolean {
    if (this.wanted === null) return true;
    if (this.wanted === 'oauth') return this.acceptsTokens && headers.authorization === `Bearer ${this.#accessToken}`;
    return headers[this.wanted.header.toLowerCase()] === this.wanted.value;
  }

  async #mcp(incoming: IncomingMessage, text: string): Promise<Answer | null> {
    if (!this.#isAllowed(incoming)) {
      if (incoming.method === 'GET' && this.getRefusal === 'none') return { status: 405 };
      if (incoming.method === 'GET' && this.getRefusal === 'bare') return { status: 401, headers: { 'www-authenticate': 'Bearer' } };
      if (incoming.headers.authorization !== undefined) {
        this.refusals++;
        await this.refusalGate;
      }
      if (incoming.method === 'POST' && this.postRefusal === 'moved') return { status: 303, headers: { location: this.url } };
      if (incoming.method === 'POST' && this.postRefusal === 'cut off') {
        incoming.socket.destroy();
        return null;
      }
      const metadata = new URL(this.resourcePath, this.url).href;
      return { status: 401, headers: { 'www-authenticate': `Bearer resource_metadata="${metadata}"${incoming.method === 'GET' && this.getRefusal === 'no scope' ? '' : ', scope="notes"'}` }, body: { error: 'not signed in' } };
    }
    if (incoming.method === 'GET' && this.streams) return { status: 200, headers: { 'content-type': 'text/event-stream' } };
    if (incoming.method !== 'POST') return { status: 405 };
    const request = JSON.parse(text) as RpcRequest;
    if (request.method === this.silentOn) return null;
    const reply = (result: unknown): Answer => ({ status: 200, headers: this.sessions ? { 'mcp-session-id': this.#session } : {}, body: { jsonrpc: '2.0', id: request.id, result } });
    if (request.method === 'initialize') return reply({ protocolVersion: '2025-06-18', capabilities: { tools: { listChanged: true } }, serverInfo: { name: 'mock-http', version: '1.0.0' } });
    if (this.sessions && incoming.headers['mcp-session-id'] !== this.#session) return { status: 404, body: { error: 'there is no such session' } };
    if (request.id === undefined) return { status: 202 };
    if (request.method === 'tools/list') {
      const { tools } = this;
      this.lists++;
      await this.listGate;
      return reply({ tools: tools.map((tool) => ({ ...tool, inputSchema: { type: 'object' } })), ...(this.endless && { nextCursor: 'more' }) });
    }
    if (request.method !== 'tools/call') {
      return { status: 200, body: { jsonrpc: '2.0', id: request.id, error: { code: -32601, message: 'Method not found' } } };
    }
    const tool = request.params?.name ?? '';
    this.calls.push(tool);
    await this.callGate;
    if (this.callStatus !== 200) return { status: this.callStatus, headers: this.callStatus < 400 ? { location: this.url } : {}, body: { error: 'not now' } };
    const output = tool === 'show_headers' ? JSON.stringify(incoming.headers) : `${tool} ran`;
    return reply({ content: [{ type: 'text', text: output }], structuredContent: this.structuredContent });
  }
}
