import { z } from 'zod';
import { listAnthropicModels } from './anthropic.js';
import type { FoundKey } from './api-keys.js';
import { errorMessage } from './logger.js';
import { getJson } from './provider.js';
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
const OpenRouterModels = z.object({
  data: z.array(
    z.object({
      id: z.string(),
      name: z.string(),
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
const OpenAiModels = z.object({ data: z.array(z.object({ id: z.string(), name: z.string().optional(), shutdown_date: z.string().nullish() })) });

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
    .map(({ id, name, reasoning }) => ({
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
async function listOpenAi({ url, ...source }: Source): Promise<ListedModel[]> {
  const { data } = await getJson({ ...source, url: `${url}/models`, authorize: bearer }, OpenAiModels);
  return data.filter(({ shutdown_date }) => !shutdown_date || !(Date.parse(shutdown_date) <= Date.now())).map(({ id, name }) => plain(id, name));
}

const LISTS = { ollama: listOllama, openrouter: listOpenRouter, gemini: listGemini, xai: listXai, openai: listOpenAi, 'openai-compatible': listOpenAi };

async function read(config: ApiProviderConfig, key: FoundKey | undefined): Promise<ModelList> {
  const signal = AbortSignal.timeout(config.kind === 'ollama' ? OLLAMA_TIMEOUT_MS : TIMEOUT_MS);
  try {
    const { kind, baseURL = '' } = config;
    const listed = await (kind === 'anthropic' ? listAnthropicModels(config.baseURL, key, signal) : LISTS[kind]({ url: baseURL, key, signal }));
    return { models: listed.filter(({ id }) => ModelName.safeParse(id).success), modelsProblem: null };
  } catch (error) {
    const problem = signal.aborted ? `${config.kind} did not answer in time` : errorMessage(error);
    return { models: [], modelsProblem: key ? problem.replaceAll(key.value, `[redacted:${key.name}]`) : problem };
  }
}

/** Settings asks again each second while a sign-in waits, so an answer is kept for a short time. */
export class ApiModels {
  readonly #kept = new Map<string, { until: number; list: Promise<ModelList> }>();

  list(config: ApiProviderConfig, key: FoundKey | undefined): Promise<ModelList> {
    const known = this.#kept.get(config.kind);
    if (known && Date.now() < known.until) return known.list;
    const list = read(config, key);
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
