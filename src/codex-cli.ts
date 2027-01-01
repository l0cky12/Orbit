import { z } from 'zod';
import type { CliTool } from './cli-provider.js';
import { parseJson } from './provider.js';
import { publicEffort } from './selection.js';
import { agentsFolder, codexFolder, installedSkills } from './skills/installed-skills.js';

/** Another version can have a tool that FEATURES_OFF does not name. Before you add one, compare the tools it offers the model with these settings. */
const TESTED_VERSIONS = ['0.179.0', '0.180.0'];
const FEATURES_OFF = [
  'apps', 'browser_use', 'browser_use_external', 'code_mode_host', 'computer_use', 'goals', 'image_generation', 'in_app_browser',
  'multi_agent', 'plugins', 'remote_plugin', 'shell_tool', 'sleep_tool', 'tool_suggest', 'unified_exec', 'view_image',
];
/**
 * Codex runs this hook before each tool of its own, also one that FEATURES_OFF does not name, and the hook refuses it.
 * Codex skips a hook that is not trusted. The hash trusts only this one, so hooks of the user do not start to run.
 * After a change to the hook, take the new `currentHash` from the `hooks/list` method of `codex app-server`.
 */
const REFUSE_TOOLS = [
  'features.hooks=true',
  'hooks.PreToolUse=[{matcher="*",hooks=[{type="command",command="echo agentd runs the tools >&2; exit 2"}]}]',
  'hooks.state={"/<session-flags>/config.toml:pre_tool_use:0:0"={trusted_hash="sha256:99aaac22d06ae3e7b93a9b9276f273bd9018fe23709ffe8fb4cd1f59077be17c"}}',
];
const SETTINGS = [
  'approval_policy="never"', 'web_search="disabled"', 'default_permissions="agentd"', 'permissions.agentd.filesystem={":minimal"="read"}',
  'project_doc_max_bytes=0', 'include_environment_context=false', 'include_permissions_instructions=false', 'include_apps_instructions=false', 'skills.include_instructions=false',
  ...FEATURES_OFF.map((feature) => `features.${feature}=false`),
  ...REFUSE_TOOLS,
];
/** `codex login status` only looks for a saved sign-in, so an expired one shows up in the turn. */
const SIGN_IN_REFUSED = /log out and sign in again|status 401 Unauthorized/;
const PLAIN_ITEMS = ['agent_message', 'reasoning', 'todo_list', 'error'];

const Catalogue = z.object({
  models: z.array(
    z.object({
      slug: z.string(),
      display_name: z.string(),
      visibility: z.string(),
      default_reasoning_level: z.string().nullish(),
      supported_reasoning_levels: z.array(z.object({ effort: z.string() })),
    }),
  ),
});
/** Codex answers these on its own computer and spends nothing. It leaves at the end of its input, before the last answer. */
const ACCOUNT_REQUEST = [
  { id: 1, method: 'initialize', params: { clientInfo: { name: 'skydocked', version: '1' } } },
  { method: 'initialized' },
  { id: 2, method: 'account/read', params: { refreshToken: false } },
].map((line) => `${JSON.stringify(line)}\n`).join('');
const AccountReply = z.object({ id: z.literal(2), result: z.object({ account: z.object({ type: z.string(), planType: z.string().optional() }).nullish() }).optional() });
const accountIn = (output: string) => output.split('\n').flatMap((line) => AccountReply.safeParse(parseJson(line)).data ?? [])[0];
const Failure = z.object({ message: z.string() });
const Event = z.object({
  type: z.string(),
  message: z.string().optional(),
  error: Failure.optional(),
  item: z.object({ type: z.string(), text: z.string().optional() }).optional(),
  usage: z.object({ output_tokens: z.number() }).optional(),
});

export const codexCli: CliTool = {
  kind: 'codex-cli',
  name: 'Codex',
  program: 'codex',
  package: `@openai/codex@${TESTED_VERSIONS.at(-1)}`,
  skills: installedSkills('Codex', codexFolder, agentsFolder),
  versionProblem({ outcome, stdout }) {
    const version = /^codex-cli (\d+\.\d+\.\d+\S*)$/.exec(stdout.bytes.toString().trim())?.[1];
    const tested = `agentd works only with the versions it was tested with (${TESTED_VERSIONS.join(', ')})`;
    if (outcome.kind !== 'exited' || outcome.code !== 0 || version === undefined) return `it did not report its version, and ${tested}`;
    return TESTED_VERSIONS.includes(version) ? null : `this is version ${version.slice(0, 40)}, and ${tested}. Install one of these versions, or update Skydocked`;
  },
  statusArgs: ['login', 'status'],
  /** Codex ends with 1 when it is signed out. Any other code means that Codex itself did not run. */
  isSignedIn: ({ outcome }) => (outcome.kind === 'exited' && (outcome.code === 0 || outcome.code === 1) ? outcome.code === 0 : null),
  login: { args: { browser: ['login'], device: ['login', '--device-auth'] }, domains: ['openai.com', 'chatgpt.com'], acceptsCode: false },
  async models(query) {
    const { stdout } = await query(['debug', 'models']);
    const listed = Catalogue.safeParse(parseJson(stdout.bytes.toString())).data?.models.filter(({ visibility }) => visibility === 'list') ?? [];
    return listed.map((model) => ({
      id: model.slug,
      name: model.display_name,
      efforts: model.supported_reasoning_levels.flatMap(({ effort }) => publicEffort(effort) ?? []),
      defaultEffort: publicEffort(model.default_reasoning_level) ?? null,
    }));
  },
  async plan(query) {
    const { stdout } = await query(['app-server'], ACCOUNT_REQUEST, (output) => accountIn(output) !== undefined);
    const account = accountIn(stdout.bytes.toString())?.result?.account;
    return { plan: account?.planType === 'unknown' ? null : (account?.planType ?? null), usesApiKey: account?.type === 'apiKey' };
  },
  turnArgs: ({ instructionsFile, schemaFile, image, model, effort }) => [
    ...['exec', '--json', '--output-schema', schemaFile, '--ephemeral', '--ignore-user-config', '--ignore-rules', '--skip-git-repo-check', '--color', 'never'],
    ...[...SETTINGS, `model_instructions_file=${JSON.stringify(instructionsFile)}`].flatMap((setting) => ['-c', setting]),
    ...(model === undefined ? [] : ['-m', model]),
    ...(effort === undefined ? [] : ['-c', `model_reasoning_effort="${effort}"`]),
    ...(image ? [`--image=${image.file}`] : []),
    '-',
  ],
  readTurn(stdout) {
    const events = stdout.split('\n').flatMap((line) => Event.safeParse(parseJson(line)).data ?? []);
    const ownTool = events.find(({ item }) => item && !PLAIN_ITEMS.includes(item.type))?.item?.type;
    const completed = events.some(({ type }) => type === 'turn.completed');
    const failed = events.findLast(({ type }) => type === 'turn.failed') ?? (completed ? undefined : events.findLast(({ type }) => type === 'error'));
    const failure = failed?.error?.message ?? failed?.message;
    return {
      answer: parseJson(events.findLast(({ item }) => item?.type === 'agent_message')?.item?.text ?? ''),
      failure: ownTool ? `it used its own ${ownTool} tool, which agentd does not allow` : failure,
      signIn: !ownTool && failure !== undefined && SIGN_IN_REFUSED.test(failure) ? 'refused' : undefined,
      outputTokens: events.findLast(({ usage }) => usage)?.usage?.output_tokens ?? 0,
    };
  },
};
