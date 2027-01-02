import { describe, it, vi } from 'vitest';
import { listAnthropicModels } from '../src/anthropic.js';
import type { ModelList } from '../src/api-models.js';
import type { ApiClient } from '../src/client.js';
import { HOSTED, HOSTED_KINDS } from '../src/hosted-providers.js';
import type { SessionView } from '../src/engine.js';
import { makeHome, Session, spawnDaemon } from './helpers.js';
import { delta, failing, sse, startServer, type Responder } from './model-server.js';
import { installStubs } from './stubs.js';

const KEY = 'dummy-list-key-0123456789';
const NO_KEYS = {
  ...Object.fromEntries(['ANTHROPIC_API_KEY', 'ANTHROPIC_AUTH_TOKEN', 'ANTHROPIC_CUSTOM_HEADERS', 'OPENAI_API_KEY', 'XAI_API_KEY', 'OPENROUTER_API_KEY', 'GEMINI_API_KEY'].map((name) => [name, ''])),
  ANTHROPIC_CONFIG_DIR: '/nonexistent',
};
const ALL = ['low', 'medium', 'high', 'extra_high', 'max'];
const plain = (id: string, name = id) => ({ id, name, efforts: [], defaultEffort: null });
const supported = { supported: true };

const LISTS = [
  {
    kind: 'anthropic',
    secrets: { ANTHROPIC_API_KEY: KEY },
    reply: {
      data: [
        { type: 'model', id: 'claude-opus-5-6', display_name: 'Claude Opus 5.6', created_at: '2026-01-01T00:00:00Z', capabilities: { effort: { supported: true, low: supported, medium: supported, high: supported, xhigh: supported, max: supported } } },
        { type: 'model', id: 'claude-haiku-4-5', display_name: 'Claude Haiku 4.5', created_at: '2025-10-01T00:00:00Z', capabilities: null },
      ],
      has_more: false,
      first_id: 'claude-opus-5-6',
      last_id: 'claude-haiku-4-5',
    },
    asked: '/v1/models',
    models: [{ ...plain('claude-opus-5-6', 'Claude Opus 5.6'), efforts: ALL }, plain('claude-haiku-4-5', 'Claude Haiku 4.5')],
  },
  {
    kind: 'openai',
    secrets: { OPENAI_API_KEY: KEY },
    reply: { data: [{ id: 'gpt-5.5' }, { id: 'gpt-old', shutdown_date: '2024-01-04' }, { id: 'gpt-leaving', shutdown_date: '2999-01-01' }] },
    asked: '/v1/models',
    models: [plain('gpt-5.5'), plain('gpt-leaving')],
  },
  {
    kind: 'xai',
    secrets: { XAI_API_KEY: KEY },
    reply: {
      models: [
        { id: 'grok-4.7', output_modalities: ['text'], capabilities: { reasoning_effort: ['low', 'high'], default_reasoning_effort: 'high' } },
        { id: 'grok-image', output_modalities: ['image'] },
      ],
    },
    asked: '/v1/language-models',
    models: [{ id: 'grok-4.7', name: 'grok-4.7', efforts: ['low', 'high'], defaultEffort: 'high' }],
  },
  {
    kind: 'openrouter',
    secrets: { OPENROUTER_API_KEY: KEY },
    reply: {
      data: [
        { id: 'z-ai/glm-5', name: 'Z.ai: GLM 5', pricing: { prompt: '0.000001', completion: '0.0000045' }, architecture: { output_modalities: ['text'] }, reasoning: { supported_efforts: null, default_effort: 'medium' } },
        { id: 'black-forest/flux', name: 'Flux', architecture: { output_modalities: ['image'] } },
        { id: 'qwen/qwen3:free', name: 'Qwen3 (free)', architecture: { output_modalities: ['text'] } },
      ],
    },
    asked: '/v1/models/user',
    models: [{ id: 'z-ai/glm-5', name: 'Z.ai: GLM 5', rates: { input: 1, output: 4.5 }, efforts: ALL, defaultEffort: 'medium' }, plain('qwen/qwen3:free', 'Qwen3 (free)')],
  },
  {
    kind: 'together',
    secrets: { TOGETHER_API_KEY: KEY },
    reply: [{ id: 'moonshotai/Kimi-K2', type: 'chat' }, { id: 'black-forest/flux', type: 'image' }],
    asked: '/v1/models',
    models: [plain('moonshotai/Kimi-K2')],
  },
  {
    kind: 'perplexity',
    secrets: { PERPLEXITY_API_KEY: KEY },
    reply: { data: [{ id: 'sonar-pro' }] },
    asked: '/v1/models',
    models: [plain('sonar-pro')],
  },
  {
    kind: 'ollama',
    secrets: {},
    reply: { models: [{ name: 'qwen2.5:0.5b', capabilities: ['completion', 'tools'] }, { name: 'nomic-embed-text:latest', capabilities: ['embedding'] }, { name: 'llama3.2:latest' }] },
    asked: '/api/tags',
    models: [plain('qwen2.5:0.5b'), plain('llama3.2:latest')],
  },
  { kind: 'openai-compatible', secrets: {}, reply: { data: [{ id: 'local-model' }, { id: '--not-a-model-name' }] }, asked: '/v1/models', models: [plain('local-model')] },
  {
    kind: 'gemini',
    secrets: { GEMINI_API_KEY: KEY },
    reply: {
      models: [
        { name: 'models/gemini-3-flash', displayName: 'Gemini 3 Flash', supportedGenerationMethods: ['generateContent', 'countTokens'] },
        { name: 'models/gemini-embedding-001', displayName: 'Gemini Embedding', supportedGenerationMethods: ['embedContent'] },
      ],
    },
    asked: '/v1/models?pageSize=1000',
    models: [plain('gemini-3-flash', 'Gemini 3 Flash')],
  },
];

async function start(providers: Record<string, unknown>[], secrets: Record<string, string> = {}) {
  const home = makeHome({ providers }, secrets);
  return spawnDaemon(home, { env: { ...NO_KEYS, PATH: installStubs(home).path } });
}

async function modelsOf(api: ApiClient, kind: string): Promise<ModelList | undefined> {
  const { api: views } = await api.call<{ api: (ModelList & { provider: string })[] }>('GET', '/v1/providers');
  const view = views.find(({ provider }) => provider === kind);
  return view && { models: view.models, modelsProblem: view.modelsProblem };
}

describe.concurrent('the model lists of the API providers', () => {
  it.for(LISTS)('lists the models of $kind that can chat, with the efforts that it names', async ({ kind, secrets, reply, asked, models }, { expect }) => {
    const server = await startServer();
    server.served.models = failing(200, reply);
    const { api } = await start([{ kind, baseURL: kind === 'anthropic' ? server.url.replace('/v1', '') : server.url }], secrets);
    expect(await modelsOf(api, kind)).toEqual({ models, modelsProblem: null });
    expect(server.lists.map(({ url }) => url.replace(/\?limit=\d+$/, ''))).toEqual([asked]);
    expect(server.lists[0]?.url).not.toContain(KEY);
  });

  it.for([401, 403])('refuses a wrong key of a service whose list needs none, with status %i', async (status, { expect }) => {
    const server = await startServer(failing(status, { error: { message: 'no' } }));
    server.served.models = failing(200, { data: [{ id: 'open-model' }] });
    const { api } = await start([{ kind: 'huggingface', baseURL: server.url }]);
    await api.call('POST', '/v1/providers/huggingface/accounts', { action: 'add', value: KEY });
    expect(await modelsOf(api, 'huggingface')).toEqual({ models: [], modelsProblem: expect.stringContaining('rejected the API key') });
  });

  it('keeps a key when the service only misses the model of the check', async ({ expect }) => {
    const server = await startServer(failing(404, { error: { message: 'no such model' } }));
    server.served.models = failing(200, { data: [{ id: 'open-model' }] });
    const { api } = await start([{ kind: 'huggingface', baseURL: server.url }]);
    await api.call('POST', '/v1/providers/huggingface/accounts', { action: 'add', value: KEY });
    expect(await modelsOf(api, 'huggingface')).toEqual({ models: [plain('open-model')], modelsProblem: null });
  });

  it('runs a chat on every hosted provider with its own key', { timeout: 60_000 }, async ({ expect }) => {
    const server = await startServer(sse(delta({ content: 'hello' }, 'stop')));
    server.served.models = failing(200, { data: [{ id: 'some-model' }] });
    const keyOf = (kind: string) => `dummy-key-of-${kind}`;
    const { api } = await start(HOSTED_KINDS.map((kind) => ({ kind, baseURL: server.url })));
    for (const kind of HOSTED_KINDS) {
      await api.call('POST', `/v1/providers/${kind}/accounts`, { action: 'add', value: keyOf(kind) });
      const session = new Session(api, (await api.call<SessionView>('POST', '/v1/sessions', { selection: { provider: kind, model: 'some-model' } })).id);
      expect((await session.send('hello')).lastTurn, kind).toMatchObject({ status: 'completed' });
      const { headers, body } = server.received.at(-1)!;
      expect(headers.authorization).toBe(`Bearer ${keyOf(kind)}`);
      expect('stream_options' in body, kind).toBe(!('hasNoStreamOptions' in HOSTED[kind]));
    }
  });

  it('reads every page of a list', async ({ expect }) => {
    const server = await startServer();
    const page = (name: string, more = {}) => failing(200, { models: [{ name: `models/${name}`, supportedGenerationMethods: ['generateContent'] }], ...more });
    const pages: Responder[] = [page('first', { nextPageToken: 'two' }), page('second')];
    server.served.models = (response) => pages.shift()?.(response);
    const { api } = await start([{ kind: 'gemini', baseURL: server.url }], { GEMINI_API_KEY: KEY });
    expect((await modelsOf(api, 'gemini'))?.models.map(({ id }) => id)).toEqual(['first', 'second']);
    expect(server.lists.at(-1)?.url).toBe('/v1/models?pageSize=1000&pageToken=two');
  });

  it('reports a list that cannot be read, without the key and without losing the other lists', async ({ expect }) => {
    const [broken, malformed, slow, working] = await Promise.all([startServer(), startServer(), startServer(), startServer()]);
    broken.served.models = failing(403, { error: { message: `This key cannot list models: ${KEY}` } });
    malformed.served.models = failing(200, '<html>');
    slow.served.models = () => {};
    working.served.models = failing(200, { data: [{ id: 'local-model' }] });
    const { api, log } = await start(
      [
        { kind: 'openai', baseURL: broken.url },
        { kind: 'xai', baseURL: malformed.url },
        { kind: 'ollama', baseURL: slow.url },
        { kind: 'openai-compatible', baseURL: working.url },
      ],
      { OPENAI_API_KEY: KEY, XAI_API_KEY: KEY },
    );
    const begin = Date.now();
    expect(await modelsOf(api, 'openai')).toEqual({ models: [], modelsProblem: expect.stringContaining('This key cannot list models: [redacted:OPENAI_API_KEY]') });
    expect(Date.now() - begin).toBeLessThan(15_000);
    expect(await modelsOf(api, 'xai')).toEqual({ models: [], modelsProblem: `${malformed.host} sent a malformed reply` });
    expect(await modelsOf(api, 'ollama')).toEqual({ models: [], modelsProblem: 'ollama did not answer in time' });
    expect(await modelsOf(api, 'openai-compatible')).toEqual({ models: [plain('local-model')], modelsProblem: null });
    expect(log.join('\n')).not.toContain(KEY);
  });

  it('waits for a hosted provider that takes longer than five seconds to list the models of a new account', async ({ expect }) => {
    const server = await startServer();
    server.served.models = (response) => void setTimeout(() => failing(200, { data: [{ id: 'qwen/qwen3:free', name: 'Qwen3 (free)', architecture: { output_modalities: ['text'] } }] })(response), 6_000);
    const { api } = await start([{ kind: 'openrouter', baseURL: server.url }]);
    await api.call('POST', '/v1/providers/openrouter/accounts', { action: 'add', label: 'main', value: KEY });
    expect(await modelsOf(api, 'openrouter')).toEqual({ models: [plain('qwen/qwen3:free', 'Qwen3 (free)')], modelsProblem: null });
  });

  it('asks once for many views, not at all without a key, and again after the key changes', async ({ expect }) => {
    const server = await startServer();
    server.served.models = failing(200, { data: [{ id: 'gpt-5.5' }] });
    const { api } = await start([{ kind: 'openai', baseURL: server.url }]);
    expect(await modelsOf(api, 'openai')).toEqual({ models: [], modelsProblem: null });
    expect(server.lists).toEqual([]);

    const save = (value: string) => api.call('PUT', '/v1/providers/openai/key', { value });
    expect(await save(KEY)).toMatchObject({ models: [plain('gpt-5.5')], modelsProblem: null });
    await Promise.all([modelsOf(api, 'openai'), modelsOf(api, 'openai')]);
    expect(server.lists.map(({ headers }) => headers.authorization)).toEqual([`Bearer ${KEY}`]);

    server.served.models = failing(200, { data: [{ id: 'gpt-of-another-account' }] });
    expect(await save('dummy-other-key-0123456789')).toMatchObject({ models: [plain('gpt-of-another-account')] });
    expect(server.lists).toHaveLength(2);
    expect(await api.call('DELETE', '/v1/providers/openai/key')).toMatchObject({ models: [], modelsProblem: null });
    expect(server.lists).toHaveLength(2);
  });

  it('runs a chat on a model from the list', async ({ expect }) => {
    const server = await startServer(sse(delta({ content: 'hello from the list' }, 'stop')));
    server.served.models = failing(200, { models: [{ name: 'qwen2.5:0.5b', capabilities: ['completion'] }] });
    const { api } = await start([{ kind: 'ollama', baseURL: server.url }]);
    const model = (await modelsOf(api, 'ollama'))?.models[0]?.id;
    const session = new Session(api, (await api.call<SessionView>('POST', '/v1/sessions', { selection: { provider: 'ollama', model } })).id);
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
    expect(await session.reply()).toBe('hello from the list');
    expect(server.received[0]?.body.model).toBe('qwen2.5:0.5b');
  });
});

it('keeps saved Anthropic accounts independent of primary credentials and header order', async ({ expect, onTestFinished }) => {
  const server = await startServer();
  onTestFinished(() => { vi.unstubAllEnvs(); });
  vi.stubEnv('ANTHROPIC_AUTH_TOKEN', KEY);
  const api = 'X-Api-Key: ' + KEY;
  const bearer = 'Authorization: Bearer ' + KEY;
  for (const headers of [[], [api], [bearer], [api, bearer], [bearer, api]]) {
    vi.stubEnv('ANTHROPIC_CUSTOM_HEADERS', headers.join('\n'));
    for (const value of ['saved-one-0123456789', 'saved-two-0123456789']) {
      await listAnthropicModels('http://' + server.host, { source: 'secrets.json', name: 'ANTHROPIC_API_KEY', value }, new AbortController().signal);
      const sent = server.lists.at(-1)!.headers;
      expect(sent.authorization).toBe('Bearer ' + value);
      expect(sent['x-api-key']).toBeUndefined();
    }
  }
});
