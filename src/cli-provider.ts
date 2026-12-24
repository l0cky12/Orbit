import { z } from 'zod';
import type { CliRunner } from './cli-runner.js';
import type { CommandResult } from './process.js';
import { estimateTokens, newCallId, parseJson, RequestRejected, type ImageBlock, type Message, type ModelReply, type ModelRequest, type Provider } from './provider.js';
import { nativeEffort, type CliKind, type Effort, type NativeEffort } from './selection.js';

export type LoginMethod = 'browser' | 'device';
export type CliModel = { id: string; name: string; efforts: Effort[]; defaultEffort: Effort | null };
type Choice = { model?: string | undefined; effort?: Effort | undefined };
type TurnArgs = { instructionsFile: string; schemaFile: string; imageFile: string | undefined; schema: string; model: string | undefined; effort: NativeEffort | undefined };

const Answer = z.object({ text: z.string(), tool_calls: z.array(z.object({ name: z.string(), input: z.string() })) });
type CliReply = { answer: unknown; failure?: string | undefined; refused?: boolean; outputTokens: number; model?: string | undefined };

export type CliTool = {
  kind: CliKind;
  name: string;
  program: string;
  /** Rejects when a turn must not start. */
  checkBeforeTurn?(run: (args: string[]) => Promise<CommandResult>): Promise<void>;
  statusArgs: string[];
  isSignedIn(result: CommandResult): boolean | null;
  login: { args: Partial<Record<LoginMethod, string[]>>; domains: string[]; acceptsCode: boolean };
  models(run: (args: string[]) => Promise<CommandResult>): Promise<CliModel[]>;
  turnArgs(turn: TurnArgs): string[];
  inputWithImage?(transcript: string, image: ImageBlock): string;
  readTurn(stdout: string): CliReply;
};
export type CliStatus = { provider: CliKind; name: string; path: string | null; version: string | null; signedIn: boolean | null; models: CliModel[] };

const TURN_TIMEOUT_MS = 30 * 60_000;
const QUERY_TIMEOUT_MS = 10_000;
const TOO_LONG = /prompt is too long|context[_ ](window|length)|maximum context/i;
const TOKEN_LIKE = /\b(?:sk|sess|rt|at)-[\w-]{8,}|eyJ[\w.-]+|[\w+/=-]{32,}/g;
const SCHEMA = JSON.stringify({
  type: 'object',
  properties: {
    text: { type: 'string' },
    tool_calls: {
      type: 'array',
      items: {
        type: 'object',
        properties: { name: { type: 'string' }, input: { type: 'string', description: 'JSON object encoded as a string' } },
        required: ['name', 'input'],
        additionalProperties: false,
      },
    },
  },
  required: ['text', 'tool_calls'],
  additionalProperties: false,
});
const PROTOCOL = [
  'You are the reasoning step of agentd. You have no native tools and must not call any.',
  'The input is the conversation so far, with one JSON object on each line. Write the next assistant message.',
].join(' ');
const USE_TOOLS =
  'agentd runs tools for you. To use one, put its name and its input (a JSON object encoded as a string) in tool_calls, and agentd returns the result in the next step. When you need no tool, leave tool_calls empty and answer in text.';
const NO_TOOLS = 'No tools are available in this step. Leave tool_calls empty and answer in text.';

const scrub = (text: string) => text.replace(TOKEN_LIKE, '[redacted]').slice(0, 500);

function renderInstructions({ system, tools, allowTools }: ModelRequest): string {
  const offered = tools.map(({ name, description, inputSchema }) => JSON.stringify({ name, description, input_schema: inputSchema }));
  return [PROTOCOL, ...(allowTools ? [USE_TOOLS, `Tools:\n${offered.join('\n')}`] : [NO_TOOLS]), system].join('\n\n');
}

function renderMessage({ role, content }: Message): object[] {
  return content.flatMap((block): object[] => {
    if (block.type === 'text') return [{ role, text: block.text }];
    if (block.type === 'tool_use') return [{ role, tool_call: { id: block.id, name: block.name, input: block.input } }];
    if (block.type === 'tool_result') return [{ role: 'tool', id: block.tool_use_id, is_error: block.is_error, content: block.content }];
    return [];
  });
}

function describeEnd({ outcome }: CommandResult): string {
  if (outcome.kind === 'timed_out') return 'did not finish in time';
  if (outcome.kind === 'killed') return `crashed with ${outcome.signal}`;
  return outcome.code === 0 ? 'gave no usable reply' : `stopped with exit code ${outcome.code}`;
}

const query = (tool: CliTool, runner: CliRunner, signal: AbortSignal) => (args: string[]) =>
  runner.run(tool.program, args, { timeoutMs: QUERY_TIMEOUT_MS, signal });

export async function readStatus(tool: CliTool, runner: CliRunner): Promise<CliStatus> {
  const path = runner.find(tool.program);
  const found = { provider: tool.kind, name: tool.name, path };
  if (path === null) return { ...found, version: null, signedIn: null, models: [] };
  const run = query(tool, runner, new AbortController().signal);
  const [version, signedIn, models] = await Promise.all([
    run(['--version']).then(({ stdout }) => /\d+\.\d+\.\d+\S*/.exec(stdout.bytes.toString())?.[0] ?? null, () => null),
    run(tool.statusArgs).then(tool.isSignedIn, () => null),
    tool.models(run).catch(() => []),
  ]);
  return { ...found, version, signedIn, models };
}

export class CliProvider implements Provider {
  readonly #tool: CliTool;
  readonly #runner: CliRunner;
  readonly #choice: Choice;

  constructor(tool: CliTool, runner: CliRunner, choice: Choice) {
    this.#tool = tool;
    this.#runner = runner;
    this.#choice = choice;
  }

  async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
    await this.#tool.checkBeforeTurn?.(query(this.#tool, this.#runner, signal));
    const instructions = renderInstructions(request);
    const transcript = request.messages.flatMap(renderMessage).map((line) => `${JSON.stringify(line)}\n`).join('');
    const image = request.messages.flatMap(({ content }) => content.filter((block) => block.type === 'image')).at(-1);
    const imageName = image && `screen.${image.mediaType.slice('image/'.length)}`;
    const files = { 'instructions.md': instructions, 'schema.json': SCHEMA, ...(image && imageName && { [imageName]: Buffer.from(image.data, 'base64') }) };
    const input = (image && this.#tool.inputWithImage?.(transcript, image)) ?? transcript;
    const effort = await this.#supportedEffort(signal);
    const result = await this.#runner.withFiles(files, (path) => {
      const args = this.#tool.turnArgs({
        ...{ instructionsFile: path('instructions.md'), schemaFile: path('schema.json'), imageFile: imageName && path(imageName) },
        ...{ schema: SCHEMA, model: this.#choice.model, effort },
      });
      return this.#runner.run(this.#tool.program, args, { feed: (stdin) => void stdin.end(input), timeoutMs: TURN_TIMEOUT_MS, signal });
    });
    signal.throwIfAborted();
    const turn = this.#tool.readTurn(result.stdout.bytes.toString());
    const reply = {
      usage: { contextTokens: estimateTokens(instructions + transcript), outputTokens: turn.outputTokens },
      model: turn.model ?? this.#choice.model ?? this.#tool.kind,
    };
    if (turn.refused) return { ...reply, content: [], stopReason: 'refusal', stopDetail: 'refusal' };
    const answer = Answer.safeParse(turn.answer).data;
    if (!answer || turn.failure !== undefined || result.outcome.kind !== 'exited' || result.outcome.code !== 0) throw await this.#explain(result, turn.failure, signal);
    const calls = request.allowTools ? answer.tool_calls : [];
    const stopReason = calls.length > 0 ? 'tool_use' : 'end_turn';
    return {
      ...reply,
      content: [
        ...(answer.text === '' ? [] : [{ type: 'text' as const, text: answer.text }]),
        ...calls.map(({ name, input }) => ({ type: 'tool_use' as const, id: newCallId(), name, input: parseJson(input) ?? input })),
      ],
      stopReason,
      stopDetail: stopReason,
    };
  }

  async #supportedEffort(signal: AbortSignal): Promise<NativeEffort | undefined> {
    const { model, effort } = this.#choice;
    if (effort === undefined) return undefined;
    const models = await this.#tool.models(query(this.#tool, this.#runner, signal));
    const chosen = models.filter(({ id }) => id === model);
    const candidates = chosen.length > 0 ? chosen : models;
    return candidates.length > 0 && candidates.every(({ efforts }) => efforts.includes(effort)) ? nativeEffort(effort) : undefined;
  }

  async #explain(result: CommandResult, failure: string | undefined, signal: AbortSignal): Promise<Error> {
    const { name, program, statusArgs, login } = this.#tool;
    const message = `${name} ${describeEnd(result)}${failure ? `: ${scrub(failure)}` : ''}`;
    if (failure && TOO_LONG.test(failure)) return new RequestRejected(message);
    const status = await query(this.#tool, this.#runner, signal)(statusArgs);
    if (this.#tool.isSignedIn(status) !== false) return new Error(message);
    return new Error(`${name} is not signed in: sign in from Settings, or run ${[program, ...(login.args.browser ?? [])].join(' ')}`);
  }
}
