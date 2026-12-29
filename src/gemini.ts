import { z } from 'zod';
import {
  cutShort,
  estimateTokens,
  isToolUse,
  newCallId,
  objectInput,
  streamJson,
  type ApiKey,
  type AssistantBlock,
  type Message,
  type ModelReply,
  type ModelListener, type ModelRequest,
  type Provider,
  type StopReason,
  type UserBlock,
} from './provider.js';

const Part = z.object({
  text: z.string().optional(),
  thought: z.boolean().optional(),
  thoughtSignature: z.string().optional(),
  functionCall: z.object({ id: z.string().optional(), name: z.string(), args: z.record(z.string(), z.unknown()).nullish() }).optional(),
});

const Chunk = z.object({
  candidates: z
    .array(z.object({ content: z.object({ parts: z.array(Part).default([]) }).optional(), finishReason: z.string().optional(), finishMessage: z.string().optional() }))
    .default([]),
  promptFeedback: z.object({ blockReason: z.string().optional() }).optional(),
  usageMetadata: z.object({ promptTokenCount: z.number().default(0), candidatesTokenCount: z.number().default(0), thoughtsTokenCount: z.number().default(0) }).optional(),
  modelVersion: z.string().optional(),
});

const STOP_REASONS = new Map<string, StopReason>([
  ['STOP', 'end_turn'],
  ['MAX_TOKENS', 'max_tokens'],
  ...['SAFETY', 'RECITATION', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'SPII'].map((reason) => [reason, 'refusal'] as const),
]);

function addPart(content: AssistantBlock[], { text, thought, thoughtSignature, functionCall }: z.infer<typeof Part>): void {
  if (functionCall) {
    const { id, name, args } = functionCall;
    content.push({ type: 'tool_use', id: id || newCallId(), name, input: args ?? {}, ...(thoughtSignature && { signature: thoughtSignature }) });
    return;
  }
  if (!text || thought) return;
  const last = content.at(-1);
  if (last?.type === 'text') last.text += text;
  else content.push({ type: 'text', text });
}

function assistantPart(block: AssistantBlock): unknown[] {
  if (isToolUse(block)) return [{ functionCall: { id: block.id, name: block.name, args: objectInput(block) }, ...(block.signature && { thoughtSignature: block.signature }) }];
  return block.type === 'text' ? [{ text: block.text }] : [];
}

function toWire(messages: Message[]): unknown[] {
  const names = new Map(messages.flatMap(({ content }) => content.flatMap((block) => (block.type === 'tool_use' ? [[block.id, block.name] as const] : []))));
  const userPart = (block: UserBlock) => {
    if (block.type === 'text') return { text: block.text };
    if (block.type === 'image' && block.mediaType === 'image/gif') return { text: 'There is a GIF image here, which this model cannot read.' };
    if (block.type === 'image') return { inlineData: { mimeType: block.mediaType, data: block.data } };
    return { functionResponse: { id: block.tool_use_id, name: names.get(block.tool_use_id), response: { [block.is_error ? 'error' : 'output']: block.content } } };
  };
  return messages.flatMap(({ role, content }) => {
    const parts = role === 'user' ? content.map(userPart) : content.flatMap(assistantPart);
    return parts.length === 0 ? [] : [{ role: role === 'user' ? 'user' : 'model', parts }];
  });
}

export class GeminiProvider implements Provider {
  readonly #url: string;
  readonly #model: string;
  readonly #key: ApiKey | undefined;

  constructor(options: { model: string; baseURL: string }, key: ApiKey | undefined) {
    this.#url = `${options.baseURL}/models/${encodeURIComponent(options.model)}:streamGenerateContent?alt=sse`;
    this.#model = options.model;
    this.#key = key;
  }

  async complete({ system, tools, messages, allowTools }: ModelRequest, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply> {
    const body = {
      systemInstruction: { parts: [{ text: system }] },
      contents: toWire(messages),
      ...(tools.length > 0 && {
        tools: [{ functionDeclarations: tools.map(({ name, description, inputSchema }) => ({ name, description, parametersJsonSchema: inputSchema })) }],
        toolConfig: { functionCallingConfig: { mode: allowTools ? 'AUTO' : 'NONE' } },
      }),
    };
    const content: AssistantBlock[] = [];
    let stop: { reason: StopReason; detail: string } | undefined;
    let usage: z.infer<typeof Chunk>['usageMetadata'];
    let model = this.#model;
    for await (const chunk of streamJson({ url: this.#url, body, key: this.#key, authorize: (key) => ({ 'x-goog-api-key': key }), signal }, Chunk)) {
      const candidate = chunk.candidates[0];
      const blocked = chunk.promptFeedback?.blockReason;
      for (const part of candidate?.content?.parts ?? []) {
        addPart(content, part);
        if (part.text && !part.thought && !part.functionCall) listener?.onText?.(part.text);
      }
      if (blocked) stop = { reason: 'refusal', detail: `the prompt was blocked: ${blocked}` };
      else if (candidate?.finishReason) stop = { reason: STOP_REASONS.get(candidate.finishReason) ?? 'unsupported', detail: candidate.finishMessage || candidate.finishReason };
      usage = chunk.usageMetadata ?? usage;
      model = chunk.modelVersion || model;
    }
    if (!stop) throw cutShort(this.#url);
    return {
      content,
      stopReason: stop.reason === 'end_turn' && content.some(isToolUse) ? 'tool_use' : stop.reason,
      stopDetail: stop.detail,
      usage: {
        contextTokens: usage?.promptTokenCount ?? estimateTokens(JSON.stringify(body)),
        outputTokens: usage ? usage.candidatesTokenCount + usage.thoughtsTokenCount : estimateTokens(JSON.stringify(content)),
        ...(!usage && { estimated: true as const }),
      },
      model,
    };
  }
}
