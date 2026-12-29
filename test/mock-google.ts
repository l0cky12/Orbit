import { createHash, randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { text } from 'node:stream/consumers';
import type { GoogleUrls } from '../src/google/oauth.js';
import { onFileFinished } from './helpers.js';

export const CLIENT = { id: 'mock-client.apps.example', secret: 'mock-google-client-secret' };
export const ANA = { sub: '1001', email: 'ana@example.com' };
export const BO = { sub: '1002', email: 'bo@example.com' };
type User = typeof ANA;

type Grant = { user: User; scopes: string[] };
type Code = Grant & { challenge: string; redirectUrl: string; consent: boolean };
export type ApiRequest = { email: string; ifMatch?: string; method: string; path: string; query: URLSearchParams; body: unknown };

const randomName = (kind: string) => `mock-${kind}-${randomBytes(12).toString('hex')}`;
const encoded = (value: unknown) => Buffer.from(JSON.stringify(value)).toString('base64url');

export class MockGoogle {
  user = ANA;
  client = CLIENT;
  /** Google documents that a desktop client does not get earlier scopes back, whatever include_granted_scopes says. */
  mergesScopes = false;
  refreshTokens: 'always' | 'with consent' = 'always';
  unticked: string[] = [];
  refusal: { status: number; error: string; error_description?: string } | null = null;
  tokenLifetime = 3_600;
  tokenGate: Promise<void> = Promise.resolve();
  acceptsAccessTokens = true;
  answers: Record<string, unknown> = {};
  readonly authorizations: URLSearchParams[] = [];
  readonly refreshes: string[] = [];
  readonly revoked: string[] = [];
  readonly requests: ApiRequest[] = [];
  readonly live = new Map<string, Grant>();
  readonly #access = new Map<string, Grant>();
  readonly #codes = new Map<string, Code>();
  #origin = '';

  static async start(): Promise<MockGoogle> {
    const mock = new MockGoogle();
    const server = createServer((request, response) => void mock.#serve(request, response));
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    mock.#origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    onFileFinished(async () => {
      server.close();
      server.closeAllConnections();
    });
    return mock;
  }

  get urls(): GoogleUrls {
    const at = (path: string) => `${this.#origin}/${path}`;
    return {
      authorize: at('authorize'), token: at('token'), revoke: at('revoke'),
      gmail: at('gmail'), calendar: at('calendar'), sheets: at('sheets'), docs: at('docs'), drive: at('drive'),
      tasks: at('tasks'), slides: at('slides'), people: at('people'),
    };
  }

  dropAccessTokens(): void {
    this.#access.clear();
  }

  async #serve(request: IncomingMessage, response: ServerResponse): Promise<void> {
    const url = new URL(request.url ?? '/', this.#origin);
    const body = await text(request);
    if (url.pathname === '/authorize') return void response.writeHead(302, { location: this.#authorize(url.searchParams) }).end();
    const [status, answer] = await this.#answer(url, request, body);
    response.writeHead(status, { 'content-type': 'application/json' }).end(status === 204 ? undefined : JSON.stringify(answer));
  }

  #authorize(query: URLSearchParams): string {
    this.authorizations.push(query);
    const asked = (query.get('scope') ?? '').split(' ').filter((scope) => !this.unticked.some((name) => scope.endsWith(name)));
    const earlier = this.mergesScopes ? [...this.live.values()].filter(({ user }) => user.sub === this.user.sub).flatMap(({ scopes }) => scopes) : [];
    const code = randomName('code');
    const redirectUrl = query.get('redirect_uri') ?? '';
    this.#codes.set(code, {
      user: this.user,
      scopes: [...new Set([...asked, ...earlier])],
      challenge: query.get('code_challenge') ?? '',
      redirectUrl,
      consent: (query.get('prompt') ?? '').includes('consent'),
    });
    return `${redirectUrl}?${new URLSearchParams({ state: query.get('state') ?? '', code })}`;
  }

  async #answer(url: URL, request: IncomingMessage, body: string): Promise<[number, unknown]> {
    const form = new URLSearchParams(body);
    if (url.pathname === '/token') return this.#token(form);
    if (url.pathname === '/revoke') {
      this.revoked.push(form.get('token') ?? '');
      return [200, {}];
    }
    const grant = this.acceptsAccessTokens ? this.#access.get((request.headers.authorization ?? '').replace('Bearer ', '')) : undefined;
    if (!grant) return [401, { error: { message: 'Invalid Credentials' } }];
    this.requests.push({ email: grant.user.email, ...(request.headers['if-match'] && { ifMatch: request.headers['if-match'] }), method: request.method ?? '', path: url.pathname, query: url.searchParams, body: body === '' ? null : JSON.parse(body) });
    if (request.method === 'DELETE') return [204, null];
    const key = `${request.method} ${url.pathname}`;
    const answer = this.answers[`${key}?pageToken=${url.searchParams.get('pageToken')}`] ?? this.answers[key];
    return answer === undefined ? [404, { error: { message: 'Requested entity was not found.' } }] : [200, answer];
  }

  async #token(form: URLSearchParams): Promise<[number, unknown]> {
    if (form.get('client_id') !== this.client.id || form.get('client_secret') !== this.client.secret) return [401, { error: 'invalid_client' }];
    if (form.get('grant_type') === 'authorization_code') return this.#redeem(form);
    const refreshToken = form.get('refresh_token') ?? '';
    this.refreshes.push(refreshToken);
    await this.tokenGate;
    if (this.refusal) {
      const { status, ...answer } = this.refusal;
      return [status, answer];
    }
    const grant = this.live.get(refreshToken);
    return grant ? [200, this.#issue(grant)] : [400, { error: 'invalid_grant' }];
  }

  #redeem(form: URLSearchParams): [number, unknown] {
    const code = this.#codes.get(form.get('code') ?? '');
    this.#codes.delete(form.get('code') ?? '');
    const challenge = createHash('sha256').update(form.get('code_verifier') ?? '').digest('base64url');
    if (!code || code.challenge !== challenge || code.redirectUrl !== form.get('redirect_uri')) return [400, { error: 'invalid_grant' }];
    const idToken = ['', encoded({ ...code.user, aud: this.client.id }), ''].join('.');
    if (this.refreshTokens === 'with consent' && !code.consent) return [200, { ...this.#issue(code), id_token: idToken }];
    const refreshToken = randomName('refresh');
    this.live.set(refreshToken, code);
    return [200, { ...this.#issue(code), id_token: idToken, refresh_token: refreshToken }];
  }

  #issue(grant: Grant) {
    const token = randomName('access');
    this.#access.set(token, grant);
    return { access_token: token, expires_in: this.tokenLifetime, scope: grant.scopes.join(' '), token_type: 'Bearer' };
  }
}
