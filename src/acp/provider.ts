import { z } from 'zod';
import { Answer, newestImage, renderInstructions, renderMessage, SCHEMA, scrub, TOO_LONG } from '../cli-provider.js';
import { withoutFence } from '../opencode-cli.js';
import { AccessRefused, estimateTokens, newCallId, parseJson, RequestRejected, type ModelReply, type ModelRequest, type Provider } from '../provider.js';
import type { ListedModel } from '../selection.js';
import type { Agent } from './catalog.js';
import { AgentError, OwnToolUsed, SIGN_IN_NEEDED, type Connection } from './connection.js';
import { workFolder } from './sandbox.js';

const PROTOCOL_VERSION = 1;
const LONGEST_ANSWER = 4 * 1_048_576;
const MOST_MODELS = 1_000;
const Initialized = z.object({
  protocolVersion: z.number(),
  agentCapabilities: z.object({ promptCapabilities: z.object({ image: z.boolean().nullish() }).nullish() }).nullish(),
  authMethods: z.array(z.object({ id: z.string(), type: z.string().default('agent') })).nullish(),
});
const Choice = z.object({ value: z.string(), name: z.string() });
const Option = z.object({
  id: z.string(),
  category: z.string().nullish(),
  options: z.array(z.union([Choice.transform((choice) => [choice]), z.object({ options: z.array(Choice) }).transform(({ options }) => options)])).catch([]).default([]),
});
const Session = z.object({
  sessionId: z.string(),
  configOptions: z.array(Option).nullish(),
  models: z.object({ availableModels: z.array(z.object({ modelId: z.string(), name: z.string() })) }).nullish(),
});
const Text = z.object({ content: z.object({ type: z.literal('text'), text: z.string() }) });
const Ended = z.object({ stopReason: z.string(), usage: z.object({ inputTokens: z.number(), outputTokens: z.number() }).nullish().catch(null) });

export type Opened = { models: ListedModel[]; takesImages: boolean; choose(model: string): Promise<unknown>; ask(prompt: object[]): Promise<z.infer<typeof Ended>> };

export async function initialize(agent: Connection) {
  const about = await agent.request('initialize', {
    protocolVersion: PROTOCOL_VERSION,
    clientCapabilities: { fs: { readTextFile: false, writeTextFile: false }, terminal: false },
    clientInfo: { name: 'skydocked', version: '1' },
  }, Initialized);
  if (about.protocolVersion !== PROTOCOL_VERSION) throw new Error(`it speaks version ${about.protocolVersion} of the Agent Client Protocol, and Skydocked needs version ${PROTOCOL_VERSION}`);
  return about;
}

export async function openSession(agent: Connection, about: z.infer<typeof Initialized>, directory?: string): Promise<Opened> {
  const { sessionId, configOptions, models } = await agent.request('session/new', { cwd: workFolder(directory), mcpServers: [] }, Session);
  const option = configOptions?.find(({ category }) => category === 'model');
  const listed = option ? option.options.flat().map(({ value, name }) => ({ id: value, name })) : (models?.availableModels ?? []).map(({ modelId, name }) => ({ id: modelId, name }));
  return {
    models: listed.slice(0, MOST_MODELS).map((model) => ({ ...model, efforts: [], defaultEffort: null })),
    takesImages: about.agentCapabilities?.promptCapabilities?.image === true,
    choose: (model) => option
      ? agent.request('session/set_config_option', { sessionId, configId: option.id, value: model }, z.unknown())
      : agent.request('session/set_model', { sessionId, modelId: model }, z.unknown()),
    ask: (prompt) => agent.request('session/prompt', { sessionId, prompt }, Ended),
  };
}

const BAD_KEY = /\b401\b|invalid (?:api|bearer) ?(?:key|token)|api key not valid|authentication (?:failed|token is invalid)|bearer token .* invalid|sign in to use/i;

export type Access = { agent: Agent; key: string | undefined; hasAccount: boolean };

/** Says what the user can do about a failure of the agent. */
export function explain(error: unknown, { agent: { name }, key, hasAccount }: Access): Error {
  if (error instanceof OwnToolUsed) return new Error(`${name} reached for its own tool, which agentd does not allow, so it was stopped`);
  if (!(error instanceof Error) || error.name === 'AbortError') return error as Error;
  if (error instanceof AccessRefused || error instanceof RequestRejected) return error;
  const said = scrub(key ? error.message.replaceAll(key, '[redacted]') : error.message);
  if ((error instanceof AgentError && error.code === SIGN_IN_NEEDED) || BAD_KEY.test(error.message)) {
    if (!hasAccount) return new AccessRefused('no_account', `${name} needs an account: add one in Settings, Providers`);
    return new AccessRefused(key ? 'api_key' : 'sign_in', key ? `${name} did not accept the API key` : `${name} is signed out. Sign in again from Settings.`);
  }
  return TOO_LONG.test(error.message) ? new RequestRejected(`${name}: ${said}`) : new Error(`${name} failed: ${said}`);
}

/** Some agents put a greeting before the JSON. A model that answers in plain words still answered. */
function readAnswer(text: string, offersTools: boolean): z.infer<typeof Answer> | undefined {
  const start = text.indexOf('{');
  const whole = [withoutFence(text), start < 0 ? '' : text.slice(start, text.lastIndexOf('}') + 1)];
  const answer = whole.flatMap((each) => Answer.safeParse(parseJson(each)).data ?? [])[0];
  if (answer) return answer;
  const isPlain = text.trim() !== '' && (!offersTools || !text.includes('tool_calls'));
  return isPlain ? { text: text.trim(), tool_calls: [] } : undefined;
}

type Run = <T>(signal: AbortSignal, use: (agent: Connection) => Promise<T>) => Promise<T>;

export class AcpProvider implements Provider {
  readonly #access: Access;
  readonly #run: Run;
  readonly #model: string | undefined;

  constructor(access: Access, run: Run, model: string | undefined) {
    this.#access = access;
    this.#run = run;
    this.#model = model;
  }

  async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    const { agent } = this.#access;
    const instructions = `${renderInstructions(request)}\n\nReply with one JSON object and no other text. It must match this JSON schema:\n${SCHEMA}`;
    const transcript = request.messages.flatMap(renderMessage).map((line) => `${JSON.stringify(line)}\n`).join('');
    const image = newestImage(request.messages);
    let text = '';
    try {
      const ended = await this.#run(signal, async (connection) => {
        const session = await openSession(connection, await initialize(connection), agent.directory);
        if (this.#model !== undefined) await session.choose(this.#model);
        if (image && !session.takesImages) throw new RequestRejected(`${agent.name} cannot take an image. Choose a model of another provider for this conversation`);
        connection.onUpdate = (update) => {
          if (update.sessionUpdate === 'agent_message_chunk') text += Text.safeParse(update).data?.content.text ?? '';
          if (text.length > LONGEST_ANSWER) connection.stop(new Error('its answer is too long'));
        };
        return session.ask([
          { type: 'text', text: `${instructions}\n\nThe conversation:\n${transcript}` },
          ...(image ? [{ type: 'image', mimeType: image.mediaType, data: image.data }] : []),
        ]);
      });
      return this.#reply(request, ended, text, instructions + transcript);
    } catch (error) {
      signal.throwIfAborted();
      throw explain(error, this.#access);
    }
  }

  #reply({ allowTools }: ModelRequest, { stopReason, usage }: z.infer<typeof Ended>, text: string, asked: string): ModelReply {
    const about = {
      usage: usage && usage.outputTokens > 0
        ? { contextTokens: usage.inputTokens, outputTokens: usage.outputTokens }
        : { contextTokens: estimateTokens(asked), outputTokens: estimateTokens(text), estimated: true as const },
      model: this.#model ?? this.#access.agent.name,
    };
    if (stopReason === 'refusal') return { ...about, content: [], stopReason: 'refusal', stopDetail: 'refusal' };
    const answer = readAnswer(text, allowTools);
    if (!answer || stopReason === 'cancelled') throw new Error(BAD_KEY.test(text) ? text : `it gave no usable reply (${stopReason})`);
    const calls = allowTools ? answer.tool_calls : [];
    const reason = calls.length > 0 ? 'tool_use' : 'end_turn';
    return {
      ...about,
      content: [
        ...(answer.text === '' ? [] : [{ type: 'text' as const, text: answer.text }]),
        ...calls.map(({ name, input }) => ({ type: 'tool_use' as const, id: newCallId(), name, input: parseJson(input) ?? input })),
      ],
      stopReason: reason,
      stopDetail: reason,
    };
  }
}
