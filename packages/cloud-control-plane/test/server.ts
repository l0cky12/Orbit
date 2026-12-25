import { once } from 'node:events';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';

export interface Reply {
  readonly status?: number;
  readonly body?: unknown;
}
export type Handler = (method: string, url: URL, body: string, request: IncomingMessage) => Reply | Promise<Reply>;

export interface Listening {
  readonly url: string;
  close(): void;
}

export async function serve(handle: Handler, port = 0): Promise<Listening> {
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request as AsyncIterable<Buffer>) chunks.push(chunk);
    try {
      const { status = 200, body } = await handle(request.method ?? '', new URL(request.url ?? '/', 'http://localhost'), Buffer.concat(chunks).toString(), request);
      response.writeHead(status, { 'content-type': 'application/json' }).end(body === undefined ? '' : JSON.stringify(body));
    } catch (error) {
      response.writeHead(500).end(String(error));
    }
  });
  server.listen(port, '127.0.0.1');
  await once(server, 'listening');
  return {
    url: `http://127.0.0.1:${(server.address() as AddressInfo).port}`,
    close() {
      server.close();
      server.closeAllConnections();
    },
  };
}
