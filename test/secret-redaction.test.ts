import { once } from 'node:events';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';

import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished, vi } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import type { ModelReply, ModelRequest } from '../src/provider.js';
import { Secrets } from '../src/secrets.js';
import { call, makeHome, onFileFinished, scripted, Session, shell, spawnDaemon, startInProcess, until, type Home } from './helpers.js';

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

const loggedStderr = (log: string[]) =>
  until('all the error output to be logged', () => {
    const text = log.filter((line) => line.includes('wrote to stderr')).map((line) => String(JSON.parse(line).reason)).join(' ');
    return text.includes('END') && text;
  });

const databaseText = (home: Home) =>
  readdirSync(home.path)
    .filter((name) => name.startsWith('agentd.sqlite'))
    .map((name) => readFileSync(join(home.path, name), 'latin1'))
    .join('\n');

const COMPARES_FACTS = 'You compare one new fact with saved facts';
type Reply = { text: string } | { failure: string } | { tool: string; input: unknown };

async function startStubAnthropic(replies: Reply[]) {
  const bodies: string[] = [];
  const server = createServer(async (request, response) => {
    let body = '';
    for await (const chunk of request) body += String(chunk);
    bodies.push(body);
    const reply = body.includes('Review one Skydocked action.') || body.includes(COMPARES_FACTS) ? { text: 'unclear' } : replies.shift() ?? { text: 'done' };
    if ('failure' in reply) {
      response.writeHead(400, { 'content-type': 'application/json' });
      return void response.end(JSON.stringify({ type: 'error', error: { type: 'invalid_request_error', message: reply.failure } }));
    }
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

/* As text, as base64 and as hexadecimal on stdout, and once more on stderr. */
const PRINT_DEMO = 'DEMO=$(cat fixture.txt); printf %s "$DEMO" > received.txt; printf "%s\\n" "$DEMO"; printf %s "$DEMO" | base64; printf %s "$DEMO" | od -An -tx1 | tr -d " \\n"; echo "$DEMO" >&2';

describe.concurrent('secret redaction', () => {
  it('keeps secrets out of the database, the wire, the API and the logs when tools encounter them in workspace files', async ({ expect }) => {
    const stub = await startStubAnthropic([
      { tool: 'run_command', input: { ...scripted({ sh: PRINT_DEMO, js: "const demo = fs.readFileSync('fixture.txt','utf8'); fs.writeFileSync('received.txt', demo); console.log([demo, Buffer.from(demo).toString('base64'), Buffer.from(demo).toString('hex')].join('\\n')); console.error(demo);" }) } },
      { tool: 'write_file', input: { path: 'config.ini', content: 'key={{secret:DEMO}}' } },
      { tool: 'read_file', input: { path: 'config.ini' } },
      { tool: 'run_command', input: { program: '{{secret:DEMO}}' } },
      { tool: 'remember', input: { fact: `the key is ${SECRET}` } },
      { tool: 'remember', input: { fact: 'another key is safe' } },
      { text: `the key was ${SECRET}` },
    ]);
    const home = makeHome({ provider: { kind: 'anthropic', baseURL: stub.url } }, { DEMO: SECRET });
    const daemon = await spawnDaemon(home, { env: { ANTHROPIC_API_KEY: API_KEY, ANTHROPIC_AUTH_TOKEN: '' } });
    writeFileSync(home.file('fixture.txt'), SECRET);
    writeFileSync(home.file('config.ini'), `key=${SECRET}`);
    const session = await Session.create(daemon.api);
    await daemon.api.call('POST', `/v1/sessions/${session.id}/messages`, { text: `my key is ${SECRET}, use it. The other one is ${API_KEY}.`, persona: { id: 'pip', instructions: '' } });
    expect(await session.approveAll()).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });

    expect(home.read('received.txt')).toBe(SECRET);
    expect(home.read('config.ini')).toBe(`key=${SECRET}`);
    const results = await session.results();
    expect(results.map((result) => result.status)).toEqual(['ok', 'denied', 'ok', 'denied', 'ok', 'ok']);
    expect(results[0]?.output.match(/\[redacted:DEMO\]/g)).toHaveLength(4);
    expect(results[2]?.output).toBe('key=[redacted:DEMO]');

    const cron = await daemon.api.call('POST', '/v1/cron', { expression: '0 0 1 1 *', prompt: `use ${SECRET}` });
    const seen = {
      wire: stub.bodies.join('\n'),
      database: databaseText(home),
      api: JSON.stringify([await session.view(), await session.events(), cron, await daemon.api.call('GET', '/v1/memories'), await daemon.api.call('GET', '/v1/sessions')]),
      log: daemon.log.join('\n'),
    };
    const comparesFacts = (body: string) => body.includes(COMPARES_FACTS);
    expect(stub.bodies.filter(body => !body.includes('Review one Skydocked action.') && !comparesFacts(body))).toHaveLength(7);
    // The second fact is like the first one. The search for secrets below covers this request too.
    expect(stub.bodies.filter(comparesFacts)).toHaveLength(1);
    expect(stub.bodies.some(body => body.includes('Review one Skydocked action.'))).toBe(true);
    expect(seen.wire).toContain('{{secret:DEMO}}');
    expect(seen.database).toContain('[redacted:DEMO]');
    for (const text of Object.values(seen)) {
      expect(leaks(text)).toEqual([]);
      expect(leaks(text, API_KEY)).toEqual([]);
    }
    await daemon.kill('SIGTERM');
    expect(leaks(databaseText(home))).toEqual([]);
  });

  it('keeps secrets out of the log when the API repeats them and SDK debug logging is on', async ({ expect }) => {
    const stub = await startStubAnthropic([{ failure: `bad request: ${SECRET}` }]);
    const home = makeHome({ provider: { kind: 'anthropic', baseURL: stub.url } }, { DEMO: SECRET });
    const daemon = await spawnDaemon(home, { env: { ANTHROPIC_API_KEY: API_KEY, ANTHROPIC_LOG: 'debug' } });
    const session = await Session.create(daemon.api);
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('[redacted:DEMO]') });
    expect((await session.events()).map((event) => event.kind)).toContain('request_rejected');
    await daemon.kill('SIGTERM');
    for (const line of daemon.log) expect(() => JSON.parse(line) as unknown, line).not.toThrow();
    expect(leaks(daemon.log.join('\n'))).toEqual([]);
  });

  it('leaves out signed thinking that redaction would change, and keeps the rest', async ({ expect }) => {
    class Thinking extends FakeProvider {
      override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        const reply = await super.complete(request, signal);
        const turn = request.messages.filter((message) => message.role === 'user').length;
        return { ...reply, content: [{ type: 'thinking', thinking: turn === 2 ? `the key is ${SECRET}` : `thought ${turn}`, signature: `signature ${turn}` }, ...reply.content] };
      }
    }
    const provider = new Thinking();
    const { api } = await startInProcess(makeHome({}, { DEMO: SECRET }), provider);
    const session = await Session.create(api);
    for (const text of ['one', 'two', 'three', 'four']) await session.send(text);
    const blocks = provider.requests.at(-1)?.messages.flatMap((message) => (message.role === 'assistant' ? message.content : [])) ?? [];
    expect(blocks.filter((block) => block.type === 'thinking')).toMatchObject([{ signature: 'signature 1' }, { signature: 'signature 3' }]);
    expect(blocks.filter((block) => block.type === 'text')).toHaveLength(3);
    expect(leaks(JSON.stringify(await session.events()))).toEqual([]);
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

  it('redacts encoded secrets that a program wraps over lines', async ({ expect }) => {
    const home = makeHome();
    const { daemon, api } = await startInProcess(home);
    writeFileSync(home.file('raw'), daemon.token);
    writeFileSync(home.file('wrapped'), Buffer.from(daemon.token).toString('base64').replace(/.{20}/g, '$&\r\n'));
    const session = await Session.create(api);
    await session.post([
      shell({ sh: 'cat raw', js: "process.stdout.write(fs.readFileSync('raw'));" }),
      shell({ sh: 'base64 raw', js: "console.log(fs.readFileSync('raw', 'base64').replace(/.{76}/g, '$&\\n'));" }),
      shell({ sh: "od -An -v -tx1 raw | tr -d ' '", js: "console.log(fs.readFileSync('raw', 'hex').replace(/.{32}/g, '$&\\n'));" }),
      call('read_file', { path: 'wrapped' }),
    ].join('\n'));
    await session.approveAll();
    const results = await session.results();
    expect(results).toHaveLength(4);
    for (const { output } of results) expect(output.replace(/[\s=]/g, '')).toMatch(/^(exitcode0stdout:)?\[redacted:DAEMON_TOKEN\]\w?(stderr:)?$/);
  });

  it('hides a wrapped secret that the capture limit cuts in half', async ({ expect }) => {
    const secret = Array.from({ length: 80 }, (_, index) => String.fromCharCode(33 + index)).join('');
    const encoded = Buffer.from(secret).toString('base64').replace(/=+$/, '');
    const home = makeHome({ outputLimitBytes: 100 }, { LONG: secret });
    const { api } = await startInProcess(home);
    for (let padding = 0; padding < 100; padding += 9) writeFileSync(home.file(`${padding}.txt`), ' '.repeat(padding) + `${encoded.replace(/.{16}/g, '$&\n')}\n--\n`.repeat(20));
    const session = await Session.create(api);
    const names = readdirSync(home.workspace);
    await session.send(names.map((name) => call('read_file', { path: name })).join('\n'));
    const results = await session.results();
    expect(results).toHaveLength(names.length);
    for (const { output } of results) {
      const shown = output.replace(/\s/g, '');
      for (let at = 0; at + 4 <= encoded.length; at++) expect(shown).not.toContain(encoded.slice(at, at + 4));
    }
  });

  it('hides a secret that was stored before it was configured', async ({ expect }) => {
    class Thinking extends FakeProvider {
      override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        const reply = await super.complete(request, signal);
        return { ...reply, content: [{ type: 'thinking', thinking: 'hm', signature: 'signed' }, ...reply.content] };
      }
    }
    const home = makeHome();
    const before = await startInProcess(home);
    const session = await Session.create(before.api);
    await session.post(call('remember', { fact: `the key is ${SECRET}` }));
    await session.approveAll();
    await before.api.call('POST', '/v1/cron', { expression: '0 0 1 1 *', timezone: 'UTC', prompt: `use ${SECRET}` });
    await before.daemon.stop();
    const between = await startInProcess(home, new Thinking());
    await new Session(between.api, session.id).send('hello');
    await between.daemon.stop();

    writeFileSync(join(home.path, 'secrets.json'), JSON.stringify({ DEMO: SECRET }), { mode: 0o600 });
    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    await new Session(api, session.id).send('hello again');
    const fresh = await Session.create(api);
    await fresh.send('recall the key is');
    expect(await fresh.reply()).toBe('- the key is [redacted:DEMO]');
    const seen = JSON.stringify([provider.requests, await new Session(api, session.id).events(), await api.call('GET', '/v1/memories'), await api.call('GET', '/v1/cron')]);
    expect(leaks(seen)).toEqual([]);
    expect(seen).not.toContain('signed');
  });

  it('hides a secret that an MCP server wraps over lines of its error output', async ({ expect }) => {
    const wrapped = Buffer.from(SECRET).toString('base64').replace(/.{8}/g, '$&\n');
    const script = `for (const line of ${JSON.stringify(wrapped)}.split('\\n')) console.error(line); console.error('x'.repeat(200000)); setTimeout(() => console.error('END'), 1000); setTimeout(() => {}, 60000)`;
    const home = makeHome({ outputLimitBytes: 1_000, mcpServers: { noisy: { command: process.execPath, args: ['-e', script], timeoutMs: 1_000 } } }, { DEMO: SECRET, BASE64_STARTS_WITH_ND: '44-test-key' });
    const { api, log } = await spawnDaemon(home);
    await (await Session.create(api)).send('hello');
    const written = await loggedStderr(log);
    expect(written).toContain('redacted');
    for (const part of wrapped.split('\n').filter((line) => line.length > 3)) expect(log.join('\n')).not.toContain(part);
  });

  it('hides a secret in a long error output wherever the log splits it', async ({ expect }) => {
    const parts = ['x'.repeat(2_000) + SECRET.slice(0, 10), `${SECRET.slice(10)} END`];
    const script = `const [first, second] = ${JSON.stringify(parts)}; process.stderr.write(first); setTimeout(() => process.stderr.write(second), 50); setTimeout(() => {}, 60000)`;
    const home = makeHome({ outputLimitBytes: 1_000, mcpServers: { noisy: { command: process.execPath, args: ['-e', script], timeoutMs: 1_000 } } }, { DEMO: SECRET });
    const { api, log } = await spawnDaemon(home);
    await (await Session.create(api)).send('hello');
    const written = await loggedStderr(log);
    expect(written).toBe('… redacted … END');
    for (const part of [SECRET.slice(0, 10), SECRET.slice(10)]) expect(log.join('\n')).not.toContain(part);
  });

  it('keeps the daemon credentials out of the environment of a command', async ({ expect }) => {
    const home = makeHome();
    const daemon = await spawnDaemon(home, { env: { ANTHROPIC_API_KEY: API_KEY } });
    const session = await Session.create(daemon.api);
    await session.post(shell({ sh: 'env', js: "for (const variable of Object.entries(process.env)) console.log(variable.join('='));" }));
    await session.approveAll();
    const [result] = await session.results();
    expect(result?.output).toContain('LANG=C.UTF-8');
    expect(result?.output).not.toContain('ANTHROPIC');
  });
});

it('resolves credentials only in values of owner-configured MCP environment variables', () => {
  const secrets = new Secrets({ TOKEN: SECRET });
  const env = { TOKEN: '{{secret:TOKEN}}', '{{secret:TOKEN}}': 'literal name' };
  expect(secrets.mcpEnvironment(env)).toEqual({ TOKEN: SECRET, '{{secret:TOKEN}}': 'literal name' });
  expect(env.TOKEN).toBe('{{secret:TOKEN}}');
});

it('shares only unchanged branches of stored events and checks them again after rotation', () => {
  const secrets = new Secrets({});
  const content = Object.freeze([Object.freeze({ text: 'next-token' })]);
  const input = Object.freeze([Object.freeze({ content, nested: Object.freeze([['first-token']]) })]);
  expect(secrets.redactStoredEvents(input)).toBe(input);
  expect(secrets.redactDeep(input)[0]?.content).not.toBe(content);

  secrets.hideRotating('KEY', ['first-token']);
  const clean = secrets.redactStoredEvents(input);
  expect(clean).toEqual([{ content, nested: [['[redacted:KEY]']] }]);
  expect(clean[0]?.content).toBe(content);
  expect(input[0]?.nested).toEqual([['first-token']]);

  secrets.hideRotating('KEY', ['next-token']);
  expect(secrets.redactStoredEvents(input)).toEqual([{ content: [{ text: '[redacted:KEY]' }], nested: [['[redacted:KEY]']] }]);
  expect(clean[0]?.content[0]?.text).toBe('next-token');
});

it('keeps stored key order, last-write wins and special JSON properties when redacting', () => {
  const secrets = new Secrets({ KEY: 'secret-value' });
  const marker = '[redacted:KEY]';
  const input: Record<string, unknown>[] = [
    { 'secret-value': 'first', constructor: 'middle', [marker]: 'last' },
    { [marker]: 'first', ['__proto__']: { hasOwnProperty: 'secret-value' }, 'secret-value': 'last' },
  ];
  const clean = secrets.redactStoredEvents(input);
  expect(JSON.stringify(clean)).toBe(JSON.stringify(secrets.redactDeep(input)));
  expect(clean.map((item) => item[marker])).toEqual(['last', 'last']);
  expect(Object.getPrototypeOf(clean[1]!)).toBe(Object.prototype);
  expect(Object.hasOwn(clean[1]!, '__proto__')).toBe(true);
});

it('redacts each line of a secret that has several lines', ({ expect }) => {
  const secrets = new Secrets({ KEY: 'first-line-of-key\n  second-line-of-key\nend' });
  expect(secrets.redact('server says second-line-of-key')).toBe('server says [redacted:KEY]');
  expect(secrets.redact('the end')).toBe('the end');
});

it.each([0, 64])('preserves exact redaction with %i other secrets', (count) => {
  const literal = 'abcdéXY🦔';
  const values = Object.fromEntries(Array.from({ length: count }, (_, index) => [`S${index}`, `x${(index + 50).toString(36)}-fixture-secret/`]));
  const secrets = new Secrets({ KEY: literal, ...values });
  const encoded = Buffer.from(literal).toString('hex');
  const wrapped = encoded.replace(/.{4}(?=.)/g, '$&\\r\\n\n');
  const prefix = 'ordinary text before the value: ';
  expect(secrets.redactDeep({
    first: literal + prefix,
    last: prefix + literal,
    escaped: prefix + encodeURIComponent(literal),
    wrapped: prefix + wrapped,
    truncated: prefix + literal.slice(1),
  })).toEqual({
    first: '[redacted:KEY]' + prefix,
    last: prefix + '[redacted:KEY]',
    escaped: prefix + '[redacted:KEY]',
    wrapped: prefix + '[redacted:KEY]',
    truncated: prefix + literal.slice(1),
  });
});

const fixtureValues = (count: number) => Object.fromEntries(Array.from({ length: count }, (_, index) => [`S${index}`, `x${(index + 50).toString(36)}-fixture-secret/`]));

// Each fixture value adds 6 clues. 0 other values keeps the secret under 18 clues, 3 and 38 are inside 18 to 256, and 43 is over 256.
describe.each([
  ['regular expression characters', 'tide.[]\\+$|^(?*){}'],
  ['characters outside the first 65536', '🦔🌞🦔🌞🦔🌞'],
  ['mixed scripts', 'café-海-🌞-end'],
  ['a backslash', 'x\\yzabcd1234'],
  ['a line break', 'abcd-1\nefgh-2'],
])('long text that holds a secret with %s', (_label, literal) => {
  const wrap = (text: string, at: number, join: string) => text.replace(new RegExp(`.{${at}}(?=.)`, 'gs'), `$&${join}`);
  const hex = Buffer.from(literal).toString('hex');
  const base64 = Buffer.from(literal).toString('base64').slice(0, Math.floor((Buffer.byteLength(literal) * 8) / 6));
  const cut = [literal, JSON.stringify(literal).slice(1, -1), encodeURIComponent(literal), hex, wrap(hex, 4, '\\r\\n\n')];
  const ways = [...cut, base64, wrap(base64, 6, '\r\n')];

  it.each([0, 3, 38, 43])('hides every form at every length and place with %i other secrets', (others) => {
    const secrets = new Secrets({ KEY: literal, ...fixtureValues(others) });
    for (const way of ways) {
      for (const length of [24, 200, 255, 256, 257, 258, 600, 5_000]) {
        const filler = 'a b\n'.repeat(Math.ceil(length / 4)).slice(0, Math.max(0, length - way.length));
        for (const at of [0, 1, 2, filler.length]) {
          expect(secrets.redact(filler.slice(0, at) + way + filler.slice(at))).toBe(`${filler.slice(0, at)}[redacted:KEY]${filler.slice(at)}`);
        }
      }
    }
  });

  it.each([0, 3, 38, 43])('leaves long text alone when only parts of the secret appear with %i other secrets', (others) => {
    const secrets = new Secrets({ KEY: literal, ...fixtureValues(others) });
    const filler = 'a b\n'.repeat(100);
    const parts = [...cut.flatMap((way) => [way.slice(1), way.slice(0, -1)]), ...ways.map((way) => `${way.slice(0, 5)}Q${way.slice(5)}`)];
    for (const part of parts) expect(secrets.redact(filler + part + filler)).toBe(filler + part + filler);
  });

  it.each([3, 38])('keeps hiding the secret as other secrets are added with %i other secrets', (others) => {
    const secrets = new Secrets({ KEY: literal, ...fixtureValues(others) });
    const long = `${'a b\n'.repeat(80)}${literal}${'a b\n'.repeat(80)}`;
    secrets.hide(fixtureValues(60));
    secrets.hideRotating('ROTATED', ['rotating-value-0123']);
    expect(secrets.redact(long)).toBe(`${'a b\n'.repeat(80)}[redacted:KEY]${'a b\n'.repeat(80)}`);
    expect(secrets.redact(`${'a b\n'.repeat(80)}rotating-value-0123${'a b\n'.repeat(80)}`)).toBe(`${'a b\n'.repeat(80)}[redacted:ROTATED]${'a b\n'.repeat(80)}`);
  });

  it.each([3, 38])('stops a streamed secret at the right place with %i other secrets', (others) => {
    const secrets = new Secrets({ KEY: literal, ...fixtureValues(others) });
    const filler = 'a b\n'.repeat(80);
    const { clean, unfinished } = secrets.redactCut(`${filler}${literal}${filler}${literal.slice(0, 5)}`);
    expect(clean).toBe(`${filler}[redacted:KEY]${filler}`);
    expect(secrets.redact(unfinished + literal.slice(5))).toBe('[redacted:KEY]');
  });
});

it('hides a value that is added after a long text was already hidden', ({ expect }) => {
  const filler = 'a b\n'.repeat(100);
  const secrets = new Secrets({ KEY: 'first-line-of-key', ...fixtureValues(2) });
  const later = 'added-after-start-0123';
  expect(secrets.redact(filler + later)).toBe(filler + later);
  secrets.hide({ LATER: later });
  expect(secrets.redact(filler + later)).toBe(`${filler}[redacted:LATER]`);
  secrets.hideAll([['MORE', 'hidden-by-hide-all-0123']]);
  expect(secrets.redact(`hidden-by-hide-all-0123${filler}`)).toBe(`[redacted:MORE]${filler}`);
});

it.each([
  [11, undefined],
  [16, 'fixture-only-value'],
  [17, 'look-only-value'],
] as const)('redacts the daemon token and provider key with %i clues', (_count, extra) => {
  const token = '0123bcdef4567890'.repeat(4);
  const key = 'sk-ant-fixture-only-0123456789abcdef'.repeat(2);
  const extras = extra ? { EXTRA: extra } : {};
  const secrets = new Secrets({ ANTHROPIC_API_KEY: key, ...extras }, { DAEMON_TOKEN: token });
  const wrapped = Buffer.from(key).toString('hex').replace(/.{11}(?=.)/g, '$&\r\n');

  expect(secrets.redact(`${key} 🦔 ${token}\n${wrapped}`))
    .toBe('[redacted:ANTHROPIC_API_KEY] 🦔 [redacted:DAEMON_TOKEN]\n[redacted:ANTHROPIC_API_KEY]');
  if (extra) expect(secrets.redact(`additional fixture value: ${extra}`)).toBe('additional fixture value: [redacted:EXTRA]');
});

it.each([
  [17, 'GOCSPX-fixture-only-0123456789'],
  [18, 'GOCSPX-äfixture-only-0123456789'],
] as const)('redacts a packaged desktop client with %i clues', (_count, client) => {
  const token = '0123bcdef4567890'.repeat(4);
  const key = 'sk-ant-fixture-only-0123456789abcdef'.repeat(2);
  const secrets = new Secrets({ ANTHROPIC_API_KEY: key }, { DAEMON_TOKEN: token, GOOGLE_OAUTH_CLIENT_SECRET: client });
  const wrapped = Buffer.from(client).toString('hex').replace(/.{11}(?=.)/g, '$&\r\n');
  const redacted = '[redacted:GOOGLE_OAUTH_CLIENT_SECRET]';

  expect(secrets.redactDeep({
    raw: `${client} 🦔 ${token} ${key}`,
    encoded: `client: ${encodeURIComponent(client)}`,
    wrapped: `client: ${wrapped}`,
    partial: `client: ${client.slice(1)}`,
  })).toEqual({
    raw: `${redacted} 🦔 [redacted:DAEMON_TOKEN] [redacted:ANTHROPIC_API_KEY]`,
    encoded: `client: ${redacted}`,
    wrapped: `client: ${redacted}`,
    partial: `client: ${client.slice(1)}`,
  });
});

it('redacts every one of many secrets, including one that contains another', ({ expect }) => {
  const values = Object.fromEntries(Array.from({ length: 40 }, (_, index) => [`S${index}`, `value-${index}-${'abcdefgh'.repeat(1 + (index % 5))}`]));
  const secrets = new Secrets({ INNER: 'inner-secret', OUTER: 'prefix inner-secret suffix', ...values });
  expect(secrets.redact('prefix inner-secret suffix, inner-secret')).toBe('[redacted:OUTER], [redacted:INNER]');
  for (const [name, value] of Object.entries(values)) {
    for (const form of forms(value)) expect(secrets.redact(form)).toMatch(new RegExp(`^\\[redacted:${name}\\].?$`));
  }
});

it('leaves no part of secrets that overlap each other or themselves', ({ expect }) => {
  const secrets = new Secrets({ LEFT: 'left-shared-key', RIGHT: 'shared-key-right', TWICE: 'abcabcabc' });
  expect(secrets.redact('(left-shared-key-right)')).toBe('([redacted:LEFT])');
  expect(secrets.redact('(abcabcabcabcabc)')).toBe('([redacted:TWICE])');
  const { clean, unfinished } = secrets.redactCut('(left-shared-key');
  expect(clean).toBe('(');
  expect(secrets.redact(`${unfinished}-right)`)).toBe('[redacted:LEFT])');
});

it.each([
  [16, 'café🦔Mfixture'],
  [17, '🦔-fMxture-tail'],
  [18, 'Mafé🦔-fixture'],
] as const)('preserves streamed redaction with %i clues', (_count, extra) => {
  const left = 'café🦔-fixture';
  const secrets = new Secrets({ LEFT: left, RIGHT: '🦔-fixture-tail', EXTRA: extra });
  const wrapped = Buffer.from(left).toString('hex').replace(/.{6}(?=.)/g, '$&\\r\\n\t');
  const prefix = 'ordinary text 🦔 before the fixture '.repeat(3);

  for (const value of ['café🦔-fixture-tail', wrapped]) {
    const text = prefix + value + '!';
    for (let offset = 0; offset <= value.length; offset++) {
      const end = prefix.length + offset;
      const { clean, unfinished } = secrets.redactCut(text.slice(0, end));
      expect(clean + secrets.redact(unfinished + text.slice(end))).toBe(`${prefix}[redacted:LEFT]!`);
    }
  }
});

it('redacts a secret of thousands of characters in every form, also over lines', ({ expect }) => {
  const long = Array.from({ length: 999 }, (_, index) => `${String(index).padStart(5, '0')}/"+`).join('');
  const secrets = new Secrets({ LONG: long });
  const escaped = JSON.stringify(long).slice(1, -1);
  for (const form of [long, escaped, encodeURIComponent(long), Buffer.from(long).toString('hex'), Buffer.from(long).toString('base64')]) expect(secrets.redact(`start ${form} end`)).toMatch(/^start \[redacted:LONG\] end$/);
  const lines = Buffer.from(long).toString('base64').replace(/.{76}/g, '$&\n');
  expect(secrets.redact(lines)).toMatch(/^\[redacted:LONG\]$/);
  expect(secrets.redact(long.slice(0, 200))).toBe(long.slice(0, 200));
});

it('redacts long text quickly when the text and the secret repeat themselves', ({ expect }) => {
  const secret = `${'a'.repeat(7_999)}b`;
  const secrets = new Secrets({ LONG: secret });
  const text = 'a'.repeat(500_000);
  const started = Date.now();
  expect(secrets.redact(`${text}b`)).toBe(`${'a'.repeat(492_001)}[redacted:LONG]`);
  expect(secrets.redactCut(`${text}c`)).toEqual({ clean: `${text}c`, unfinished: '' });
  expect(Date.now() - started).toBeLessThan(5_000);
});

it('keeps hiding a replaced key while the tokens of a connector change many times', ({ expect }) => {
  const secrets = new Secrets({});
  secrets.hide({ API_KEY: 'first-api-key' });
  secrets.hide({ API_KEY: 'second-api-key' });
  for (let turn = 0; turn < 50; turn++) secrets.hideRotating('connector notes', [`notes-token-${turn}`]);
  expect(secrets.redact('first-api-key second-api-key notes-token-48. notes-token-49.')).toBe('[redacted:API_KEY] [redacted:API_KEY] [redacted:connector notes]. [redacted:connector notes].');
});

it('hides a replaced token for as long as a call that used it can run', ({ expect }) => {
  vi.useFakeTimers();
  onTestFinished(() => void vi.useRealTimers());
  const secrets = new Secrets({});
  const rotate = (turn: number) => secrets.hideRotating('connector notes', [`notes-token-${turn}`]);
  rotate(0);
  vi.advanceTimersByTime(3_600_000);
  for (let turn = 1; turn <= 50; turn++) rotate(turn);
  vi.advanceTimersByTime(60_000);
  rotate(51);
  expect(secrets.redact('notes-token-0.')).toBe('[redacted:connector notes].');
  vi.advanceTimersByTime(3_600_000);
  rotate(52);
  expect(secrets.redact('notes-token-0. notes-token-51.')).toBe('notes-token-0. [redacted:connector notes].');
});

it('refuses secrets that are too short to redact safely', ({ expect }) => {
  expect(() => new Secrets({ PIN: '1234' })).toThrow('shorter than 8');
});
