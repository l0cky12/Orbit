import { createHash } from 'node:crypto';
import Anthropic from '@anthropic-ai/sdk';
import { ANTHROPIC_KEY_NAME, noKey, type FoundKey } from './api-keys.js';
import { isToolUse, objectInput, RequestRejected, type AssistantBlock, type ImageBlock, type Message, type ModelReply, type ModelRequest, type Provider, type StopReason, type UserBlock } from './provider.js';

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
  if (error instanceof Anthropic.AuthenticationError) return new Error(`anthropic rejected its API key: check ${keyName}`);
  if (error instanceof Anthropic.CredentialsError && error.cause === undefined) return new Error(noKey('anthropic', ANTHROPIC_KEY_NAME));
  return error;
}

export class AnthropicProvider implements Provider {
  readonly #client: Anthropic;
  readonly #keyName: string | undefined;
  readonly #model: string;
  readonly #effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max';

  constructor(options: { model: string; effort: 'low' | 'medium' | 'high' | 'xhigh' | 'max'; baseURL?: string | undefined }, key?: FoundKey) {
    this.#client = new Anthropic({ logLevel: 'off', fetchOptions: { redirect: 'manual' }, ...(options.baseURL !== undefined && { baseURL: options.baseURL }), ...(key?.source === 'secrets.json' && { apiKey: key.value }) });
    this.#keyName = key?.name;
    this.#model = options.model;
    this.#effort = options.effort;
  }

  async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    const stream = this.#client.messages.stream(
      {
        model: this.#model,
        max_tokens: MAX_OUTPUT_TOKENS,
        output_config: { effort: this.#effort },
        cache_control: { type: 'ephemeral' },
        system: request.system,
        tools: request.tools.map((tool) => ({
          name: tool.name,
          description: tool.description,
          input_schema: tool.inputSchema as Anthropic.Tool.InputSchema,
        })),
        tool_choice: { type: request.allowTools ? 'auto' : 'none' },
        messages: toWire(request.messages),
      },
      { signal },
    );
    const message = await stream.finalMessage().catch((error: unknown) => {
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
