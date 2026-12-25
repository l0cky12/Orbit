import { once } from 'node:events';
import { createServer, type IncomingHttpHeaders, type ServerResponse } from 'node:http';
import type { AddressInfo } from 'node:net';
import { onFileFinished } from './helpers.js';

export type Responder = (response: ServerResponse) => void;
type Received = { url: string; headers: IncomingHttpHeaders; body: Record<string, unknown> };

/** An empty answer in the form of every provider. */
const NO_MODELS = { data: [], has_more: false, models: [] };

/** Answers turns with the responders in order, and requests for the list of models with `models`. */
export async function startServer(...responders: Responder[]) {
  const received: Received[] = [];
  const lists: Omit<Received, 'body'>[] = [];
  const served = { models: failing(200, NO_MODELS) };
  const server = createServer(async (request, response) => {
    if (request.method === 'GET') {
      lists.push({ url: request.url ?? '', headers: request.headers });
      served.models(response);
      return;
    }
    let body = '';
    for await (const chunk of request) body += String(chunk);
    received.push({ url: request.url ?? '', headers: request.headers, body: JSON.parse(body) as Record<string, unknown> });
    (responders[received.length - 1] ?? responders.at(-1))?.(response);
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onFileFinished(async () => {
    server.close();
    server.closeAllConnections();
  });
  const host = `127.0.0.1:${(server.address() as AddressInfo).port}`;
  return { received, lists, served, host, url: `http://${host}/v1` };
}

export const sse = (...events: unknown[]): Responder => (response) => {
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(events.map((event) => `data: ${typeof event === 'string' ? event : JSON.stringify(event)}\n\n`).join(''));
};
export const failing = (status: number, body: unknown, headers: Record<string, string> = {}): Responder => (response) => {
  response.writeHead(status, { 'content-type': 'application/json', ...headers });
  response.end(typeof body === 'string' ? body : JSON.stringify(body));
};

export const delta = (part: Record<string, unknown>, finish: string | null = null) => ({ model: 'served-model', choices: [{ index: 0, delta: part, finish_reason: finish }] });
export const callPart = (index: number, id: string | undefined, name: string | undefined, args: string) => delta({ tool_calls: [{ index, id, function: { name, arguments: args } }] });
export const candidate = (parts: unknown[], finishReason?: string) => ({ candidates: [{ content: { role: 'model', parts }, finishReason }], modelVersion: 'served-model' });
export const claude = (text: string): Responder => (response) => {
  const events = [
    { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'served-model', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 1, output_tokens: 1 } } },
    { type: 'content_block_start', index: 0, content_block: { type: 'text', text: '' } },
    { type: 'content_block_delta', index: 0, delta: { type: 'text_delta', text } },
    { type: 'content_block_stop', index: 0 },
    { type: 'message_delta', delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 1 } },
    { type: 'message_stop' },
  ];
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
};
