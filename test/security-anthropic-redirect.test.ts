import { once } from 'node:events';
import { createServer, type RequestListener } from 'node:http';
import type { AddressInfo } from 'node:net';
import { it } from 'vitest';
import { AnthropicProvider } from '../src/anthropic.js';
import { onFileFinished } from './helpers.js';

const FAKE_KEY = 'fake-anthropic-key-0123456789';

async function serve(answer: RequestListener): Promise<string> {
  const server = createServer(answer).listen(0, '127.0.0.1');
  await once(server, 'listening');
  onFileFinished(async () => server.close());
  return `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
}

it.for([301, 302, 303, 307, 308])('a %i redirect does not carry the conversation or the Anthropic key to another address', async (status, { expect }) => {
  const redirected: unknown[] = [];
  const other = await serve(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    redirected.push({ key: request.headers.authorization, body });
    response.writeHead(400).end('{}');
  });
  const keys: unknown[] = [];
  const baseURL = await serve((request, response) => {
    keys.push(request.headers.authorization);
    request.resume();
    response.writeHead(status, { location: `${other}/v1/messages` }).end();
  });
  const provider = new AnthropicProvider({ model: 'fake', effort: 'low', baseURL }, { name: 'ANTHROPIC_API_KEY', value: FAKE_KEY, source: 'secrets.json' });
  const asked = provider.complete(
    { system: '', tools: [], allowTools: false, messages: [{ role: 'user', content: [{ type: 'text', text: 'private question' }] }] },
    AbortSignal.timeout(20_000),
  );
  await expect(asked).rejects.toThrow(String(status));
  expect(keys).toEqual([`Bearer ${FAKE_KEY}`]);
  expect(redirected).toEqual([]);
});
