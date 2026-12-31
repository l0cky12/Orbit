import { readFile } from 'node:fs/promises';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { CliTool } from './cli-provider.js';
import { parseJson } from './provider.js';
import { publicEffort, publicEfforts } from './selection.js';
import { agentsFolder, claudeFolder, grokFolder, installedSkills } from './skills/installed-skills.js';

/** Grok gives the model every tool when it finds nothing to allow, so this allows one harmless tool and then takes it away. */
const NO_TOOLS = ['--tools', 'todo_write', '--disallowed-tools', 'todo_write,search_tool,use_tool', '--max-turns', '1', '--permission-mode', 'dontAsk'];
const DENIED = ['Bash', 'Read', 'Edit', 'Write', 'Grep', 'MCPTool', 'WebFetch', 'WebSearch'].flatMap((tool) => ['--deny', tool]);
const TOOLS_ARE_ON = /names no tool/;
const FOREIGN_SETTINGS = ['CLAUDE', 'CURSOR'].flatMap((app) => ['AGENTS', 'HOOKS', 'MCPS', 'RULES', 'SKILLS'].map((kind) => [`GROK_${app}_${kind}_ENABLED`, 'false']));

const ModelsCache = z.object({
  models: z.record(
    z.string(),
    z.object({
      info: z.object({
        name: z.string().optional(),
        hidden: z.boolean().optional(),
        reasoning_effort: z.string().nullish(),
        reasoning_efforts: z.array(z.object({ value: z.string() })).nullish(),
      }),
    }),
  ),
});
const Result = z.object({
  type: z.string().optional(),
  message: z.string().optional(),
  text: z.string().optional(),
  structuredOutput: z.unknown().optional(),
  is_error: z.boolean().optional(),
  stopReason: z.string().optional(),
  usage: z.object({ output_tokens: z.number() }).optional(),
  modelUsage: z.record(z.string(), z.unknown()).default({}),
});

/** Grok prints no plan, and only its agent protocol tells it. This sends no message to a model. */
const BILLING_REQUEST = [
  { jsonrpc: '2.0', id: 1, method: 'initialize', params: { protocolVersion: 1, clientCapabilities: {} } },
  { jsonrpc: '2.0', id: 2, method: '_x.ai/billing', params: {} },
].map((line) => `${JSON.stringify(line)}\n`).join('');
const BillingReply = z.object({ id: z.literal(2), result: z.object({ subscription_tier: z.string().nullish() }).optional() });
const billingIn = (output: string) => output.split('\n').flatMap((line) => BillingReply.safeParse(parseJson(line)).data ?? [])[0];

const signedIn = (answer: string) => (/^You are logged in/m.test(answer) ? true : /not authenticated/i.test(answer) ? false : null);

export const grokCli: CliTool = {
  kind: 'grok-cli',
  name: 'Grok',
  program: 'grok',
  package: '@xai-official/grok',
  skills: installedSkills('Grok', grokFolder, agentsFolder, claudeFolder),
  isolate: (folder) => ({
    ...{ HOME: folder, GROK_HOME: folder, GROK_AUTH_PATH: join(process.env.GROK_HOME ?? join(homedir(), '.grok'), 'auth.json') },
    ...{ GROK_TURN_SUMMARY: 'false', GROK_DISABLE_AUTOUPDATER: '1', ...Object.fromEntries(FOREIGN_SETTINGS) },
  }),
  statusArgs: ['models'],
  isSignedIn: ({ stdout }) => signedIn(stdout.bytes.toString()),
  login: { args: { device: ['login', '--device-auth'] }, domains: ['x.ai', 'grok.com'], acceptsCode: false },
  async models(query, folder) {
    const answer = (await query(['models'])).stdout.bytes.toString();
    if (signedIn(answer) !== true) return [];
    const cache = await readFile(join(folder, 'models_cache.json'), 'utf8').catch(() => '');
    const known = ModelsCache.safeParse(parseJson(cache)).data?.models ?? {};
    return [...answer.matchAll(/^\s*[*-] (\S+)/gm)].flatMap(([, id = '']) => {
      const info = known[id]?.info;
      if (info?.hidden) return [];
      const efforts = publicEfforts(info?.reasoning_efforts?.map(({ value }) => value) ?? []);
      return [{ id, name: info?.name ?? id, efforts, defaultEffort: publicEffort(info?.reasoning_effort) ?? null }];
    });
  },
  async plan(query) {
    const { stdout } = await query(['agent', 'stdio'], BILLING_REQUEST, (output) => billingIn(output) !== undefined);
    return { plan: billingIn(stdout.bytes.toString())?.result?.subscription_tier ?? null, usesApiKey: false };
  },
  turnArgs({ instructionsFile, schema, image, model, effort }) {
    if (image) {
      throw new Error('Grok cannot take an image: Grok accepts one only on its command line, which other programs on this computer can read. Choose a model of another provider for this conversation');
    }
    return [
      ...['-p', '--output-format', 'json', '--json-schema', schema, '--system-prompt-file', instructionsFile],
      ...[...NO_TOOLS, ...DENIED],
      ...(model === undefined ? [] : ['-m', model]),
      ...(effort === undefined ? [] : ['--effort', effort]),
    ];
  },
  readTurn(stdout, stderr) {
    const data = Result.safeParse(parseJson(stdout)).data;
    const failed = data?.type === 'error' || data?.is_error === true;
    const failure = failed ? (data.message ?? data.text ?? 'no reason given') : undefined;
    return {
      answer: data?.structuredOutput ?? parseJson(data?.text ?? ''),
      failure: TOOLS_ARE_ON.test(stderr) ? 'this version kept its own tools on, which agentd does not allow' : failure,
      signIn: failure?.startsWith('Not signed in') ? 'missing' : undefined,
      refused: data?.stopReason === 'refusal',
      outputTokens: data?.usage?.output_tokens ?? 0,
      model: Object.keys(data?.modelUsage ?? {})[0],
    };
  },
};
