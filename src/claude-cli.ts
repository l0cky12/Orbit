import { z } from 'zod';
import { imageToWire } from './anthropic.js';
import type { CliTool, Query } from './cli-provider.js';
import { parseJson } from './provider.js';
import { EFFORTS, publicEfforts, type ListedModel } from './selection.js';
import { claudeFolder, installedSkills } from './skills/installed-skills.js';

const Status = z.object({ loggedIn: z.boolean() });
const Result = z.object({
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  stop_reason: z.string().nullish(),
  api_error_type: z.string().nullish(),
  api_error: z.string().nullish(),
  usage: z.object({ output_tokens: z.number() }),
  modelUsage: z.record(z.string(), z.unknown()).default({}),
});

const ListedByClaude = z.object({ value: z.string(), resolvedModel: z.string().optional(), displayName: z.string(), supportedEffortLevels: z.array(z.string()).default([]) });
const Account = z.object({ subscriptionType: z.string().optional(), apiKeySource: z.string().optional() });
const Initialized = z.object({ type: z.literal('control_response'), response: z.object({ response: z.object({ models: z.array(ListedByClaude).min(1), account: Account.optional().catch(undefined) }) }) });

const FAMILIES = ['Fable', 'Opus', 'Sonnet', 'Haiku'].map((name): ListedModel => ({ id: name.toLowerCase(), name, efforts: [...EFFORTS], defaultEffort: null }));
const STREAMED = ['-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose'];
/** Gives the parts of an answer while the model writes them. */
const LIVE = [...STREAMED, '--include-partial-messages'];
const ISOLATED = ['--tools', '', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'];
const INITIALIZE = `${JSON.stringify({ type: 'control_request', request_id: 'models', request: { subtype: 'initialize' } })}\n`;
const REJECTED_MODEL = /^There's an issue with the selected model \((.+?)\)\./;

/** `claude auth status` says `loggedIn` until a request finds out that the sign-in expired. Claude Code then empties it, and an expired sign-in has no error type. */
function signInTrouble({ is_error, api_error_type, api_error, result = '' }: z.infer<typeof Result>) {
  if (!is_error) return undefined;
  if (api_error_type === 'authentication_error' || result.startsWith('Failed to authenticate')) return 'refused';
  return api_error === 'no_credential' ? 'missing' : undefined;
}

const isAlias = (saved: string, id: string) => id.includes(`claude-${saved}-`);

function versionedName(id: string): string | undefined {
  const [, family, major, minor] = /claude-([a-z]+)-(\d+)(?:-(\d{1,2}))?(?!\d)/.exec(id) ?? [];
  return family && `${family.charAt(0).toUpperCase()}${family.slice(1)} ${major}${minor === undefined ? '' : `.${minor}`}`;
}

/** Claude Code answers this request before any turn, so it uses no part of the subscription. */
async function initialized(query: Query) {
  const { stdout } = await query([...STREAMED, ...ISOLATED], INITIALIZE);
  return stdout.bytes.toString().split('\n').flatMap((line) => Initialized.safeParse(parseJson(line)).data?.response.response ?? []);
}

const listedByClaude = async (query: Query) => (await initialized(query)).flatMap(({ models }) => models);

async function listModels(query: Query): Promise<ListedModel[]> {
  const listed = await listedByClaude(query);
  const defaultLast = [...listed.filter(({ value }) => value !== 'default'), ...listed.filter(({ value }) => value === 'default')];
  const models = new Map<string, ListedModel>();
  for (const { value, resolvedModel: id = value, displayName, supportedEffortLevels } of defaultLast) {
    if (!models.has(id)) models.set(id, { id, name: versionedName(id) ?? displayName, efforts: publicEfforts(supportedEffortLevels), defaultEffort: null });
  }
  return [...models.values()];
}

const Part = z.object({
  type: z.literal('stream_event'),
  event: z.discriminatedUnion('type', [
    z.object({ type: z.literal('content_block_start'), content_block: z.object({ type: z.string() }) }),
    z.object({ type: z.literal('content_block_delta'), delta: z.object({ text: z.string().optional(), partial_json: z.string().optional() }) }),
  ]),
});
const SPOKEN_PART = /^\s*\{\s*"text"\s*:\s*"((?:[^"\\]|\\(?:[^u]|u[\da-fA-F]{4}))*)/;

/**
 * Reads the text of an answer out of the lines of Claude Code while the model writes them. A structured answer is JSON,
 * so its text counts only when it comes first. After a second try at the answer, only the finished reply counts.
 */
function liveText(isStructured: boolean, onText: (delta: string) => void): (line: string) => void {
  let answers = 0;
  let json = '';
  let given = 0;
  return (line) => {
    const event = Part.safeParse(parseJson(line)).data?.event;
    if (event?.type === 'content_block_start' && event.content_block.type === 'tool_use') answers++;
    if (event?.type !== 'content_block_delta') return;
    const { text, partial_json: part } = event.delta;
    if (!isStructured) return void (text && onText(text));
    if (!part || answers > 1) return;
    json += part;
    const written = SPOKEN_PART.exec(json)?.[1];
    // Half of an emoji waits for the other half.
    const whole = written === undefined ? '' : (parseJson(`"${written}"`) as string | undefined)?.replace(/[\uD800-\uDBFF]$/, '') ?? '';
    if (whole.length <= given) return;
    onText(whole.slice(given));
    given = whole.length;
  };
}

export const claudeCli: CliTool = {
  kind: 'claude-cli',
  name: 'Claude Code',
  program: 'claude',
  package: '@anthropic-ai/claude-code',
  skills: installedSkills('Claude Code', claudeFolder),
  statusArgs: ['auth', 'status'],
  isSignedIn: ({ stdout }) => Status.safeParse(parseJson(stdout.bytes.toString())).data?.loggedIn ?? null,
  login: { args: { browser: ['auth', 'login'] }, domains: ['claude.ai', 'claude.com', 'anthropic.com'], acceptsCode: true },
  async models(query) {
    const models = await listModels(query).catch(() => []);
    return models.length > 0 ? models : FAMILIES;
  },
  /** An API key wins over the subscription in Claude Code, and then the plan pays for nothing. */
  async plan(query) {
    const account = (await initialized(query)).find((reply) => reply.account)?.account;
    const usesApiKey = account?.apiKeySource !== undefined && account.apiKeySource !== 'none' && account.apiKeySource !== 'oauth';
    return { plan: usesApiKey ? null : (account?.subscriptionType ?? null), usesApiKey };
  },
  isAlias,
  async aliasOf(id, query) {
    const listed = await listedByClaude(query);
    return listed.find(({ value, resolvedModel }) => value !== 'default' && resolvedModel === id && isAlias(value, id))?.value;
  },
  turnArgs: ({ instructionsFile, image, schema, model, effort, form, live }) => [
    ...(live ? LIVE : image || form === 'dictation' ? STREAMED : ['-p', '--output-format', 'json']),
    ...(form === 'structured' ? ['--json-schema', schema] : []),
    '--system-prompt-file', instructionsFile,
    ...ISOLATED,
    ...(model === undefined ? [] : ['--model', model]),
    ...(effort === undefined ? [] : ['--effort', effort]),
  ],
  liveText,
  inputWithImage: (transcript, image) =>
    `${JSON.stringify({ type: 'user', message: { role: 'user', content: [imageToWire(image), { type: 'text', text: transcript }] } })}\n`,
  readTurn(stdout, _stderr, form) {
    const data = stdout.split('\n').flatMap((line) => Result.safeParse(parseJson(line)).data ?? []).at(-1);
    if (!data) return { answer: undefined, outputTokens: 0 };
    if (form === 'dictation' && data.api_error_type === 'rate_limit_error') throw new Error('Claude is rate limited. Try again later or choose another cleanup model.');
    if (form !== 'structured' && !data.is_error && data.stop_reason !== 'end_turn' && data.stop_reason !== 'refusal') throw new Error(form === 'dictation' ? 'the cleaned text was cut off' : 'the answer was cut off');
    return {
      answer: form === 'structured' ? data.structured_output : { text: data.result, tool_calls: [] },
      failure: data.is_error ? (data.result ?? 'no reason given') : undefined,
      refused: data.stop_reason === 'refusal',
      signIn: signInTrouble(data),
      rejectedModel: data.is_error && data.api_error_type === 'not_found_error' ? REJECTED_MODEL.exec(data.result ?? '')?.[1] : undefined,
      outputTokens: data.usage.output_tokens,
      model: Object.keys(data.modelUsage)[0],
    };
  },
};
