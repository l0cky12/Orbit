import { once } from 'node:events';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { Secrets } from '../src/secrets.js';
import { call, makeHome, onFileFinished, Session, shell, spawnDaemon, startInProcess, type Home } from './helpers.js';

const SECRET = 'dummy"s3cret/value+1';
const API_KEY = 'dummy-anthropic-key-0123456789';
const forms = (secret: string) => [
  secret,
  JSON.stringify(secret).slice(1, -1),
  JSON.stringify(JSON.stringify(secret).slice(1, -1)).slice(1, -1),
  encodeURIComponent(secret),
  Buffer.from(secret).toString('hex'),
  Buffer.from(secret).toString('base64').replace(/=+$/, ''),
];
const leaks = (text: string, secret = SECRET) => forms(secret).filter((form) => text.includes(form));

const databaseText = (home: Home) =>
  readdirSync(home.path)
    .filter((name) => name.startsWith('agentd.sqlite'))
    .map((name) => readFileSync(join(home.path, name), 'latin1'))
    .join('\n');

type Reply = { text: string } | { tool: string; input: unknown };

async function startStubAnthropic(replies: Reply[]) {
  const bodies: string[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    bodies.push(body);
    const reply = replies[bodies.length - 1] ?? { text: 'done' };
    const block = 'text' in reply ? { type: 'text', text: '' } : { type: 'tool_use', id: `toolu_${bodies.length}`, name: reply.tool, input: {} };
    const delta = 'text' in reply ? { type: 'text_delta', text: reply.text } : { type: 'input_json_delta', partial_json: JSON.stringify(reply.input) };
    const events = [
      { type: 'message_start', message: { id: 'msg_1', type: 'message', role: 'assistant', model: 'claude-opus-5-6', content: [], stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } } },
      { type: 'content_block_start', index: 0, content_block: block },
      { type: 'content_block_delta', index: 0, delta },
      { type: 'content_block_stop', index: 0 },
      { type: 'message_delta', delta: { stop_reason: 'text' in reply ? 'end_turn' : 'tool_use', stop_sequence: null }, usage: { output_tokens: 5 } },
      { type: 'message_stop' },
    ];
    response.writeHead(200, { 'content-type': 'text/event-stream' });
    response.end(events.map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`).join(''));
  });
  server.listen(0, '127.0.0.1');
  await once(server, 'listening');
  onFileFinished(async () => server.close());
  return { bodies, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}` };
}

describe.concurrent('secret redaction', () => {
  it('keeps secrets out of the database, the wire, the API and the logs while tools receive them', async ({ expect }) => {
    const env = { DEMO: '{{secret:DEMO}}' };
    const stub = await startStubAnthropic([
      { tool: 'run_command', input: { program: 'sh', args: ['-c', 'printf %s "$DEMO" > received.txt; printf "%s\\n" "$DEMO"; printf %s "$DEMO" | base64; printf %s "$DEMO" | od -An -tx1 | tr -d " \\n"; echo "$DEMO" >&2'], env } },
      { tool: 'write_file', input: { path: 'config.ini', content: 'key={{secret:DEMO}}' } },
      { tool: 'read_file', input: { path: 'config.ini' } },
      { tool: 'run_command', input: { program: '{{secret:DEMO}}' } },
      { tool: 'remember', input: { fact: `the key is ${SECRET}` } },
      { tool: 'remember', input: { fact: 'injected {{secret:DEMO}}' } },
      { text: `the key was ${SECRET}` },
    ]);
    const home = makeHome({ provider: { kind: 'anthropic', baseURL: stub.url } }, { DEMO: SECRET });
    const daemon = await spawnDaemon(home, { env: { ANTHROPIC_API_KEY: API_KEY, ANTHROPIC_AUTH_TOKEN: '' } });
    const session = await Session.create(daemon.api);
    await session.post(`my key is ${SECRET}, use it. The other one is ${API_KEY}.`);
    expect(await session.approveAll()).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });

    expect(home.read('received.txt')).toBe(SECRET);
    expect(home.read('config.ini')).toBe(`key=${SECRET}`);
    const results = await session.results();
    expect(results.map((result) => result.status)).toEqual(['ok', 'ok', 'ok', 'error', 'ok', 'ok']);
    expect(results[0]?.output.match(/\[redacted:DEMO\]/g)).toHaveLength(4);
    expect(results[2]?.output).toBe('key=[redacted:DEMO]');

    const cron = await daemon.api.call('POST', '/v1/cron', { expression: '0 0 1 1 *', prompt: `use ${SECRET}` });
    const seen = {
      wire: stub.bodies.join('\n'),
      database: databaseText(home),
      api: JSON.stringify([await session.view(), await session.events(), cron, await daemon.api.call('GET', '/v1/memories'), await daemon.api.call('GET', '/v1/sessions')]),
      log: daemon.log.join('\n'),
    };
    expect(stub.bodies).toHaveLength(7);
    expect(seen.wire).toContain('{{secret:DEMO}}');
    expect(seen.database).toContain('[redacted:DEMO]');
    for (const text of Object.values(seen)) {
      expect(leaks(text)).toEqual([]);
      expect(leaks(text, API_KEY)).toEqual([]);
    }
    await daemon.kill('SIGTERM');
    expect(leaks(databaseText(home))).toEqual([]);
  });

  it('hides a secret that the capture limit cuts in half', async ({ expect }) => {
    const secret = Array.from({ length: 64 }, (_, index) => String.fromCharCode(65 + (index % 26))).join('') + '-long';
    const home = makeHome({ outputLimitBytes: 100 }, { LONG: secret });
    const { api } = await startInProcess(home);
    for (let padding = 0; padding < secret.length; padding += 7) writeFileSync(home.file(`${padding}.txt`), 'x'.repeat(padding) + secret.repeat(20));
    const session = await Session.create(api);
    const names = readdirSync(home.workspace);
    await session.send(names.map((name) => call('read_file', { path: name })).join('\n'));
    const results = await session.results();
    expect(results).toHaveLength(names.length);
    for (const { output } of results) expect(output).toMatch(/^x*(\[redacted:LONG\])+(\[[A-Za-z:]*)?\n\[output cut\]$/);
  });

  it('keeps the daemon credentials out of the environment of a command', async ({ expect }) => {
    const home = makeHome();
    const daemon = await spawnDaemon(home, { env: { ANTHROPIC_API_KEY: API_KEY } });
    const session = await Session.create(daemon.api);
    await session.post(shell('env'));
    await session.approveAll();
    const [result] = await session.results();
    expect(result?.output).toContain('AGENTD_OWNER=');
    expect(result?.output).not.toContain('ANTHROPIC');
  });
});

it('refuses secrets that are too short to redact safely', ({ expect }) => {
  expect(() => new Secrets({ PIN: '1234' })).toThrow('shorter than 8');
});
