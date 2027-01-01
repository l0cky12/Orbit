import { z } from 'zod';
import { listAnthropicModels } from './anthropic.js';
import type { FoundKey } from './api-keys.js';
import { hostedOf } from './hosted-providers.js';
import { errorMessage } from './logger.js';
import { AccessRefused, getJson, postForStatus } from './provider.js';
import type { ApiProviderConfig } from './providers.js';
import { EFFORTS, ModelName, publicEffort, publicEfforts, type ListedModel } from './selection.js';

export type ModelList = { models: ListedModel[]; modelsProblem: string | null };
export const NOT_READ: ModelList = { models: [], modelsProblem: null };

/** OpenRouter does not cache the list of a key, so a good answer can take several seconds. */
const TIMEOUT_MS = 15_000;
const OLLAMA_TIMEOUT_MS = 5_000;
const KEEP_MS = 5 * 60_000;
const KEEP_PROBLEM_MS = 30_000;
const MAX_PAGES = 20;

const OllamaTags = z.object({ models: z.array(z.object({ name: z.string(), capabilities: z.array(z.string()).optional() })) });
const tokenRate = z.string().regex(/^\d+(?:\.\d+)?$/).transform((text) => Number(text) * 1_000_000).pipe(z.number());
const OpenRouterModels = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
      pricing: z.object({ prompt: tokenRate, completion: tokenRate }).optional().catch(undefined),
      architecture: z.object({ output_modalities: z.array(z.string()) }),
      reasoning: z.object({ supported_efforts: z.array(z.string()).nullish(), default_effort: z.string().nullish() }).nullish(),
    }),
  ),
});
const GeminiModels = z.object({
  models: z.array(z.object({ name: z.string(), displayName: z.string().optional(), supportedGenerationMethods: z.array(z.string()).default([]) })).default([]),
  nextPageToken: z.string().optional(),
});
const XaiModels = z.object({
  models: z.array(
    z.object({
      id: z.string(),
      output_modalities: z.array(z.string()).default(['text']),
      capabilities: z.object({ reasoning_effort: z.array(z.string()).nullish(), default_reasoning_effort: z.string().nullish() }).nullish(),
    }),
  ),
});
const OpenAiModel = z.object({
  id: z.string(),
  name: z.string().nullish(),
  shutdown_date: z.string().nullish(),
  /** Only some services say what a model is for. */
  type: z.string().nullish().catch(null),
  output_modalities: z.array(z.string()).nullish().catch(null),
});
/** Together AI leaves out the object around the list. */
const OpenAiModels = z.union([z.object({ data: z.array(OpenAiModel) }), z.array(OpenAiModel).transform((data) => ({ data }))]);
const CHAT_TYPES = ['chat', 'language', 'text', 'model', 'llm'];

type Source = { url: string; key: FoundKey | undefined; signal: AbortSignal };
const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
const plain = (id: string, name = id): ListedModel => ({ id, name, efforts: [], defaultEffort: null });

async function listOllama({ url, ...source }: Source): Promise<ListedModel[]> {
  const { models } = await getJson({ ...source, url: `${url.replace(/\/v1$/, '')}/api/tags`, authorize: bearer }, OllamaTags);
  return models.filter(({ capabilities }) => capabilities?.includes('completion') ?? true).map(({ name }) => plain(name));
}

async function listOpenRouter({ url, ...source }: Source): Promise<ListedModel[]> {
  const { data } = await getJson({ ...source, url: `${url}/models/user`, authorize: bearer }, OpenRouterModels);
  return data
    .filter(({ architecture }) => architecture.output_modalities.includes('text'))
    .map(({ id, name, reasoning, pricing }) => ({
      ...(pricing && { rates: { input: pricing.prompt, output: pricing.completion } }),
      id,
      name,
      efforts: reasoning?.supported_efforts === null ? [...EFFORTS] : publicEfforts(reasoning?.supported_efforts ?? []),
      defaultEffort: publicEffort(reasoning?.default_effort) ?? null,
    }));
}

async function listGemini({ url, ...source }: Source): Promise<ListedModel[]> {
  const found: ListedModel[] = [];
  let pageToken: string | undefined;
  for (let page = 0; page < MAX_PAGES; page++) {
    const query = new URLSearchParams({ pageSize: '1000', ...(pageToken && { pageToken }) });
    const reply = await getJson({ ...source, url: `${url}/models?${query}`, authorize: (key) => ({ 'x-goog-api-key': key }) }, GeminiModels);
    const chat = reply.models.filter(({ supportedGenerationMethods }) => supportedGenerationMethods.includes('generateContent'));
    found.push(...chat.map(({ name, displayName }) => plain(name.replace(/^models\//, ''), displayName)));
    pageToken = reply.nextPageToken;
    if (!pageToken) break;
  }
  return found;
}

async function listXai({ url, ...source }: Source): Promise<ListedModel[]> {
  const { models } = await getJson({ ...source, url: `${url}/language-models`, authorize: bearer }, XaiModels);
  return models
    .filter(({ output_modalities }) => output_modalities.includes('text'))
    .map(({ id, capabilities }) => ({ id, name: id, efforts: publicEfforts(capabilities?.reasoning_effort ?? []), defaultEffort: publicEffort(capabilities?.default_reasoning_effort) ?? null }));
}

/** This API does not say which models can chat, so models for speech or embeddings stay in the list. */
async function listOpenAi({ url, ...source }: Source, modelsURL?: string): Promise<ListedModel[]> {
  const { data } = await getJson({ ...source, url: modelsURL ?? `${url}/models`, authorize: bearer }, OpenAiModels);
  return data
    .filter(({ shutdown_date }) => !shutdown_date || !(Date.parse(shutdown_date) <= Date.now()))
    .filter(({ type, output_modalities }) => (!type || CHAT_TYPES.includes(type)) && (output_modalities?.includes('text') ?? true))
    .map(({ id, name }) => plain(id, name ?? id));
}

/** The model does not exist, so a service that accepts the key refuses the request before it costs anything. */
async function checkKey({ url, ...source }: Source): Promise<void> {
  const body = { model: 'skydocked-key-check', messages: [{ role: 'user', content: 'hi' }], max_tokens: 1 };
  const status = await postForStatus({ ...source, url: `${url}/chat/completions`, authorize: bearer, body });
  if (status === 401 || status === 403) throw new AccessRefused('api_key', `${new URL(url).host} rejected the API key`);
}

async function listHosted(kind: string, source: Source): Promise<ListedModel[]> {
  const hosted = hostedOf(kind);
  const isStandard = hosted?.baseURL === source.url;
  const list = listOpenAi(source, isStandard ? hosted.modelsURL : undefined);
  if (!hosted?.hasOpenModelList || !source.key) return list;
  const [models] = await Promise.all([list, checkKey(source)]);
  return models;
}

const LISTS: Partial<Record<string, (source: Source) => Promise<ListedModel[]>>> = { ollama: listOllama, openrouter: listOpenRouter, gemini: listGemini, xai: listXai };

export async function readModels(config: ApiProviderConfig, key: FoundKey | undefined): Promise<ModelList> {
  const signal = AbortSignal.timeout(config.kind === 'ollama' ? OLLAMA_TIMEOUT_MS : TIMEOUT_MS);
  try {
    const { kind, baseURL = '' } = config;
    const listed = await (kind === 'anthropic' ? listAnthropicModels(config.baseURL, key, signal) : (LISTS[kind] ?? ((source) => listHosted(kind, source)))({ url: baseURL, key, signal }));
    return { models: listed.filter(({ id }) => ModelName.safeParse(id).success), modelsProblem: null };
  } catch (error) {
    const problem = signal.aborted ? `${config.kind} did not answer in time` : errorMessage(error);
    return { models: [], modelsProblem: key ? problem.replaceAll(key.value, `[redacted:${key.name}]`) : problem };
  }
}

/** Settings asks again each second while a sign-in waits, so an answer is kept for a short time. */
export class ApiModels {
  readonly #kept = new Map<string, { until: number; list: Promise<ModelList> }>();

  list(config: ApiProviderConfig, key: FoundKey | undefined, { refresh = false } = {}): Promise<ModelList> {
    const known = this.#kept.get(config.kind);
    if (!refresh && known && Date.now() < known.until) return known.list;
    const list = readModels(config, key);
    const kept = { until: Number.POSITIVE_INFINITY, list };
    this.#kept.set(config.kind, kept);
    void list.then(({ modelsProblem }) => {
      kept.until = Date.now() + (modelsProblem === null ? KEEP_MS : KEEP_PROBLEM_MS);
    });
    return list;
  }

  forgetAll(): void {
    this.#kept.clear();
  }
}
