import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { loadConfig, loadCredentials } from '@anthropic-ai/sdk/core/credentials';
import { ANTHROPIC_KEY_NAME, noKey, type FoundKey } from './api-keys.js';
import { AccessRefused, isToolUse, objectInput, RequestRejected, type AssistantBlock, type ImageBlock, type Message, type ModelReply, type ModelListener, type ModelRequest, type Provider, type StopReason, type UserBlock } from './provider.js';
import { publicEffort, type ListedModel } from './selection.js';

const MAX_OUTPUT_TOKENS = 64_000;
const REJECTED_STATUSES: unknown[] = [400, 413];

const STOP_REASONS: Record<Anthropic.StopReason, StopReason> = {
  tool_use: 'tool_use',
  end_turn: 'end_turn',
  stop_sequence: 'end_turn',
  max_tokens: 'max_tokens',
  refusal: 'refusal',
  pause_turn: 'unsupported',
  model_context_window_exceeded: 'unsupported',
  schema_enforcement_failed: 'unsupported',
};

function fromWire(content: Anthropic.ContentBlock[]): AssistantBlock[] {
  return content.flatMap((block): AssistantBlock[] => {
    if (block.type === 'text') return [{ type: 'text', text: block.text }];
    if (block.type === 'tool_use') return [{ type: 'tool_use', id: block.id, name: block.name, input: block.input }];
    if (block.type === 'thinking' || block.type === 'redacted_thinking') return [{ ...block, type: block.type }];
    return [];
  });
}

const wireId = (id: string) => (/^[\w-]+$/.test(id) ? id : createHash('sha256').update(id).digest('hex'));
const assistantBlock = (block: AssistantBlock) => (isToolUse(block) ? { type: block.type, id: wireId(block.id), name: block.name, input: objectInput(block) } : block);
export const imageToWire = ({ mediaType, data }: ImageBlock) => ({ type: 'image', source: { type: 'base64', media_type: mediaType, data } });
function userBlock(block: UserBlock) {
  if (block.type === 'image') return imageToWire(block);
  return block.type === 'tool_result' ? { ...block, tool_use_id: wireId(block.tool_use_id) } : block;
}
const toWire = (messages: Message[]) =>
  messages.map(({ role, content }) => ({ role, content: role === 'assistant' ? content.map(assistantBlock) : content.map(userBlock) })) as Anthropic.MessageParam[];

function failureFrom(error: unknown, keyName = ANTHROPIC_KEY_NAME): unknown {
  if (error instanceof Anthropic.APIError && REJECTED_STATUSES.includes(error.status)) return new RequestRejected(error.message);
  if (error instanceof Anthropic.AuthenticationError) return new AccessRefused('api_key', `anthropic rejected its API key: check ${keyName}`);
  if (error instanceof Anthropic.CredentialsError && error.cause === undefined) return noKey('anthropic', ANTHROPIC_KEY_NAME);
  return error;
}

const createClient = (baseURL: string | undefined, key: FoundKey | undefined) =>
  new Anthropic({
    logLevel: 'off',
    fetchOptions: { redirect: 'manual' },
    ...(baseURL !== undefined && { baseURL }),
    ...(key && key.source !== 'environment' && {
      apiKey: key.value,
      // The SDK applies ANTHROPIC_CUSTOM_HEADERS after authentication. Keep the primary account's credentials out of saved accounts.
      defaultHeaders: [['x-api-key', null], ['authorization', `Bearer ${key.value}`]],
    }),
  });

/** The SDK also takes the sign-in of `ant auth login`, a federated identity or an `Authorization` header, none of which is a named key. */
export async function hasAnthropicProfile(): Promise<boolean> {
  if (/^[ \t]*authorization[ \t]*:[ \t]*\S/im.test(process.env.ANTHROPIC_CUSTOM_HEADERS ?? '')) return true;
  try {
    const config = await loadConfig();
    return config !== null && (config.authentication.type !== 'user_oauth' || (await loadCredentials()) !== null);
  } catch {
    // There is a profile, and the turn can say what is wrong with it.
    return true;
  }
}

function effortsOf({ capabilities }: Anthropic.ModelInfo): ListedModel['efforts'] {
  const levels = capabilities?.effort.supported ? Object.entries(capabilities.effort) : [];
  return levels.flatMap(([level, support]) => (typeof support === 'object' && support?.supported ? (publicEffort(level) ?? []) : []));
}

export async function listAnthropicModels(baseURL: string | undefined, key: FoundKey | undefined, signal: AbortSignal): Promise<ListedModel[]> {
  try {
    const models: ListedModel[] = [];
    for await (const model of createClient(baseURL, key).models.list({ limit: 1_000 }, { signal, maxRetries: 0 })) {
      models.push({ id: model.id, name: model.display_name, efforts: effortsOf(model), defaultEffort: null });
    }
    return models;
  } catch (error) {
    throw error instanceof Anthropic.APIConnectionError ? new Error('cannot reach anthropic') : failureFrom(error, key?.name);
  }
}

export class AnthropicProvider implements Provider {
  readonly #client: Anthropic;
  readonly #keyName: string | undefined;
  readonly #model: string;
  readonly #effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';

  constructor(options: { model: string; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; baseURL?: string | undefined }, key?: FoundKey) {
    this.#client = createClient(options.baseURL, key);
    this.#keyName = key?.name;
    this.#model = options.model;
    this.#effort = options.effort;
  }

  async complete(request: ModelRequest, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply> {
    const stream = this.#client.messages.stream(
      {
        model: this.#model,
        max_tokens: MAX_OUTPUT_TOKENS,
        output_config: { effort: this.#effort },
        cache_control: { type: 'ephemeral' },
        system: request.system,
        ...(request.tools.length > 0 && {
          tools: request.tools.map((tool) => ({
            name: tool.name,
            description: tool.description,
            input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
          })),
          tool_choice: { type: request.allowTools ? 'auto' : 'none' },
        }),
        messages: toWire(request.messages),
      },
      { signal, ...(request.dictation !== undefined && { maxRetries: 0 }) },
    );
    if (listener?.onText) stream.on('text', listener.onText);
    const message = await stream.finalMessage().catch((error: unknown) => {
      if (request.dictation !== undefined && error instanceof Anthropic.RateLimitError) throw new Error('Claude is rate limited. Try again later or choose another cleanup model.');
      throw failureFrom(error, this.#keyName);
    });
    const { usage } = message;
    return {
      content: fromWire(message.content),
      stopReason: message.stop_reason === null ? 'unsupported' : STOP_REASONS[message.stop_reason],
      stopDetail: message.stop_details ? JSON.stringify(message.stop_details) : (message.stop_reason ?? 'no stop reason'),
      usage: {
        contextTokens: usage.input_tokens + (usage.cache_read_input_tokens ?? 0) + (usage.cache_creation_input_tokens ?? 0),
        outputTokens: usage.output_tokens,
      },
      model: message.model,
    };
  }
}
