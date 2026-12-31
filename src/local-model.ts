import { z } from 'zod';
import type { ApiKey } from './provider.js';
import { cutShort, estimateTokens, getJson, isToolUse, newCallId, objectInput, parseJson, postJson, RequestRejected, streamLines, type AssistantBlock, type Message, type ModelListener, type ModelReply, type ModelRequest, type Provider, type ToolSpec } from './provider.js';
import { errorMessage } from './logger.js';
import { ModelName } from './selection.js';
import { OfflineRouteRefused } from './voice/call-mode.js';
import { loopbackUrl } from './voice/local-api.js';

const MODEL_INFO_MS = 5_000;
const MAX_MODEL_INFO_BYTES = 1_000_000;
/** Ollama takes the memory for the whole context when it loads a model, so a call asks for the smallest that fits. */
const CONTEXT_SIZES = [16_384, 32_768, 65_536];
const ROOM_FOR_REPLY = 4_096;
/** A local model gets a summary of a chat that adds more than this to its instructions and tools. */
export const LOCAL_CHAT_TOKENS = 16_000;

const ModelInfo = z.object({
  capabilities: z.array(z.string()),
  remote_host: z.string().optional(),
  remote_model: z.string().optional(),
  model_info: z.record(z.string(), z.unknown()).default({}),
});
const Installed = z.object({ models: z.array(z.object({ name: z.string(), remote_host: z.string().optional(), capabilities: z.array(z.string()).optional() })) });
const Part = z.object({
  model: z.string().optional(),
  message: z.object({ content: z.string().default(''), tool_calls: z.array(z.object({ function: z.object({ name: z.string(), arguments: z.unknown() }) })).nullish() }).optional(),
  done: z.boolean().default(false),
  done_reason: z.string().optional(),
  prompt_eval_count: z.number().optional(),
  eval_count: z.number().optional(),
});

const bearer = (key: string) => ({ authorization: `Bearer ${key}` });
export const isCloudModel = (model: string) => /[:-]cloud(?=[:/]|$)/i.test(model.replace(/:local$/i, ''));

/** Whether a provider address is an Ollama on this computer. One at another address can cost money. */
export function isOnThisComputer(baseURL: string | undefined): boolean {
  try {
    return baseURL !== undefined && loopbackUrl(baseURL) !== null;
  } catch {
    return false;
  }
}

export type LocalServer = { baseURL: string; key: ApiKey | undefined };

/** The address of an Ollama on this computer. */
export function localOllama(baseURL: string): URL {
  const url = loopbackUrl(baseURL);
  if (url.pathname !== '/v1') throw new OfflineRouteRefused('Set the offline Ollama base URL to the server address ending in /v1.');
  return url;
}

/** Asks Ollama about a model, and refuses one that is not installed or that runs on another computer. */
export async function readLocalModel({ baseURL, key }: LocalServer, name: string, signal: AbortSignal): Promise<{ capabilities: string[]; contextLength: number }> {
  const deadline = AbortSignal.timeout(MODEL_INFO_MS);
  const { bytes } = await postJson({
    url: `${localOllama(baseURL).origin}/api/show`,
    body: { model: name },
    key,
    authorize: bearer,
    signal: AbortSignal.any([signal, deadline]),
    direct: true,
  }, MAX_MODEL_INFO_BYTES).catch((error: unknown) => {
    signal.throwIfAborted();
    if (error instanceof OfflineRouteRefused) throw error;
    const reason = deadline.aborted ? 'Ollama did not answer in time' : errorMessage(error);
    throw new Error(`Could not verify the local Ollama model. Start Ollama and check that the selected model is installed. ${reason}`);
  });
  const info = ModelInfo.safeParse(parseJson(bytes.toString('utf8'))).data;
  if (info?.remote_host || info?.remote_model) throw new OfflineRouteRefused('This Ollama model runs in the cloud. Choose an installed local chat model.');
  if (!info?.capabilities.includes('completion')) throw new OfflineRouteRefused('Ollama could not confirm that this is an installed chat model. Check the model and update Ollama.');
  const length = info.model_info[`${String(info.model_info['general.architecture'])}.context_length`];
  return { capabilities: info.capabilities, contextLength: typeof length === 'number' && length > 0 ? length : Infinity };
}

/** The installed models that can do the work of a Bot. */
export async function listLocalModels({ baseURL, key }: LocalServer): Promise<string[]> {
  const { models } = await getJson({ url: `${localOllama(baseURL).origin}/api/tags`, key, authorize: bearer, signal: AbortSignal.timeout(MODEL_INFO_MS), direct: true }, Installed);
  return models.filter(({ name, remote_host, capabilities }) => !remote_host && !isCloudModel(name) && ModelName.safeParse(name).success && (capabilities?.includes('tools') ?? true)).map(({ name }) => name);
}

function toWire({ role, content }: Message, canSee: boolean, names: Map<string, string>): object[] {
  const text = content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : []));
  if (role === 'assistant') {
    const calls = content.filter(isToolUse);
    for (const { id, name } of calls) names.set(id, name);
    if (!calls.length && !text.length) return [];
    return [{ role, content: text.join(''), ...(calls.length > 0 && { tool_calls: calls.map((call) => ({ function: { name: call.name, arguments: objectInput(call) } })) }) }];
  }
  const results = content.flatMap((block) => (block.type === 'tool_result' ? [{ role: 'tool', tool_name: names.get(block.tool_use_id) ?? '', content: block.is_error ? `Error: ${block.content}` : block.content }] : []));
  const images = content.flatMap((block) => (block.type === 'image' ? [block.data] : []));
  if (images.length && !canSee) text.push('There is an image here that you cannot see.');
  const said = text.length || images.length ? [{ role, content: text.join('\n\n'), ...(images.length > 0 && canSee && { images }) }] : [];
  return [...results, ...said];
}

const toolToWire = ({ name, description, inputSchema }: ToolSpec) => ({ type: 'function', function: { name, description, parameters: inputSchema } });

/**
 * Takes over from a hosted model. It uses the API of Ollama itself: over the OpenAI-compatible one, a prompt that is
 * larger than the context, 4,096 tokens on most computers, loses its first messages without an error.
 */
export class LocalModel implements Provider {
  /** Another size makes Ollama load the model again, so a model keeps the largest one that it needed. */
  static readonly #sizes = new Map<string, number>();
  readonly #server: LocalServer;
  readonly #model: string;
  readonly #effort: string | undefined;

  constructor(server: LocalServer, model: string, effort?: string) {
    this.#effort = effort;
    this.#server = server;
    this.#model = model.replace(/:local$/i, '');
  }

  async complete(request: ModelRequest, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply> {
    if (isCloudModel(this.#model)) throw new OfflineRouteRefused('This Ollama model runs in the cloud. Choose an installed local chat model.');
    const { capabilities, contextLength } = await readLocalModel(this.#server, this.#model, signal);
    const tools = request.allowTools ? request.tools.map(toolToWire) : [];
    if (tools.length > 0 && !capabilities.includes('tools')) throw new Error(`The local model ${this.#model} cannot use tools. Choose another one.`);
    const names = new Map<string, string>();
    const messages = [{ role: 'system', content: request.system }, ...request.messages.flatMap((message) => toWire(message, capabilities.includes('vision'), names))];
    const body = { model: `${this.#model}:local`, stream: true, truncate: false, shift: false, messages, ...(tools.length > 0 && { tools }), ...(this.#effort !== undefined && capabilities.includes('thinking') && { think: this.#effort }) };
    const known = `${this.#server.baseURL} ${this.#model}`;
    const needed = Math.max(estimateTokens(JSON.stringify([messages, tools])) + ROOM_FOR_REPLY, LocalModel.#sizes.get(known) ?? 0);
    const sizes = [...new Set(CONTEXT_SIZES.map((size) => Math.min(size, contextLength)))];
    const fitting = sizes.filter((size) => size >= needed);
    let refusal: unknown;
    for (const size of fitting.length ? fitting : sizes.slice(-1)) {
      LocalModel.#sizes.set(known, size);
      try {
        const reply = await this.#ask({ ...body, options: { num_ctx: size } }, signal, listener);
        // The reply has no limit of its own, so it was cut because the prompt left too little of the context.
        if (reply.stopReason === 'max_tokens' && reply.usage.contextTokens + ROOM_FOR_REPLY > size) throw new RequestRejected(`the prompt of ${reply.usage.contextTokens} tokens leaves no room for a reply in the ${size} tokens of ${this.#model}`);
        return reply;
      } catch (error) {
        // Ollama counts the real tokens and refuses before the model reads any of them.
        if (!(error instanceof RequestRejected)) throw error;
        refusal = error;
      }
    }
    throw refusal;
  }

  async #ask(body: object, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply> {
    const url = `${localOllama(this.#server.baseURL).origin}/api/chat`;
    const calls: AssistantBlock[] = [];
    let text = '';
    for await (const part of streamLines({ url, body, key: this.#server.key, authorize: bearer, signal, direct: true }, Part)) {
      if (part.message?.content) {
        text += part.message.content;
        listener?.onText?.(part.message.content);
      }
      for (const { function: { name, arguments: input } } of part.message?.tool_calls ?? []) calls.push({ type: 'tool_use', id: newCallId(), name, input });
      if (!part.done) continue;
      const ended = part.done_reason === 'length' ? 'max_tokens' : calls.length > 0 ? 'tool_use' : 'end_turn';
      const content: AssistantBlock[] = [...(text === '' ? [] : [{ type: 'text' as const, text }]), ...calls];
      return {
        content,
        stopReason: ended,
        stopDetail: part.done_reason ?? ended,
        usage: {
          contextTokens: part.prompt_eval_count ?? estimateTokens(JSON.stringify(body)),
          outputTokens: part.eval_count ?? estimateTokens(JSON.stringify(content)),
          ...((part.prompt_eval_count === undefined || part.eval_count === undefined) && { estimated: true as const }),
        },
        model: this.#model,
      };
    }
    throw cutShort(url);
  }
}
