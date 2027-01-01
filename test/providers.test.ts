import { ordinary } from './review-fixture.js';
import { once } from 'node:events';
import { readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { loadConfig } from '../src/config.js';
import { GeminiProvider } from '../src/gemini.js';
import { OpenAICompatibleProvider } from '../src/openai-compat.js';
import { RequestRejected, type Message, type ModelRequest, type Provider, type UserBlock } from '../src/provider.js';
import { makeHome, Session, spawnDaemon, until } from './helpers.js';
import { callPart, candidate, delta, failing, sse, startServer, type Responder } from './model-server.js';

const KEY = { name: 'TEST_API_KEY', value: 'dummy-provider-key-0123456789' };
const TOOL = { name: 'read_file', description: 'Reads a file', inputSchema: { type: 'object', properties: { path: { type: 'string' } }, required: ['path'] } };
const never = new AbortController().signal;

const ask = (messages: Message[] = [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], more: Partial<ModelRequest> = {}): ModelRequest => ({
  system: 'be brief',
  tools: [TOOL],
  messages,
  allowTools: true,
  ...more,
});
const openai = (url: string, options: Partial<ConstructorParameters<typeof OpenAICompatibleProvider>[0]> = {}) =>
  new OpenAICompatibleProvider({ kind: 'openai', model: 'test-model', baseURL: url, ...options }, KEY);
const gemini = (url: string) => new GeminiProvider({ model: 'test-model', baseURL: url }, KEY);

const adapters: { name: string; create: (url: string) => Provider; done: unknown[]; malformed: unknown }[] = [
  { name: 'OpenAI-compatible', create: openai, done: [delta({ content: 'hi' }, 'stop'), '[DONE]'], malformed: { choices: 'none' } },
  { name: 'Gemini', create: gemini, done: [candidate([{ text: 'hi' }], 'STOP')], malformed: { candidates: 'none' } },
];

const failureOf = async (reply: Promise<unknown>): Promise<Error> => {
  const outcome = await reply.then(() => null, (error: unknown) => error);
  if (!(outcome instanceof Error)) throw new Error('the call was expected to fail with an Error');
  return outcome;
};

const IMAGE: UserBlock = { type: 'image', mediaType: 'image/png', data: 'aGk=' };
const IMAGE_PART = { type: 'image_url', image_url: { url: 'data:image/png;base64,aGk=' } };

const history: Message[] = [
  { role: 'user', content: [{ type: 'text', text: 'read both' }] },
  {
    role: 'assistant',
    content: [
      { type: 'thinking', thinking: 'from another provider', signature: 'other' },
      { type: 'text', text: 'reading' },
      { type: 'tool_use', id: 'call_a', name: 'read_file', input: { path: 'a' }, signature: 'signed-a' },
      { type: 'tool_use', id: 'call_b', name: 'read_file', input: '{"path":' },
    ],
  },
  {
    role: 'user',
    content: [
      { type: 'tool_result', tool_use_id: 'call_a', content: 'text of a', is_error: false },
      { type: 'tool_result', tool_use_id: 'call_b', content: 'bad input', is_error: true },
      { type: 'text', text: 'go on' },
    ],
  },
];

describe.concurrent('OpenAI-compatible adapter', () => {
  it('joins streamed text and reports usage', async ({ expect }) => {
    const usage = { model: 'served-model', choices: [], usage: { prompt_tokens: 12, completion_tokens: 3 } };
    const server = await startServer(sse(delta({ role: 'assistant', content: '' }), delta({ content: 'hel' }), delta({ content: 'lo' }), delta({}, 'stop'), usage, '[DONE]'));
    expect(await openai(server.url, { effort: 'none' }).complete(ask(), never)).toEqual({
      content: [{ type: 'text', text: 'hello' }],
      stopReason: 'end_turn',
      stopDetail: 'stop',
      usage: { contextTokens: 12, outputTokens: 3 },
      model: 'served-model',
    });
    expect(server.received).toMatchObject([
      {
        url: '/v1/chat/completions',
        headers: { authorization: `Bearer ${KEY.value}` },
        body: {
          model: 'test-model',
          stream: true,
          reasoning_effort: 'none',
          tools: [{ type: 'function', function: { name: 'read_file', description: 'Reads a file', parameters: TOOL.inputSchema } }],
          messages: [{ role: 'system', content: 'be brief' }, { role: 'user', content: 'hello' }],
        },
      },
    ]);
  });

  it('reads a stream split inside characters, with comments and CRLF line ends', async ({ expect }) => {
    const bytes = Buffer.from(`: OPENROUTER PROCESSING\r\n\r\ndata: ${JSON.stringify(delta({ content: 'naïve 🦊' }))}\r\n\r\ndata: ${JSON.stringify(delta({}, 'stop'))}`);
    const server = await startServer(async (response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      for (const byte of bytes) await new Promise((written) => response.write(Buffer.of(byte), written));
      response.end();
    });
    expect((await openai(server.url).complete(ask(), never)).content).toEqual([{ type: 'text', text: 'naïve 🦊' }]);
  });

  it('joins multiple data fields in a single SSE event before decoding JSON', async ({ expect }) => {
    const event = { ...delta({ content: 'hello' }), usage: { prompt_tokens: 12, completion_tokens: 3 } };
    const stop = delta({}, 'stop');
    const server = await startServer(sse(event, stop), async (response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      const split = JSON.stringify(event).replace(',"usage"', ',\r\n: keep-alive\r\ndata: "usage"');
      const bytes = Buffer.from(`data: ${split}\r\n\r\ndata: ${JSON.stringify(stop)}`);
      for (const byte of bytes) await new Promise((written) => response.write(Buffer.of(byte), written));
      response.end();
    });
    const provider = openai(server.url);
    const expected = await provider.complete(ask(), never);
    expect(await provider.complete(ask(), never)).toEqual(expected);
  });

  it('assembles parallel tool calls from interleaved fragments', async ({ expect }) => {
    const server = await startServer(
      sse(callPart(0, 'call_a', 'read_file', ''), callPart(1, 'call_b', 'read_file', '{"path"'), callPart(0, undefined, undefined, '{"path":"a"}'), callPart(1, undefined, undefined, ':"b"}'), delta({}, 'tool_calls')),
    );
    expect(await openai(server.url).complete(ask(), never)).toMatchObject({
      stopReason: 'tool_use',
      content: [
        { type: 'tool_use', id: 'call_a', name: 'read_file', input: { path: 'a' } },
        { type: 'tool_use', id: 'call_b', name: 'read_file', input: { path: 'b' } },
      ],
    });
  });

  it('accepts the looser tool calls that local servers send', async ({ expect }) => {
    const server = await startServer(sse(callPart(0, 'x', 'read_file', '{"path":"a"}'), callPart(0, 'y', 'list', ''), callPart(1, undefined, 'read_file', '{"path":'), delta({}, 'stop')));
    const reply = await openai(server.url).complete(ask(), never);
    expect(reply).toMatchObject({ stopReason: 'tool_use', content: [{ id: 'x', input: { path: 'a' } }, { id: 'y', name: 'list', input: {} }, { id: expect.stringMatching(/^call_\w+$/), input: '{"path":' }] });
    expect(reply.usage.contextTokens).toBeGreaterThan(0);
  });

  it('tolerates empty events, missing usage counts and a blank finish reason', async ({ expect }) => {
    const server = await startServer(sse('', delta({ content: 'hi' }, 'stop'), delta({}, ''), { choices: null }, { usage: { prompt_tokens: 12 } }, '[DONE]'));
    const reply = await openai(server.url).complete(ask(), never);
    expect(reply).toMatchObject({ content: [{ type: 'text', text: 'hi' }], stopReason: 'end_turn', usage: { contextTokens: 12 } });
    expect(reply.usage.outputTokens).toBeGreaterThan(0);
  });

  it('sends calls, results and errors back in the wire format', async ({ expect }) => {
    const server = await startServer(sse(delta({ content: 'ok' }, 'stop')));
    await openai(server.url).complete(ask(history), never);
    expect(server.received[0]?.body.messages).toEqual([
      { role: 'system', content: 'be brief' },
      { role: 'user', content: 'read both' },
      {
        role: 'assistant',
        content: 'reading',
        tool_calls: [
          { id: 'call_a', type: 'function', function: { name: 'read_file', arguments: '{"path":"a"}' } },
          { id: 'call_b', type: 'function', function: { name: 'read_file', arguments: '{}' } },
        ],
      },
      { role: 'tool', tool_call_id: 'call_a', content: 'text of a' },
      { role: 'tool', tool_call_id: 'call_b', content: 'Error: bad input' },
      { role: 'user', content: 'go on' },
    ]);
  });

  it.for<[string, UserBlock[], unknown[]]>([
    ['an image and a question', [IMAGE, { type: 'text', text: 'what is this?' }], [{ role: 'user', content: [IMAGE_PART, { type: 'text', text: 'what is this?' }] }]],
    ['two texts', [{ type: 'text', text: 'you were stopped' }, { type: 'text', text: 'go on' }], [{ role: 'user', content: 'you were stopped\n\ngo on' }]],
    [
      'tool results, an image and a text',
      [
        { type: 'tool_result', tool_use_id: 'call_a', content: 'text of a', is_error: false },
        { type: 'tool_result', tool_use_id: 'call_b', content: 'bad input', is_error: true },
        IMAGE,
        { type: 'text', text: 'go on' },
      ],
      [
        { role: 'tool', tool_call_id: 'call_a', content: 'text of a' },
        { role: 'tool', tool_call_id: 'call_b', content: 'Error: bad input' },
        { role: 'user', content: [IMAGE_PART, { type: 'text', text: 'go on' }] },
      ],
    ],
    ['only a tool result', [{ type: 'tool_result', tool_use_id: 'call_a', content: 'text of a', is_error: false }], [{ role: 'tool', tool_call_id: 'call_a', content: 'text of a' }]],
  ])('sends at most one user message for a turn with %s', async ([, content, wire], { expect }) => {
    const server = await startServer(sse(delta({ content: 'ok' }, 'stop')));
    await openai(server.url).complete(ask([{ role: 'user', content }]), never);
    expect(server.received[0]?.body.messages).toEqual([{ role: 'system', content: 'be brief' }, ...wire]);
  });

  it('forbids tool calls with tool_choice, or by leaving the tools out for Ollama', async ({ expect }) => {
    const server = await startServer(sse(delta({ content: 'ok' }, 'stop')));
    await openai(server.url).complete(ask(undefined, { allowTools: false }), never);
    await openai(server.url, { kind: 'ollama' }).complete(ask(undefined, { allowTools: false }), never);
    await openai(server.url).complete(ask(undefined, { tools: [] }), never);
    expect(server.received[0]?.body).toMatchObject({ tool_choice: 'none', tools: [{}] });
    for (const { body } of server.received.slice(1)) expect(Object.keys(body)).not.toEqual(expect.arrayContaining([expect.stringMatching(/^tool/)]));
  });

  it('keeps normal Qwen3 chat settings and never changes a different provider with the same model name', async ({ expect }) => {
    const server = await startServer(sse(delta({ content: 'ok' }, 'stop')));
    const model = 'qwen3:1.7b';
    await openai(server.url, { model, kind: 'ollama' }).complete(ask(), never);
    await openai(server.url, { model }).complete(ask(undefined, { dictation: 'built-in', allowTools: false }), never);
    for (const { body } of server.received) {
      expect(body).not.toHaveProperty('reasoning_effort');
      expect(body).not.toHaveProperty('temperature');
      expect(body.messages).toHaveLength(2);
    }
  });

  it('replays OpenRouter reasoning only to OpenRouter', async ({ expect }) => {
    const detail = (part: Record<string, unknown>) => delta({ reasoning_details: [part] });
    const encrypted = { type: 'reasoning.encrypted', data: 'opaque', id: 'call_a', index: 1 };
    const server = await startServer(
      sse(
        detail({ type: 'reasoning.text', text: 'let me ', signature: null, index: 0 }),
        detail({ type: 'reasoning.text', text: 'look', signature: null, index: 0 }),
        detail({ type: 'reasoning.text', signature: 'signed', index: 0 }),
        detail(encrypted),
        callPart(0, 'call_a', 'read_file', '{"path":"a"}'),
        delta({}, 'tool_calls'),
      ),
      sse(delta({ content: 'ok' }, 'stop')),
    );
    const { content } = await openai(server.url, { kind: 'openrouter' }).complete(ask(), never);
    await openai(server.url, { kind: 'openrouter' }).complete(ask([{ role: 'assistant', content }]), never);
    await openai(server.url).complete(ask([{ role: 'assistant', content }]), never);
    const [, replayed, plain] = server.received.map(({ body }) => (body.messages as Record<string, unknown>[])[1]);
    expect(replayed?.reasoning_details).toEqual([{ type: 'reasoning.text', text: 'let me look', signature: 'signed', index: 0 }, encrypted]);
    expect(plain).not.toHaveProperty('reasoning_details');
  });

  it.for([
    [delta({}, 'length'), 'max_tokens', 'length'],
    [delta({}, 'content_filter'), 'refusal', 'content_filter'],
    [delta({ refusal: 'I cannot help' }, 'stop'), 'refusal', 'I cannot help'],
    [delta({}, 'something_new'), 'unsupported', 'something_new'],
    [delta({}, 'tool_calls'), 'tool_use', 'tool_calls'],
  ] as const)('maps the end of a reply, case %#', async ([last, stopReason, stopDetail], { expect }) => {
    const server = await startServer(sse(last));
    expect(await openai(server.url).complete(ask(), never)).toMatchObject({ stopReason, stopDetail });
  });

  it('needs no key for a local server, and says what to set when the server wants one', async ({ expect }) => {
    const server = await startServer(sse(delta({ content: 'ok' }, 'stop')), failing(401, {}));
    const local = new OpenAICompatibleProvider({ kind: 'ollama', model: 'local', baseURL: server.url }, undefined);
    await local.complete(ask(), never);
    expect(server.received[0]?.headers).not.toHaveProperty('authorization');
    expect((await failureOf(local.complete(ask(), never))).message).toBe(`${server.host} needs an API key: set apiKeyName in the provider config`);
  });
});

describe.concurrent('Gemini adapter', () => {
  it('joins streamed text, leaves thoughts out and reports usage', async ({ expect }) => {
    const usageMetadata = { promptTokenCount: 12, candidatesTokenCount: 3, thoughtsTokenCount: 4 };
    const server = await startServer(
      sse(candidate([{ text: 'thinking', thought: true }, { text: 'hel' }]), candidate([{ text: 'lo' }]), { ...candidate([{ text: '', thoughtSignature: 'sig' }], 'STOP'), usageMetadata }),
    );
    expect(await gemini(server.url).complete(ask(), never)).toEqual({
      content: [{ type: 'text', text: 'hello' }],
      stopReason: 'end_turn',
      stopDetail: 'STOP',
      usage: { contextTokens: 12, outputTokens: 7 },
      model: 'served-model',
    });
    const [request] = server.received;
    expect(request?.url).toBe('/v1/models/test-model:streamGenerateContent?alt=sse');
    expect(request?.headers).toMatchObject({ 'x-goog-api-key': KEY.value });
    expect(request?.body).toEqual({
      systemInstruction: { parts: [{ text: 'be brief' }] },
      contents: [{ role: 'user', parts: [{ text: 'hello' }] }],
      tools: [{ functionDeclarations: [{ name: 'read_file', description: 'Reads a file', parametersJsonSchema: TOOL.inputSchema }] }],
      toolConfig: { functionCallingConfig: { mode: 'AUTO' } },
    });
  });

  it('reads tool calls and keeps their thought signatures', async ({ expect }) => {
    const server = await startServer(
      sse(candidate([{ functionCall: { id: 'g1', name: 'read_file', args: { path: 'a' } }, thoughtSignature: 'signed' }]), candidate([{ functionCall: { name: 'list', args: null } }], 'STOP')),
    );
    expect(await gemini(server.url).complete(ask(), never)).toMatchObject({
      stopReason: 'tool_use',
      content: [
        { type: 'tool_use', id: 'g1', name: 'read_file', input: { path: 'a' }, signature: 'signed' },
        { type: 'tool_use', id: expect.stringMatching(/^call_\w+$/), name: 'list', input: {} },
      ],
    });
  });

  it('sends calls, signatures, results and errors back in the wire format', async ({ expect }) => {
    const server = await startServer(sse(candidate([{ text: 'ok' }], 'STOP')));
    await gemini(server.url).complete(ask(history, { allowTools: false }), never);
    expect(server.received[0]?.body).toMatchObject({ toolConfig: { functionCallingConfig: { mode: 'NONE' } } });
    expect(server.received[0]?.body.contents).toEqual([
      { role: 'user', parts: [{ text: 'read both' }] },
      {
        role: 'model',
        parts: [
          { text: 'reading' },
          { functionCall: { id: 'call_a', name: 'read_file', args: { path: 'a' } }, thoughtSignature: 'signed-a' },
          { functionCall: { id: 'call_b', name: 'read_file', args: {} } },
        ],
      },
      {
        role: 'user',
        parts: [
          { functionResponse: { id: 'call_a', name: 'read_file', response: { output: 'text of a' } } },
          { functionResponse: { id: 'call_b', name: 'read_file', response: { error: 'bad input' } } },
          { text: 'go on' },
        ],
      },
    ]);
  });

  it.for([
    [candidate([], 'MAX_TOKENS'), 'max_tokens', 'MAX_TOKENS'],
    [candidate([], 'SAFETY'), 'refusal', 'SAFETY'],
    [{ promptFeedback: { blockReason: 'PROHIBITED_CONTENT' } }, 'refusal', 'the prompt was blocked: PROHIBITED_CONTENT'],
    [candidate([], 'MALFORMED_FUNCTION_CALL'), 'unsupported', 'MALFORMED_FUNCTION_CALL'],
  ] as const)('maps the end of a reply, case %#', async ([last, stopReason, stopDetail], { expect }) => {
    const server = await startServer(sse(last));
    expect(await gemini(server.url).complete(ask(), never)).toMatchObject({ stopReason, stopDetail });
  });
});

describe.concurrent.each(adapters)('$name failures', ({ create, done, malformed }) => {
  it.for([
    [401, { error: { message: 'Incorrect API key provided: dummy-pr***6789' } }],
    [400, { code: 'invalid argument', error: 'Incorrect API key provided: du***89.' }],
    [400, { error: { code: 400, message: 'API key not valid. Please pass a valid API key.' } }],
  ] as const)('names the variable of a bad key, case %#', async ([status, body], { expect }) => {
    const server = await startServer(failing(status, body));
    const error = await failureOf(create(server.url).complete(ask(), never));
    expect(error.message).toBe(`${server.host} rejected the API key in TEST_API_KEY`);
    expect(error).not.toBeInstanceOf(RequestRejected);
  });

  it('reports a rate limit and when to retry', async ({ expect }) => {
    const server = await startServer(failing(429, { error: { message: 'slow down' } }, { 'retry-after': '7' }));
    expect((await failureOf(create(server.url).complete(ask(), never))).message).toBe(`${server.host} is limiting requests, retry after 7: slow down`);
  });

  it('marks a request that the server refuses, so the engine can shorten it', async ({ expect }) => {
    const server = await startServer(failing(400, { error: { message: 'context too long' } }), failing(413, 'too big'));
    const provider = create(server.url);
    expect(await failureOf(provider.complete(ask(), never))).toMatchObject({ constructor: RequestRejected, message: `${server.host} failed with HTTP 400: context too long` });
    expect(await failureOf(provider.complete(ask(), never))).toMatchObject({ constructor: RequestRejected, message: `${server.host} failed with HTTP 413` });
  });

  it('reports server failures, also after the reply began', async ({ expect }) => {
    const server = await startServer(failing(502, '<html>bad gateway</html>'), sse({ error: { code: 429, message: 'busy' } }), sse(done[0], { error: { code: 'server_error', message: 'lost the model' } }));
    const provider = create(server.url);
    const messages = [];
    for (let index = 0; index < 3; index++) messages.push((await failureOf(provider.complete(ask(), never))).message);
    expect(messages).toEqual([`${server.host} failed with HTTP 502`, `${server.host} is limiting requests: busy`, `${server.host} failed during its reply: lost the model`]);
  });

  it.for<[string, Responder, string]>([
    ['cut inside an event', sse('{"cut":'), 'sent a malformed reply'],
    ['the wrong shape', sse(malformed), 'sent a malformed reply'],
    ['empty', sse(), 'ended its reply early'],
    ['a web page', (response) => void response.end('<html></html>'), 'ended its reply early'],
  ])('rejects a reply that is %s', async ([, responder, problem], { expect }) => {
    const server = await startServer(responder);
    expect((await failureOf(create(server.url).complete(ask(), never))).message).toBe(`${server.host} ${problem}`);
  });

  it('reports a connection that drops in the middle of a reply', async ({ expect }) => {
    const server = await startServer((response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' });
      response.write(': started\n\n', () => response.destroy());
    });
    expect((await failureOf(create(server.url).complete(ask(), never))).message).toMatch(new RegExp(`^lost the connection to ${server.host} \\(\\w+\\)$`));
  });

  it('reports a server that cannot be reached', async ({ expect }) => {
    const closed = createServer().listen(0, '127.0.0.1');
    await once(closed, 'listening');
    const host = `127.0.0.1:${(closed.address() as AddressInfo).port}`;
    closed.close();
    await once(closed, 'close');
    expect((await failureOf(create(`http://${host}/v1`).complete(ask(), never))).message).toBe(`cannot reach ${host} (ECONNREFUSED)`);
  });

  it('does not follow a redirect with the key', async ({ expect }) => {
    const target = await startServer(sse(...done));
    const server = await startServer((response) => void response.writeHead(307, { location: `${target.url}/elsewhere` }).end());
    expect((await failureOf(create(server.url).complete(ask(), never))).message).toBe(`${server.host} failed with HTTP 307`);
    expect(target.received).toEqual([]);
  });

  it.for([['before the request'], ['before the reply'], ['during the reply']])('stops %s when the signal aborts', async ([moment], { expect }) => {
    const stop = new AbortController();
    const reason = new Error('stopping');
    let closed: Promise<unknown> | undefined;
    const server = await startServer((response) => {
      closed = once(response, 'close');
      if (moment === 'during the reply') response.writeHead(200, { 'content-type': 'text/event-stream' }).write(': started\n\n');
      setTimeout(() => stop.abort(reason), 50);
    });
    if (moment === 'before the request') stop.abort(reason);
    expect(await failureOf(create(server.url).complete(ask(), stop.signal))).toBe(reason);
    if (moment === 'before the request') expect(server.received).toEqual([]);
    else await closed;
  });

  it('keeps the key out of every error', async ({ expect }) => {
    const echo = { error: { message: `you sent ${KEY.value}` } };
    const server = await startServer(failing(400, echo), failing(401, echo), failing(403, echo), failing(429, echo, { 'retry-after': KEY.value }), failing(500, echo), sse(echo), sse(KEY.value));
    const provider = create(server.url);
    const errors = [];
    for (let index = 0; index < 7; index++) errors.push(await failureOf(provider.complete(ask(), never)));
    expect(server.received).toHaveLength(7);
    for (const error of errors) expect(`${error.stack} ${JSON.stringify(error)} ${String(error.cause)}`).not.toContain(KEY.value);
    expect(errors[2]?.message).toBe(`${server.host} failed with HTTP 403: you sent [redacted:TEST_API_KEY]`);
  });
});

describe.concurrent('provider settings', () => {
  const load = (provider: Record<string, unknown>) => loadConfig(makeHome({ provider }).path).provider;

  it('fills in the address and key name of each hosted provider', ({ expect }) => {
    const filled = ['openai', 'xai', 'openrouter', 'gemini'].map((kind) => load({ kind, model: 'm' }));
    expect(filled).toEqual([
      { kind: 'openai', model: 'm', baseURL: 'https://api.openai.com/v1', apiKeyName: 'OPENAI_API_KEY' },
      { kind: 'xai', model: 'm', baseURL: 'https://api.x.ai/v1', apiKeyName: 'XAI_API_KEY' },
      { kind: 'openrouter', model: 'm', baseURL: 'https://openrouter.ai/api/v1', apiKeyName: 'OPENROUTER_API_KEY' },
      { kind: 'gemini', model: 'm', baseURL: 'https://generativelanguage.googleapis.com/v1beta', apiKeyName: 'GEMINI_API_KEY' },
    ]);
    expect(load({ kind: 'ollama', model: 'm' })).toEqual({ kind: 'ollama', model: 'm', baseURL: 'http://127.0.0.1:11434/v1' });
    expect(load({ kind: 'openai-compatible', model: 'm', baseURL: 'http://localhost:8080/v1/' })).toEqual({ kind: 'openai-compatible', model: 'm', baseURL: 'http://localhost:8080/v1' });
  });

  it.for([
    [{ kind: 'openai' }],
    [{ kind: 'ollama' }],
    [{ kind: 'openai-compatible', model: 'm' }],
    [{ kind: 'openai-compatible', baseURL: 'http://localhost:8080/v1' }],
    [{ kind: 'openai', model: 'm', apiKey: KEY.value }],
    [{ kind: 'openai', model: 'm', apiKeyName: KEY.value }],
    [{ kind: 'openai', model: 'm', baseURL: `https://user:${KEY.value}@example.test/v1` }],
    [{ kind: 'gemini', model: 'm', baseURL: `https://example.test/v1?key=${KEY.value}` }],
    [{ kind: 'gemini', model: 'm', baseURL: 'file:///etc/passwd' }],
    [{ kind: 'openai', model: 'm', baseURL: 'https://example.test/v1?' }],
    [{ kind: 'openai', model: 'm', apiKeyName: 'DAEMON_TOKEN' }],
  ])('refuses settings, case %#', async ([provider], { expect }) => {
    const refused = await failureOf((async () => load(provider ?? {}))());
    expect(String(refused)).not.toContain(KEY.value);
  });
});

describe.concurrent('daemon with a new provider', () => {
  const contents = (path: string) =>
    readdirSync(path)
      .filter((name) => name.startsWith('agentd.sqlite'))
      .map((name) => readFileSync(join(path, name), 'latin1'))
      .join('\n');

  const cases = [
    {
      kind: 'openai',
      call: sse(callPart(0, 'call_a', 'read_file', '{"path":"notes.txt"}'), delta({}, 'tool_calls')),
      text: sse(delta({ content: `your key is ${KEY.value}` }, 'stop')),
      stored: false,
    },
    {
      kind: 'gemini',
      call: sse(candidate([{ functionCall: { name: 'read_file', args: { path: 'notes.txt' } }, thoughtSignature: 'signed' }], 'STOP')),
      text: sse(candidate([{ text: `your key is ${KEY.value}` }], 'STOP')),
      stored: true,
    },
  ];

  it.for(cases)('runs a tool turn on $kind and keeps the key out of the database, API and logs', async ({ kind, call, text, stored }, { expect }) => {
    const facts = JSON.stringify(ordinary);
    const review = kind === 'openai' ? sse(delta({ content: facts }, 'stop')) : sse(candidate([{ text: facts }], 'STOP'));
    const server = await startServer(call, review, text, failing(500, { error: { message: `echo ${KEY.value}` } }));
    const home = makeHome({ provider: { kind, model: 'm', baseURL: server.url, apiKeyName: KEY.name } }, stored ? { [KEY.name]: KEY.value } : {});
    const daemon = await spawnDaemon(home, { env: { [KEY.name]: stored ? ' ' : KEY.value } });
    writeFileSync(home.file('notes.txt'), 'the notes');
    const session = await Session.create(daemon.api);
    expect((await session.send(`read notes.txt, my key is ${KEY.value}`)).lastTurn).toMatchObject({ status: 'completed' });
    expect(await session.reply()).toBe('your key is [redacted:TEST_API_KEY]');
    expect(JSON.stringify(server.received[2]?.body)).toContain('the notes');
    expect(JSON.stringify(server.received[0]?.body)).not.toMatch(/Available names: [^.]*TEST_API_KEY/);
    if (kind === 'gemini') expect(JSON.stringify(server.received[2]?.body)).toContain('"thoughtSignature":"signed"');
    expect((await session.send('again')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('failed with HTTP 500: echo [redacted:TEST_API_KEY]') });

    const seen = [contents(home.path), JSON.stringify([await session.view(), await session.events()]), JSON.stringify(server.received.map(({ body }) => body))];
    await daemon.kill('SIGTERM');
    for (const output of [...seen, contents(home.path), daemon.log.join('\n')]) expect(output).not.toContain(KEY.value);
  });

  it('prefers the key in the environment and still hides an older one in secrets.json', async ({ expect }) => {
    const stale = 'dummy-stale-key-9876543210';
    const server = await startServer(sse(delta({ content: `keys ${KEY.value} and ${stale}` }, 'stop')));
    const home = makeHome({ provider: { kind: 'openai-compatible', model: 'm', baseURL: server.url, apiKeyName: KEY.name } }, { [KEY.name]: stale, OTHER_SECRET: 'dummy-other-secret' });
    const daemon = await spawnDaemon(home, { env: { [KEY.name]: KEY.value } });
    const session = await Session.create(daemon.api);
    expect((await session.send(`my keys are ${KEY.value} and ${stale}`)).lastTurn).toMatchObject({ status: 'completed' });
    expect(server.received[0]?.headers.authorization).toBe(`Bearer ${KEY.value}`);
    expect(JSON.stringify(server.received[0]?.body)).toContain('Available names: OTHER_SECRET.');
    expect(await session.reply()).toMatch(/^keys \[redacted:TEST_API_KEY\] and \[redacted:TEST_API_KEY[^\]]*\]$/);

    const seen = [contents(home.path), JSON.stringify([await session.view(), await session.events()]), JSON.stringify(server.received.map(({ body }) => body))];
    await daemon.kill('SIGTERM');
    for (const output of [...seen, contents(home.path), daemon.log.join('\n')]) {
      expect(output).not.toContain(KEY.value);
      expect(output).not.toContain(stale);
    }
  });

  it('starts without a key and stops promptly in the middle of a reply', async ({ expect }) => {
    const server = await startServer((response) => {
      response.writeHead(200, { 'content-type': 'text/event-stream' }).write(': started\n\n');
    });
    const keyless = await spawnDaemon(makeHome({ provider: { kind: 'openai', model: 'm', baseURL: server.url, apiKeyName: 'UNSET_KEY' } }));
    expect((await (await Session.create(keyless.api)).send('hello')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('set UNSET_KEY') });

    const daemon = await spawnDaemon(makeHome({ provider: { kind: 'ollama', model: 'm', baseURL: server.url } }));
    await (await Session.create(daemon.api)).post('hello');
    await until('the request', () => server.received.length > 0);
    if (process.platform === 'win32') daemon.child.stdin?.end();
    else daemon.child.kill('SIGTERM');
    await until('the daemon to exit', () => daemon.child.exitCode !== null, 5_000);
    expect(daemon.child.exitCode).toBe(0);
  });
});

describe('text of a reply that is still written', () => {
  it.each([
    {
      name: 'OpenAI-compatible',
      create: openai,
      stream: [delta({ content: 'Yes, ' }), delta({ reasoning_details: [{ type: 'reasoning.text', text: 'internal' }] }), delta({ content: 'I can.' }), callPart(0, 'one', 'read_file', '{}'), delta({}, 'tool_calls'), '[DONE]'],
    },
    {
      name: 'Gemini',
      create: gemini,
      stream: [candidate([{ text: 'internal', thought: true }]), candidate([{ text: 'Yes, ' }]), candidate([{ text: 'I can.' }, { functionCall: { name: 'read_file', args: {} } }], 'STOP')],
    },
  ])('$name gives what the user may see, without reasoning or tool arguments', async ({ create, stream }) => {
    const server = await startServer(sse(...stream));
    const heard: string[] = [];
    const reply = await create(server.url).complete(ask(), never, { onText: (text) => heard.push(text) });
    expect(heard).toEqual(['Yes, ', 'I can.']);
    expect(reply.content.find((block) => block.type === 'text')).toEqual({ type: 'text', text: 'Yes, I can.' });
  });
});

it.each(['openai', 'xai', 'openrouter', 'ollama', 'openai-compatible'] as const)(
  '%s streams only visible text while assembling a tool call', async (kind) => {
    const server = await startServer(sse(delta({ content: 'Checking' }), callPart(0, 'read', 'read_file', '{"path":'), callPart(0, undefined, undefined, '"a"}'), delta({}, 'tool_calls')));
    const seen: string[] = [];
    const reply = await openai(server.url, { kind }).complete(ask(), never, { onText: text => seen.push(text) });
    expect(seen).toEqual(['Checking']);
    expect(reply.content).toEqual([{ type: 'text', text: 'Checking' }, { type: 'tool_use', id: 'read', name: 'read_file', input: { path: 'a' } }]);
  },
);
