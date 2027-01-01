// Only inference is simulated. Enrollment uses the production Home gateway in its own disposable profile.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { startDaemon } from '../../dist/daemon.js';
import { initHome } from '../../dist/home/account.js';

const home = process.argv[2];
mkdirSync(home);
writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
await initHome(home, 'acp@example.test', 'discard this profile', 0);
const daemon = await startDaemon(home, { cliFolders: [], keychain: 'encrypted-file' });
assert.ok(daemon.homeUrl);

const server = createServer(async (request, response) => {
  assert.equal(request.method, 'POST');
  assert.equal(request.url, '/v1/chat/completions');
  const { messages, model, stream } = await json(request);
  assert.equal(model, 'deterministic');
  const transcript = JSON.stringify(messages);
  const state = [...transcript.matchAll(/Check ACP for (standalone|enrolled|disconnected)/g)].at(-1)?.[1];
  if (state === 'enrolled') assert.ok(transcript.includes('Loopback model received standalone through OpenCode.'));
  if (state === 'disconnected') assert.ok(transcript.includes('Loopback model received enrolled through OpenCode.'));
  const content = state
    ? JSON.stringify({ text: `Loopback model received ${state} through OpenCode.`, tool_calls: [] })
    : 'Conversation title';
  const base = { id: 'chatcmpl-loopback', model, created: 1 };
  const message = { role: 'assistant', content };
  const usage = { prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 };
  if (!stream) {
    response.writeHead(200, { 'content-type': 'application/json' });
    response.end(JSON.stringify({ ...base, object: 'chat.completion', choices: [{ index: 0, message, finish_reason: 'stop' }], usage }));
    return;
  }
  response.writeHead(200, { 'content-type': 'text/event-stream' });
  const chunk = (delta, finish_reason) => {
    const data = { ...base, object: 'chat.completion.chunk', choices: [{ index: 0, delta, finish_reason }], ...(finish_reason && { usage }) };
    response.write(`data: ${JSON.stringify(data)}\n\n`);
  };
  chunk(message, null);
  chunk({}, 'stop');
  response.end('data: [DONE]\n\n');
});
server.listen(0, '127.0.0.1', () => console.log(daemon.homeUrl, `http://127.0.0.1:${server.address().port}`));
