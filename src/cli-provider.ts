import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Writable } from 'node:stream';
import { z } from 'zod';
import { prepareEditor, startEditor, takeEditor } from './claude-editor.js';
import type { CliRunner } from './cli-runner.js';
import type { CommandResult } from './process.js';
import { AccessRefused, estimateTokens, newCallId, parseJson, RequestRejected, type ImageBlock, type Message, type ModelListener, type ModelReply, type ModelRequest, type Provider } from './provider.js';
import { ModelName, nativeEffort, PlanName, type CliKind, type Effort, type ListedModel, type NativeEffort } from './selection.js';
import type { ProviderSkills } from './skills/installed-skills.js';

export type LoginMethod = 'browser' | 'device';
type Choice = { model?: string | undefined; effort?: Effort | undefined };
/** What the program returns: an answer that fits SCHEMA, bare text, or the edited text of a dictation, which it also reads as a stream. */
type AnswerForm = 'structured' | 'text' | 'dictation';
type TurnArgs = {
  form: AnswerForm;
  instructionsFile: string;
  schemaFile: string;
  schema: string;
  image: (ImageBlock & { file: string }) | undefined;
  model: string | undefined;
  effort: NativeEffort | undefined;
  /** Claude Code waits for one message and gives its answer while the model writes it. */
  live?: boolean;
};
/** With `until`, the program keeps its input open and ends as soon as its output has the answer. */
export type Query = (args: string[], input?: string, until?: (output: string) => boolean) => Promise<CommandResult>;
/** The plan is the program's own word for it, such as `pro`. A program that bills an API key uses no plan. */
export type Plan = { plan: string | null; usesApiKey: boolean };

export const Answer = z.object({ text: z.string(), tool_calls: z.array(z.object({ name: z.string(), input: z.string() })) });
/** `refused` means that a saved sign-in no longer works. A program with `missing` finds none, and may also say so about one that expired. */
type SignInTrouble = 'missing' | 'refused';
type Catalogue = { account: string | undefined; models: ListedModel[]; until: number };
type CliReply = { answer: unknown; failure?: string | undefined; refused?: boolean; signIn?: SignInTrouble | undefined; outputTokens: number; model?: string | undefined; rejectedModel?: string | undefined };

export type CliTool = {
  account?: string;
  loginEnv?: Record<string, string>;
  kind: CliKind;
  name: string;
  program: string;
  /** What npm installs. */
  package: string;
  /** Says why this version of the program must not run, from its answer to `--version`. */
  versionProblem?(answer: CommandResult): string | null;
  /** Keeps the user's own tools, hooks and servers out of every call except the sign-in. */
  isolate?(folder: string): Record<string, string>;
  statusArgs: string[];
  isSignedIn(result: CommandResult): boolean | null;
  /** Some of its models need no account. */
  worksSignedOut?: boolean;
  /** The user's skills for this program, which the user can approve for every Bot. */
  skills: ProviderSkills;
  login: { args: Partial<Record<LoginMethod, string[]>>; domains: string[]; acceptsCode: boolean };
  models(query: Query, folder: string): Promise<ListedModel[]>;
  /** What the account pays for. A program that cannot tell leaves this out. */
  plan?(query: Query): Promise<Plan>;
  /** Tells that a saved name such as `opus` means this listed model. */
  isAlias?(saved: string, id: string): boolean;
  /** The CLI can advertise an alias for this ID but run a different version when the ID is unavailable. */
  aliasOf?(id: string, query: Query): Promise<string | undefined>;
  configFiles?(instructions: string, schema: string): Record<string, string>;
  turnArgs(turn: TurnArgs): string[];
  /** Reads the text of an answer to a call out of the output, line by line, while the model writes it. */
  liveText?(isStructured: boolean, onText: (delta: string) => void): (line: string) => void;
  inputWithImage?(transcript: string, image: ImageBlock): string;
  readTurn(stdout: string, stderr: string, form: AnswerForm): CliReply;
};
export type CliStatus = { provider: CliKind; name: string; path: string | null; version: string | null; signedIn: boolean | null; models: ListedModel[]; problem: string | null; plan: string | null; usesApiKey: boolean };

const TURN_TIMEOUT_MS = 30 * 60_000;
const QUERY_TIMEOUT_MS = 20_000;
export const TOO_LONG = /prompt is too long|context[_ ](window|length)|maximum context/i;
const TOKEN_LIKE = /\b(?:sk|sess|rt|at)-[\w-]{8,}|eyJ[\w.-]+|[\w+/=-]{32,}/g;
export const SCHEMA = JSON.stringify({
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
/** Claude Code returns a structured answer through a tool of its own. "Do not call any tool" made smaller models drop the call or the whole answer. */
const CLAUDE_PROTOCOL = [
  'You are the reasoning step of agentd. The input is the conversation so far, with one JSON object on each line.',
  'Write the next assistant message and return it with StructuredOutput. That is the only tool you can call yourself.',
  'agentd has the tools listed below, and they work. You cannot call them directly: a direct call always fails and says nothing about the tool.',
  'To use one, put its name and its input (a JSON object encoded as a string) in tool_calls of StructuredOutput. agentd runs it and returns the result in the next step. When you need no tool, leave tool_calls empty and answer in text.',
].join(' ');
const CLAUDE_TEXT = 'The input is the conversation so far, with one JSON object on each line. Write the text of the next assistant message.';
const NO_TOOLS = 'No tools are available in this step. Leave tool_calls empty and answer in text.';

export const scrub = (text: string) => text.replace(TOKEN_LIKE, '[redacted]').slice(0, 500);

export function renderInstructions({ system, tools, allowTools }: ModelRequest, kind?: CliKind): string {
  const offered = `Tools:\n${tools.map(({ name, description, inputSchema }) => JSON.stringify({ name, description, input_schema: inputSchema })).join('\n')}`;
  if (kind === 'claude-cli') return [...(allowTools ? [CLAUDE_PROTOCOL, offered] : [CLAUDE_TEXT]), system].join('\n\n');
  return [PROTOCOL, ...(allowTools ? [USE_TOOLS, offered] : [NO_TOOLS]), system].join('\n\n');
}

export const newestImage = (messages: Message[]) => messages.flatMap(({ content }) => content.filter((block) => block.type === 'image')).at(-1);

export function renderMessage({ role, content }: Message, _index: number, messages: Message[]): object[] {
  return content.flatMap((block): object[] => {
    if (block.type === 'text') return [{ role, text: block.text }];
    if (block.type === 'tool_use') return [{ role, tool_call: { id: block.id, name: block.name, input: block.input } }];
    if (block.type === 'tool_result') return [{ role: 'tool', id: block.tool_use_id, is_error: block.is_error, content: block.content }];
    if (block.type === 'image' && block !== newestImage(messages)) return [{ role, text: 'There is an image here that you cannot see. Only the newest image can be shown to you.' }];
    return [];
  });
}

function describeEnd({ outcome }: CommandResult): string {
  if (outcome.kind === 'timed_out') return 'did not finish in time';
  if (outcome.kind === 'killed') return `crashed with ${outcome.signal}`;
  return outcome.code === 0 ? 'gave no usable reply' : `stopped with exit code ${outcome.code}`;
}

function writeIn(folder: string, name: string, content: string | Buffer): string {
  const file = join(folder, name);
  writeFileSync(file, content, { mode: 0o600 });
  return file;
}

const queryIn =
  (tool: CliTool, runner: CliRunner, folder: string, signal: AbortSignal): Query =>
  (args, input = '', until) => {
    const answered = new AbortController();
    let output = '';
    const onOutput = (chunk: Buffer, from: 'stdout' | 'stderr') => {
      if (from === 'stdout' && until?.((output += chunk.toString()))) answered.abort();
    };
    const feed = (stdin: Writable) => void (until ? stdin.write(input) : stdin.end(input));
    return runner.run(tool.program, args, { env: tool.isolate?.(folder) ?? {}, feed, onOutput, timeoutMs: QUERY_TIMEOUT_MS, signal: AbortSignal.any([signal, answered.signal]) });
  };

/** Two answers can come from one command, and it needs to run only once. */
function askedOnce(query: Query): Query {
  const answers = new Map<string, Promise<CommandResult>>();
  return (args, input, until) => {
    const question = JSON.stringify([args, input]);
    const answer = answers.get(question) ?? query(args, input, until);
    answers.set(question, answer);
    return answer;
  };
}

export const loginMethods = ({ login }: CliTool) => (['browser', 'device'] as const).filter((method) => login.args[method]);
const loginCommand = ({ program, login }: CliTool) => [program, ...(login.args.browser ?? login.args.device ?? [])].join(' ');

// Each explicit selection gets a new provider, and asking a program for its models can take a second. Reuse only the last
// catalogue of each program for this daemon and account, never the transcript or the model's answer.
const MODELS_KEPT_MS = 10 * 60_000;
const recentModels = new WeakMap<CliRunner, Map<CliKind, Catalogue>>();

function rememberModels(runner: CliRunner, { kind, account }: CliTool, models: ListedModel[]) {
  const known = recentModels.get(runner) ?? new Map<CliKind, Catalogue>();
  recentModels.set(runner, known.set(kind, { account, models, until: Date.now() + MODELS_KEPT_MS }));
}

/** Null when the program does not say. */
export async function readSignIn(tool: CliTool, runner: CliRunner): Promise<boolean | null> {
  if (runner.find(tool.program) === null) return false;
  return runner.withFolder((folder) => queryIn(tool, runner, folder, new AbortController().signal)(tool.statusArgs).then(tool.isSignedIn, () => null));
}

// Some programs ask their service for the plan, and the desktop looks at the providers each time its window gets the focus.
const PLAN_KEPT_MS = 10 * 60_000;
const NO_PLAN_KEPT_MS = 60_000;
const NO_PLAN: Plan = { plan: null, usesApiKey: false };
const knownPlans = new WeakMap<CliRunner, Map<string, { plan: Promise<Plan>; until: number }>>();

/** `login` names the last sign-in, because a new one can bring another plan. */
function planOf(tool: CliTool, runner: CliRunner, query: Query, login: string): Promise<Plan> {
  if (!tool.plan) return Promise.resolve(NO_PLAN);
  const known = knownPlans.get(runner) ?? new Map<string, { plan: Promise<Plan>; until: number }>();
  knownPlans.set(runner, known);
  const key = JSON.stringify([tool.kind, tool.account, login]);
  const kept = known.get(key);
  if (kept && Date.now() < kept.until) return kept.plan;
  const entry = {
    plan: tool.plan(query).then(
      (found) => ({ ...found, plan: PlanName.safeParse(found.plan).data ?? null }),
      () => NO_PLAN,
    ),
    until: Number.POSITIVE_INFINITY,
  };
  known.set(key, entry);
  // An answer without a plan can come from a service that was away for a moment, so it is asked again sooner.
  void entry.plan.then(({ plan }) => {
    entry.until = Date.now() + (plan === null ? NO_PLAN_KEPT_MS : PLAN_KEPT_MS);
  });
  return entry.plan;
}

export async function readStatus(tool: CliTool, runner: CliRunner, login = ''): Promise<CliStatus> {
  const path = runner.find(tool.program);
  const found = { provider: tool.kind, name: tool.name, path, version: null, signedIn: null, models: [], problem: null, ...NO_PLAN };
  if (path === null) return found;
  return runner.withFolder(async (folder) => {
    const query = askedOnce(queryIn(tool, runner, folder, new AbortController().signal));
    const answer = await query(['--version']).catch(() => null);
    const version = /\d+\.\d+\.\d+\S*/.exec(answer?.stdout.bytes.toString() ?? '')?.[0] ?? null;
    const problem = answer && tool.versionProblem?.(answer);
    if (problem) return { ...found, version, problem: `${tool.name} cannot be used: ${problem}` };
    const [signedIn, models, plan] = await Promise.all([
      query(tool.statusArgs).then(tool.isSignedIn, () => null),
      tool.models(query, folder).catch(() => []),
      planOf(tool, runner, query, login),
    ]);
    rememberModels(runner, tool, models);
    return { ...found, version, signedIn, ...(signedIn === false ? NO_PLAN : plan), models: models.filter(({ id }) => ModelName.safeParse(id).success) };
  });
}

export class CliProvider implements Provider {
  readonly #tool: CliTool;
  readonly #runner: CliRunner;
  readonly #choice: Choice;
  #effort: NativeEffort | undefined;

  constructor(tool: CliTool, runner: CliRunner, choice: Choice) {
    this.#tool = tool;
    this.#runner = runner;
    this.#choice = choice;
  }

  /** Starts Claude Code before the person stops speaking. Other programs start too differently to share this. */
  async prepare(system: string): Promise<void> {
    if (this.#tool.kind === 'claude-cli') await prepareEditor(this.#runner, this.#editorKey(system), this.#editorSetUp(system, this.#choice.model));
  }

  prepareCall(): Promise<void> {
    return this.#runner.withFolder(async (folder) => void (await this.#supportedEffort(queryIn(this.#tool, this.#runner, folder, new AbortController().signal), folder)));
  }

  complete(request: ModelRequest, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply> {
    return this.#runner.withFolder((folder) => this.#completeIn(folder, request, signal, listener));
  }

  async #completeIn(folder: string, request: ModelRequest, signal: AbortSignal, listener?: ModelListener): Promise<ModelReply> {
    const tool = this.#tool;
    const query = queryIn(tool, this.#runner, folder, signal);
    const problem = tool.versionProblem?.(await query(['--version']));
    if (problem) throw new Error(`${tool.name} was not started: ${problem}`);
    // Claude Code normally needs a StructuredOutput tool call. A dictation is one text edit.
    const [message] = request.messages;
    const block = message?.content[0];
    const plainText = tool.kind === 'claude-cli' && request.dictation !== undefined && !request.allowTools &&
      request.messages.length === 1 && message?.role === 'user' && message.content.length === 1 && block?.type === 'text';
    const instructions = plainText ? request.system : renderInstructions(request, tool.kind);
    const transcript = plainText ? block.text : request.messages.flatMap(renderMessage).map((line) => `${JSON.stringify(line)}\n`).join('');
    // Claude Code takes the text of a live answer on its input, and an image only in the way below.
    const live = tool.liveText !== undefined && request.spoken === true && newestImage(request.messages) === undefined;
    const run = plainText
      ? (model: string | undefined) => this.#edit(instructions, transcript, model, signal)
      : live ? (model: string | undefined) => this.#answerLive(request.allowTools ? 'structured' : 'text', instructions, transcript, model, signal, listener)
      : await this.#turnIn(folder, request, instructions, transcript, query, signal);
    const chosen = this.#choice.model;
    let { result, turn } = await run(chosen);
    const alias = chosen !== undefined && turn.rejectedModel === chosen ? await tool.aliasOf?.(chosen, query).catch(() => undefined) : undefined;
    signal.throwIfAborted();
    if (alias !== undefined) ({ result, turn } = await run(alias));
    const reply = {
      usage: { contextTokens: estimateTokens(instructions + transcript), outputTokens: turn.outputTokens, estimated: true as const },
      model: turn.model ?? this.#choice.model ?? tool.kind,
    };
    if (turn.refused) return { ...reply, content: [], stopReason: 'refusal', stopDetail: 'refusal' };
    const answer = Answer.safeParse(turn.answer).data;
    if (!answer || turn.failure !== undefined || result.outcome.kind !== 'exited' || result.outcome.code !== 0) throw await this.#explain(result, turn, query);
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

  async #turnIn(folder: string, request: ModelRequest, instructions: string, transcript: string, query: Query, signal: AbortSignal) {
    const tool = this.#tool;
    this.#effort ??= await this.#supportedEffort(query, folder);
    const write = (name: string, content: string | Buffer) => writeIn(folder, name, content);
    const lastImage = newestImage(request.messages);
    const image = lastImage && { ...lastImage, file: write(`screen.${lastImage.mediaType.slice('image/'.length)}`, Buffer.from(lastImage.data, 'base64')) };
    for (const [name, content] of Object.entries(tool.configFiles?.(instructions, SCHEMA) ?? {})) write(name, content);
    const form = tool.kind === 'claude-cli' && !request.allowTools ? 'text' : 'structured';
    const files = { form, instructionsFile: write('instructions.md', instructions), schemaFile: write('schema.json', SCHEMA), schema: SCHEMA } as const;
    const input = (image && tool.inputWithImage?.(transcript, image)) ?? transcript;
    return async (model: string | undefined) => {
      const args = tool.turnArgs({ ...files, image, model, effort: this.#effort });
      const result = await this.#runner.run(tool.program, args, { env: tool.isolate?.(folder) ?? {}, feed: (stdin) => void stdin.end(input), timeoutMs: TURN_TIMEOUT_MS, signal });
      signal.throwIfAborted();
      return { result, turn: tool.readTurn(result.stdout.bytes.toString(), result.stderr.bytes.toString(), form) };
    };
  }

  #editorKey(instructions: string): string {
    const { model, effort } = this.#choice;
    return JSON.stringify([this.#tool.account, model, effort, instructions]);
  }

  #editorSetUp(instructions: string, model: string | undefined) {
    const tool = this.#tool;
    return async (folder: string) => {
      this.#effort ??= await this.#supportedEffort(queryIn(tool, this.#runner, folder, new AbortController().signal), folder);
      const args = tool.turnArgs({ form: 'dictation', instructionsFile: writeIn(folder, 'instructions.md', instructions), schemaFile: '', schema: '', image: undefined, model, effort: this.#effort });
      // The CLI can sleep for the entire desktop cleanup deadline before retrying a 429.
      return { program: tool.program, args, env: { ...tool.isolate?.(folder), CLAUDE_CODE_MAX_RETRIES: '0' } };
    };
  }

  async #edit(instructions: string, text: string, model: string | undefined, signal: AbortSignal) {
    const ready = model === this.#choice.model ? takeEditor(this.#runner, this.#editorKey(instructions)) : undefined;
    const editor = await (ready ?? startEditor(this.#runner, this.#editorSetUp(instructions, model)));
    const result = await editor.edit(text, signal);
    signal.throwIfAborted();
    return { result, turn: this.#tool.readTurn(result.stdout.bytes.toString(), result.stderr.bytes.toString(), 'dictation') };
  }

  /** Each answer has a process of its own. The next one starts as soon as this one is there, so that it is ready before the caller has spoken. */
  async #answerLive(form: 'structured' | 'text', instructions: string, transcript: string, model: string | undefined, signal: AbortSignal, listener?: ModelListener) {
    const tool = this.#tool;
    const key = JSON.stringify([tool.account, model, this.#choice.effort, form, instructions]);
    const setUp = async (folder: string) => {
      this.#effort ??= await this.#supportedEffort(queryIn(tool, this.#runner, folder, new AbortController().signal), folder);
      const args = tool.turnArgs({ form, instructionsFile: writeIn(folder, 'instructions.md', instructions), schemaFile: '', schema: SCHEMA, image: undefined, model, effort: this.#effort, live: true });
      // Without this, the model service holds the text of a structured answer back until all of it is written.
      return { program: tool.program, args, env: { ...tool.isolate?.(folder), CLAUDE_CODE_ENABLE_FINE_GRAINED_TOOL_STREAMING: '1' } };
    };
    const editor = await (takeEditor(this.#runner, key, 'call') ?? startEditor(this.#runner, setUp));
    const result = await editor.edit(transcript, signal, listener?.onText && tool.liveText?.(form === 'structured', listener.onText));
    signal.throwIfAborted();
    const turn = tool.readTurn(result.stdout.bytes.toString(), result.stderr.bytes.toString(), form);
    if (turn.failure === undefined && turn.answer !== undefined) void prepareEditor(this.#runner, key, setUp, 'call').catch(() => {});
    return { result, turn };
  }

  async #supportedEffort(query: Query, folder: string): Promise<NativeEffort | undefined> {
    const { model, effort } = this.#choice;
    if (effort === undefined) return undefined;
    const recent = recentModels.get(this.#runner)?.get(this.#tool.kind);
    let models: ListedModel[];
    if (recent && recent.account === this.#tool.account && recent.until > Date.now() && recent.models.length) {
      models = recent.models;
    } else {
      models = await this.#tool.models(query, folder);
      rememberModels(this.#runner, this.#tool, models);
    }
    const chosen = models.filter(({ id }) => id === model || (model !== undefined && this.#tool.isAlias?.(model, id)));
    const candidates = chosen.length > 0 ? chosen : models;
    return candidates.length > 0 && candidates.every(({ efforts }) => efforts.includes(effort)) ? nativeEffort(effort) : undefined;
  }

  async #explain(result: CommandResult, { failure, signIn }: CliReply, query: Query): Promise<Error> {
    const { name, statusArgs, worksSignedOut } = this.#tool;
    const message = `${name} ${describeEnd(result)}${failure ? `: ${scrub(failure)}` : ''}`;
    if (failure && TOO_LONG.test(failure)) return new RequestRejected(message);
    if (worksSignedOut) return new Error(message);
    if (signIn === 'refused') return new AccessRefused('sign_in', `${message.replace(/\.?$/, '.')} Sign in again from Settings.`);
    if (this.#tool.isSignedIn(await query(statusArgs)) === false) {
      return new AccessRefused(this.#tool.account ? 'sign_in' : 'no_account', `${name} is not signed in: sign in from Settings, or run ${loginCommand(this.#tool)}`);
    }
    return signIn ? new AccessRefused('sign_in', `${message.replace(/\.?$/, '.')} Sign in again from Settings.`) : new Error(message);
  }
}
