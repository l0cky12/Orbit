import { request as httpRequest } from 'node:http';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import { AnthropicProvider } from '../src/anthropic.js';
import { FakeProvider } from '../src/fake.js';
import { GeminiProvider } from '../src/gemini.js';
import { OpenAICompatibleProvider } from '../src/openai-compat.js';
import { Annotation, LIMITS, readAnswer, type ScreenAnswer } from '../src/point-and-chat/annotations.js';
import { SCREEN_PROMPT } from '../src/point-and-chat/prompt.js';
import type { ModelRequest, Provider } from '../src/provider.js';
import { makeHome, startInProcess, until } from './helpers.js';
import { failing, startServer } from './model-server.js';

const PIXELS = Buffer.from('not really a screenshot').toString('base64');
const image = { mediaType: 'image/jpeg', data: PIXELS };
const mesh = (more: object) => ({ kind: 'model3d', x: 0, y: 0, title: 'A', parts: [{ kind: 'mesh', vertices: [[0, 0, 0], [1, 0, 0], [0, 1, 0]], ...more }] });
const points = (count: number) => Array.from({ length: count }, (_, index) => ({ x: index / count, y: 0 }));

describe('annotations', () => {
  it('accepts every example in the prompt', ({ expect }) => {
    const examples = SCREEN_PROMPT.split('\n').flatMap((line) => /^\{"kind":"(?!mesh).*\}(?= (?:where|for) )/.exec(line)?.[0] ?? []);
    const read = examples.map((example) => Annotation.parse(JSON.parse(example)).kind);
    expect(read).toEqual(['pointer', 'circle', 'box', 'arrow', 'freehand', 'card', 'model3d']);
  });

  it('fills in the defaults', ({ expect }) => {
    expect(Annotation.parse({ kind: 'pointer', x: 0, y: 1, label: ' Save ' })).toEqual({ kind: 'pointer', x: 0, y: 1, label: 'Save', color: 'accent' });
    expect(Annotation.parse({ kind: 'model3d', x: 0, y: 0, title: 'A', parts: [{ kind: 'box' }] })).toMatchObject({ parts: [{ kind: 'box', size: [1, 1, 1], position: [0, 0, 0], color: 'accent' }] });
    expect(Annotation.safeParse(mesh({ faces: [[0, 1, 2]] })).success).toBe(true);
  });

  it.for<[string, unknown]>([
    ['a point off the screen', { kind: 'pointer', x: 1.01, y: 0.5, label: 'a' }],
    ['pixels instead of fractions', { kind: 'pointer', x: 640, y: 480, label: 'a' }],
    ['a number in text', { kind: 'pointer', x: '0.5', y: 0.5, label: 'a' }],
    ['an unknown kind', { kind: 'script', x: 0.5, y: 0.5 }],
    ['an unknown field', { kind: 'pointer', x: 0.5, y: 0.5, label: 'a', onclick: 'alert(1)' }],
    ['a color that is not a token', { kind: 'pointer', x: 0.5, y: 0.5, label: 'a', color: 'url(https://example.com)' }],
    ['an empty label', { kind: 'pointer', x: 0.5, y: 0.5, label: ' ' }],
    ['a long label', { kind: 'pointer', x: 0.5, y: 0.5, label: 'a'.repeat(LIMITS.label + 1) }],
    ['a box that leaves the screen', { kind: 'box', x: 0.8, y: 0.1, width: 0.3, height: 0.1 }],
    ['an empty box', { kind: 'box', x: 0.8, y: 0.1, width: 0, height: 0.1 }],
    ['a sketch with one point', { kind: 'freehand', points: points(1) }],
    ['a sketch with too many points', { kind: 'freehand', points: points(LIMITS.points + 1) }],
    ['a mesh that joins a vertex it does not have', mesh({ faces: [[0, 1, 3]] })],
    ['a mesh without edges or faces', mesh({})],
    ['a model without parts', { kind: 'model3d', x: 0, y: 0, title: 'A', parts: [] }],
  ])('refuses %s', ([, candidate], { expect }) => {
    expect(Annotation.safeParse(candidate).success).toBe(false);
  });

  it('keeps the text and the good annotations, and counts the ones it dropped', ({ expect }) => {
    const good = { kind: 'pointer', x: 0.5, y: 0.5, label: 'Here' };
    const answer = readAnswer(JSON.stringify({ text: 'Click it.', annotations: [good, { ...good, x: 7 }, 'nonsense'] }));
    expect(answer).toEqual({ text: 'Click it.', annotations: [{ ...good, color: 'accent' }], dropped: 2 });
    const many = readAnswer(JSON.stringify({ text: 'Many.', annotations: Array.from({ length: LIMITS.annotations + 3 }, () => good) }));
    expect([many.annotations.length, many.dropped]).toEqual([LIMITS.annotations, 3]);
  });

  it('reads JSON in a code fence or between words, and plain text', ({ expect }) => {
    const plain = { text: 'Hi.', annotations: [], dropped: 0 };
    expect(readAnswer('```json\n{"text":"Hi."}\n```')).toEqual(plain);
    expect(readAnswer('Here you go: {"text":"Hi.","annotations":[]} Enjoy!')).toEqual(plain);
    expect(readAnswer(' Hi. ')).toEqual(plain);
    expect(readAnswer('a'.repeat(LIMITS.text + 5)).text).toHaveLength(LIMITS.text);
  });

  it('shows no broken JSON', ({ expect }) => {
    for (const reply of ['', '{"text":"cut o', '```json\n{"text":']) expect(() => readAnswer(reply)).toThrow('cannot read');
  });
});

describe.concurrent('asking about the screen', () => {
  const answer = JSON.stringify({ text: 'Click Save.', annotations: [{ kind: 'pointer', x: 0.25, y: 0.5, label: 'Save' }] });
  const filesOf = (folder: string) => readdirSync(folder, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), 'latin1'));

  it('shows the model the screen, and stores neither the screen nor the question', async ({ expect }) => {
    const home = makeHome();
    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    const reply = await api.call<ScreenAnswer>('POST', '/v1/point-and-chat', { question: answer, image });
    expect(reply).toEqual({ text: 'Click Save.', annotations: [{ kind: 'pointer', x: 0.25, y: 0.5, label: 'Save', color: 'accent' }], dropped: 0 });
    expect(provider.requests).toMatchObject([{ tools: [], allowTools: false, messages: [{ role: 'user', content: [{ type: 'image', ...image }, { type: 'text', text: answer }] }] }]);
    expect(await api.call('GET', '/v1/sessions')).toEqual({ sessions: [] });
    const stored = filesOf(home.path).join('\n');
    expect(stored).not.toContain(PIXELS);
    expect(stored).not.toContain('Click Save.');
  });

  it('takes a whole screenshot, and refuses anything else', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const post = (body: object) => api.call<ScreenAnswer>('POST', '/v1/point-and-chat', { question: 'What is this?', image, ...body });
    expect((await post({ image: { ...image, data: 'A'.repeat(4_000_000) } })).text).toBe('What is this?');
    await expect(post({ image: { ...image, data: 'A'.repeat(5_200_000) } })).rejects.toThrow('too large');
    await expect(post({ image: { ...image, data: 'not base64!' } })).rejects.toThrow('image.data');
    await expect(post({ image: { ...image, mediaType: 'image/svg+xml' } })).rejects.toThrow('image.mediaType');
    await expect(post({ question: ' ' })).rejects.toThrow('question');
    await expect(api.call('POST', '/v1/sessions', { title: 'A'.repeat(1_100_000) })).rejects.toThrow('too large');
  });

  it('says why the model gave no answer', async ({ expect }) => {
    const refuse: Provider = { complete: async () => ({ content: [], stopReason: 'refusal', stopDetail: '', usage: { contextTokens: 0, outputTokens: 0 }, model: 'x' }) };
    const { api } = await startInProcess(makeHome(), refuse);
    await expect(api.call('POST', '/v1/point-and-chat', { question: 'What is this?', image })).rejects.toThrow('declined to answer');
  });

  it('stops asking when the overlay is closed', async ({ expect }) => {
    const state = { asked: false, stopped: false };
    const waits: Provider = {
      complete: (_, signal) =>
        new Promise((_resolve, reject) => {
          state.asked = true;
          signal.addEventListener('abort', () => {
            state.stopped = true;
            reject(new Error('stopped'));
          });
        }),
    };
    const { daemon } = await startInProcess(makeHome(), waits);
    const sent = httpRequest(`${daemon.url}/v1/point-and-chat`, { method: 'POST', headers: { authorization: `Bearer ${daemon.token}` } });
    sent.on('error', () => {});
    sent.end(JSON.stringify({ question: 'What is this?', image }));
    await until('the question', () => state.asked);
    sent.destroy();
    await until('the model call to stop', () => state.stopped);
    expect(state).toEqual({ asked: true, stopped: true });
  });

  it('needs the token', async ({ expect }) => {
    const { daemon } = await startInProcess(makeHome());
    const response = await fetch(`${daemon.url}/v1/point-and-chat`, {
      method: 'POST',
      headers: { authorization: 'Bearer wrong' },
      body: JSON.stringify({ question: 'What?', image }),
    });
    expect({ status: response.status, body: await response.json() }).toEqual({ status: 401, body: { error: expect.stringContaining('Bearer token') } });
  });
});

describe('a screenshot on the wire', () => {
  const key = { name: 'TEST_API_KEY', value: 'dummy-provider-key-0123456789' };
  const asked: ModelRequest = { system: '', tools: [], allowTools: false, messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/jpeg', data: PIXELS }, { type: 'text', text: 'What is this?' }] }] };
  const providers: [string, (baseURL: string) => Provider, object][] = [
    [
      'Anthropic',
      (baseURL) => new AnthropicProvider({ model: 'test-model', effort: 'low', baseURL }),
      { messages: [{ role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/jpeg', data: PIXELS } }, { type: 'text', text: 'What is this?' }] }] },
    ],
    [
      'an OpenAI-compatible server',
      (baseURL) => new OpenAICompatibleProvider({ kind: 'openai', model: 'test-model', baseURL }, key),
      { messages: [{ role: 'system' }, { role: 'user', content: [{ type: 'image_url', image_url: { url: `data:image/jpeg;base64,${PIXELS}` } }, { type: 'text', text: 'What is this?' }] }] },
    ],
    [
      'Gemini',
      (baseURL) => new GeminiProvider({ model: 'test-model', baseURL }, key),
      { contents: [{ role: 'user', parts: [{ inlineData: { mimeType: 'image/jpeg', data: PIXELS } }, { text: 'What is this?' }] }] },
    ],
  ];

  it.for(providers)('reaches %s', async ([, create, body], { expect }) => {
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-stub');
    const server = await startServer(failing(400, {}));
    await expect(create(server.url).complete(asked, new AbortController().signal)).rejects.toThrow();
    expect(server.received[0]?.body).toMatchObject(body);
  });
});
