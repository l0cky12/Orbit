import { homedir } from 'node:os';
import { join } from 'node:path';
import { z } from 'zod';
import type { CliTool } from './cli-provider.js';
import { parseJson } from './provider.js';
import { agentsFolder, claudeFolder, installedSkills, openCodeFolder } from './skills/installed-skills.js';

const AGENT = 'skydocked';
/** Without it, each command leaves a server of its own running. */
const STANDALONE = '--standalone';

const Accounts = z.array(z.unknown());
const Event = z.object({
  type: z.string(),
  part: z.object({ text: z.string().optional(), tokens: z.object({ output: z.number() }).optional() }).optional(),
  error: z.object({ message: z.string().optional() }).optional(),
});

export const withoutFence = (text: string) => /^\s*```(?:json)?\s*([\s\S]*?)\s*```\s*$/.exec(text)?.[1] ?? text;

export const openCodeCli: CliTool = {
  kind: 'opencode-cli',
  name: 'OpenCode',
  program: 'opencode',
  package: '@opencode/cli@2',
  skills: installedSkills('OpenCode', openCodeFolder, agentsFolder, claudeFolder),
  versionProblem({ stdout }) {
    const version = /\d+\.\d+\.\d+\S*/.exec(stdout.bytes.toString())?.[0];
    if (version === undefined) return 'it did not report its version, and agentd needs OpenCode 2';
    return Number.parseInt(version, 10) === 2 ? null : `this is version ${version.slice(0, 40)}, and agentd needs OpenCode 2. Remove this version, then install OpenCode 2`;
  },
  isolate: (folder) => ({
    ...{ HOME: folder, OPENCODE_CONFIG_DIR: folder, XDG_CONFIG_HOME: join(folder, '.config'), XDG_STATE_HOME: join(folder, '.state') },
    ...{ XDG_DATA_HOME: process.env.XDG_DATA_HOME ?? join(homedir(), '.local/share'), XDG_CACHE_HOME: process.env.XDG_CACHE_HOME ?? join(homedir(), '.cache') },
    ...{ OPENCODE_DISABLE_PROJECT_CONFIG: '1', OPENCODE_DISABLE_CLAUDE_CODE: '1' },
  }),
  statusArgs: [STANDALONE, 'auth', 'list', '--format', 'json'],
  isSignedIn({ stdout }) {
    const accounts = Accounts.safeParse(parseJson(stdout.bytes.toString())).data;
    return accounts ? accounts.length > 0 : null;
  },
  worksSignedOut: true,
  login: { args: { device: [STANDALONE, 'auth', 'login', 'opencode', '--method', 'device'] }, domains: ['opencode.ai'], acceptsCode: false },
  async models(query) {
    const { stdout } = await query([STANDALONE, 'models']);
    const ids = stdout.bytes.toString().match(/^[\w.-]+\/\S+$/gm) ?? [];
    return ids.map((id) => ({ id, name: id, efforts: [], defaultEffort: null }));
  },
  configFiles: (instructions, schema) => ({
    'opencode.json': JSON.stringify({
      agents: {
        [AGENT]: {
          mode: 'primary',
          system: `${instructions}\n\nReply with one JSON object and no other text. It must match this JSON schema:\n${schema}`,
          permissions: [{ action: '*', resource: '*', effect: 'deny' }],
        },
      },
    }),
  }),
  turnArgs: ({ image, model }) => [
    ...['run', STANDALONE, '--archived', '--title', AGENT, '--agent', AGENT, '--format', 'json'],
    ...(model === undefined ? [] : ['-m', model]),
    ...(image ? ['--file', image.file] : []),
  ],
  readTurn(stdout) {
    const events = stdout.split('\n').flatMap((line) => Event.safeParse(parseJson(line)).data ?? []);
    const text = events.flatMap(({ type, part }) => (type === 'text' && part?.text ? [part.text] : [])).join('');
    const failed = events.find(({ type }) => type === 'error');
    const usedTool = events.some(({ type }) => type === 'tool_use');
    return {
      answer: parseJson(withoutFence(text)),
      failure: usedTool ? 'it used its own tool, which agentd does not allow' : failed && (failed.error?.message ?? 'no reason given'),
      outputTokens: events.reduce((sum, { part }) => sum + (part?.tokens?.output ?? 0), 0),
    };
  },
};
