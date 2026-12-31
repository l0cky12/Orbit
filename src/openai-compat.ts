import { z } from 'zod';
import {
  cutShort,
  estimateTokens,
  isToolUse,
  newCallId,
  objectInput,
  parseJson,
  streamJson,
  type ApiKey,
  type AssistantBlock,
  type Message,
  type ModelReply,
  type ModelListener, type ModelRequest,
  type Provider,
  type StopReason,
  type ToolSpec,
  type UserBlock,
} from './provider.js';
import { hostedOf, type HostedKind } from './hosted-providers.js';
import { QWEN_EDIT, QWEN_EXAMPLES } from './voice/qwen-cleanup.js';

type Options = { kind: HostedKind | 'ollama' | 'openai-compatible'; model: string; baseURL: string; effort?: string | undefined; direct?: true };

const ReasoningDetail = z.looseObject({ type: z.string(), index: z.number().nullish(), text: z.string().nullish(), summary: z.string().nullish() });
type ReasoningDetail = z.infer<typeof ReasoningDetail>;

const CallPart = z.object({
  index: z.number().nullish(),
  id: z.string().nullish(),
  function: z.object({ name: z.string().nullish(), arguments: z.string().nullish() }).nullish(),
});

const Chunk = z.object({
  model: z.string().nullish(),
  choices: z
    .array(
      z.object({
        delta: z
          .object({
            content: z.string().nullish(),
            refusal: z.string().nullish(),
            tool_calls: z.array(CallPart).nullish(),
            reasoning_details: z.array(ReasoningDetail).nullish(),
          })
          .nullish(),
        finish_reason: z.string().nullish(),
      }),
    )
    .nullish(),
  usage: z.object({ prompt_tokens: z.number().nullish(), completion_tokens: z.number().nullish() }).nullish(),
});

const STOP_REASONS = new Map<string, StopReason>([
  ['stop', 'end_turn'],
  ['tool_calls', 'tool_use'],
  ['length', 'max_tokens'],
  ['content_filter', 'refusal'],
]);

type PartialCall = { index: number | null | undefined; id: string; name: string; json: string };

function addCallPart(calls: PartialCall[], { index, id, function: part }: z.infer<typeof CallPart>): void {
  let call = calls.findLast((known) => known.index === index && (!id || known.id === id));
  if (!call) {
    call = { index, id: id || newCallId(), name: '', json: '' };
    calls.push(call);
  }
  call.name += part?.name ?? '';
  call.json += part?.arguments ?? '';
}

const parseInput = (json: string): unknown => (json.trim() === '' ? {} : (parseJson(json) ?? json));

function addReasoning(details: ReasoningDetail[], part: ReasoningDetail): void {
  const last = details.at(-1);
  if (!last || last.type !== part.type || last.index !== part.index || part.type === 'reasoning.encrypted') return void details.push(part);
  for (const [field, value] of Object.entries(part)) {
    if (value !== null) last[field] = field === 'text' || field === 'summary' ? `${last[field] ?? ''}${value}` : value;
  }
}

function assistantToWire(content: AssistantBlock[], replaysReasoning: boolean): unknown[] {
  const text = content.flatMap((block) => (block.type === 'text' ? [block.text] : [])).join('');
  const calls = content.filter(isToolUse);
  if (text === '' && calls.length === 0) return [];
  const reasoning = replaysReasoning ? content.flatMap((block) => ('reasoning_details' in block ? [block.reasoning_details] : [])).flat() : [];
  return [
    {
      role: 'assistant',
      content: text || null,
      ...(calls.length > 0 && { tool_calls: calls.map((block) => ({ id: block.id, type: 'function', function: { name: block.name, arguments: JSON.stringify(objectInput(block)) } })) }),
      ...(reasoning.length > 0 && { reasoning_details: reasoning }),
    },
  ];
}

const partToWire = (block: Exclude<UserBlock, { type: 'tool_result' }>) =>
  block.type === 'text' ? { type: 'text', text: block.text } : { type: 'image_url', image_url: { url: `data:${block.mediaType};base64,${block.data}` } };

/** Tool results go first, because they must follow the calls that they answer. */
function userToWire(blocks: UserBlock[]): unknown[] {
  const results = blocks.filter((block) => block.type === 'tool_result');
  const said = blocks.filter((block) => block.type !== 'tool_result');
  const texts = said.filter((block) => block.type === 'text');
  // Some compatible servers accept only a string, so a turn without an image is sent as one.
  const content = texts.length === said.length ? texts.map(({ text }) => text).join('\n\n') : said.map(partToWire);
  return [
    ...results.map((block) => ({ role: 'tool', tool_call_id: block.tool_use_id, content: block.is_error ? `Error: ${block.content}` : block.content })),
    ...(said.length > 0 ? [{ role: 'user', content }] : []),
  ];
}

const messageToWire = (message: Message, replaysReasoning: boolean): unknown[] =>
  message.role === 'assistant' ? assistantToWire(message.content, replaysReasoning) : userToWire(message.content);

const toolToWire = ({ name, description, inputSchema }: ToolSpec) => ({ type: 'function', function: { name, description, parameters: inputSchema } });

export class OpenAICompatibleProvider implements Provider {
  readonly #options: Options;
  readonly #key: ApiKey | undefined;

  constructor(options: Options, key: ApiKey | undefined) {
    this.#options = options;
    this.#key = key;
  }

  async complete(request: ModelRequest, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply> {
    const { model, baseURL, direct } = this.#options;
    const url = `${baseURL}/chat/completions`;
    const body = this.#body(request);
    const calls: PartialCall[] = [];
    const reasoning: ReasoningDetail[] = [];
    let text = '';
    let refusal = '';
    let finish: string | undefined;
    let usage: z.infer<typeof Chunk>['usage'];
    let answeredBy = model;
    for await (const chunk of streamJson({ url, body, key: this.#key, authorize: (key) => ({ authorization: `Bearer ${key}` }), signal, ...(direct && { direct }) }, Chunk)) {
      const choice = chunk.choices?.[0];
      if (choice?.delta?.content) {
        text += choice.delta.content;
        listener?.onText?.(choice.delta.content);
      }
      refusal += choice?.delta?.refusal ?? '';
      for (const part of choice?.delta?.tool_calls ?? []) addCallPart(calls, part);
      for (const part of choice?.delta?.reasoning_details ?? []) addReasoning(reasoning, part);
      finish = choice?.finish_reason || finish;
      usage = chunk.usage ?? usage;
      answeredBy = chunk.model || answeredBy;
    }
    if (finish === undefined) throw cutShort(url);
    const ended = refusal === '' ? (STOP_REASONS.get(finish) ?? 'unsupported') : 'refusal';
    const content: AssistantBlock[] = [
      ...(reasoning.length > 0 ? [{ type: 'thinking' as const, reasoning_details: reasoning }] : []),
      ...(text === '' ? [] : [{ type: 'text' as const, text }]),
      ...calls.map(({ id, name, json }) => ({ type: 'tool_use' as const, id, name, input: parseInput(json) })),
    ];
    return {
      content,
      stopReason: ended === 'end_turn' && calls.length > 0 ? 'tool_use' : ended,
      stopDetail: refusal || finish,
      usage: {
        contextTokens: usage?.prompt_tokens ?? estimateTokens(JSON.stringify(body)),
        outputTokens: usage?.completion_tokens ?? estimateTokens(JSON.stringify(content)),
        ...((usage?.prompt_tokens == null || usage.completion_tokens == null) && { estimated: true as const }),
      },
      model: answeredBy,
    };
  }

  #body({ system, tools, messages, allowTools, outputSchema, dictation }: ModelRequest) {
    const { kind, model, effort } = this.#options;
    // Qwen3 can spend the full dictation deadline thinking before its first word.
    // Keep custom instructions, explicit effort choices and other models unchanged.
    const quickEdit = kind === 'ollama' && /^qwen3(?::|$)/i.test(model) && dictation === 'built-in' && effort === undefined;
    if (quickEdit) {
      system = QWEN_EDIT;
      messages = [...QWEN_EXAMPLES, ...messages];
    }
    const offered = kind === 'ollama' && !allowTools ? [] : tools;
    return {
      model,
      stream: true,
      ...(kind === 'ollama' && outputSchema && {
        temperature: 0,
        response_format: { type: 'json_schema', json_schema: { name: 'action', schema: outputSchema } },
      }),
      ...(!hostedOf(this.#options.kind)?.hasNoStreamOptions && { stream_options: { include_usage: true } }),
      ...(quickEdit && { temperature: 0, reasoning_effort: 'none' }),
      ...(effort !== undefined && { reasoning_effort: effort }),
      ...(offered.length > 0 && { tools: offered.map(toolToWire), ...(!allowTools && { tool_choice: 'none' }) }),
      messages: [{ role: 'system', content: system }, ...messages.flatMap((message) => messageToWire(message, kind === 'openrouter'))],
    };
  }
}
