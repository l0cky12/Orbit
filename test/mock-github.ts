import { createHash } from 'node:crypto';
import { once } from 'node:events';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onFileFinished } from './helpers.js';

export const GITHUB_TOKEN = 'mock-github-token-123';
const REPOSITORY = '/repos/ana/site';

/** Answers the first page of a list with an ETag, as GitHub does. */
export class MockGitHub {
  readonly requests: { path: string; status: number }[] = [];
  readonly answers: Record<string, unknown> = { '/user': { login: 'ana' } };
  refusal: { status: number; message: string } | null = null;
  isDown = false;
  url = '';

  static async start(): Promise<MockGitHub> {
    const mock = new MockGitHub();
    const server = createServer((request, response) => {
      if (mock.isDown) return void request.socket.destroy();
      const url = new URL(request.url ?? '/', 'http://mock');
      const page = Number(url.searchParams.get('page') ?? 1);
      const size = Number(url.searchParams.get('per_page') ?? 30);
      const whole = mock.answers[url.pathname] ?? [];
      const part = Array.isArray(whole) ? whole.slice((page - 1) * size, page * size) : whole;
      const answer = JSON.stringify(mock.refusal ?? (url.pathname.endsWith('/actions/runs') ? { workflow_runs: part } : part));
      const etag = `"${createHash('sha256').update(answer).digest('base64url')}"`;
      const isKnown = mock.refusal === null && request.headers['if-none-match'] === etag;
      const status = request.headers.authorization !== `Bearer ${GITHUB_TOKEN}` ? 401 : (mock.refusal?.status ?? (isKnown ? 304 : 200));
      mock.requests.push({ path: `${url.pathname}${url.search}`, status });
      // A connection left open would close by itself while a slow test is about to use it again.
      response.writeHead(status, { 'content-type': 'application/json', connection: 'close', etag }).end(status === 304 ? undefined : answer);
    });
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    mock.url = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
    onFileFinished(async () => {
      server.close();
      server.closeAllConnections();
    });
    return mock;
  }

  set(path: string, answer: unknown): void {
    this.answers[`${REPOSITORY}${path}`] = answer;
  }
}
