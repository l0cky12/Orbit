import { z } from 'zod';
import type { CliTool } from './cli-provider.js';
import { parseJson } from './provider.js';
import { EFFORTS } from './selection.js';

const Status = z.object({ loggedIn: z.boolean() });
const Result = z.object({
  is_error: z.boolean(),
  result: z.string().optional(),
  structured_output: z.unknown().optional(),
  stop_reason: z.string().nullish(),
  usage: z.object({ output_tokens: z.number() }),
  modelUsage: z.record(z.string(), z.unknown()).default({}),
});

export const claudeCli: CliTool = {
  kind: 'claude-cli',
  name: 'Claude Code',
  program: 'claude',
  statusArgs: ['auth', 'status'],
  isSignedIn: ({ stdout }) => Status.safeParse(parseJson(stdout.bytes.toString())).data?.loggedIn ?? null,
  login: { args: { browser: ['auth', 'login'] }, domains: ['claude.ai', 'claude.com', 'anthropic.com'], acceptsCode: true },
  models: async () =>
    ['Fable', 'Opus', 'Sonnet', 'Haiku'].map((name) => ({ id: name.toLowerCase(), name, efforts: [...EFFORTS], defaultEffort: null })),
  turnArgs: ({ instructionsFile, schema, model, effort }) => [
    ...['-p', '--output-format', 'json', '--json-schema', schema, '--system-prompt-file', instructionsFile],
    ...['--tools', '', '--safe-mode', '--strict-mcp-config', '--disable-slash-commands', '--no-session-persistence'],
    ...(model === undefined ? [] : ['--model', model]),
    ...(effort === undefined ? [] : ['--effort', effort]),
  ],
  readTurn(stdout) {
    const { data } = Result.safeParse(parseJson(stdout));
    if (!data) return { answer: undefined, outputTokens: 0 };
    return {
      answer: data.structured_output,
      failure: data.is_error ? (data.result ?? 'no reason given') : undefined,
      refused: data.stop_reason === 'refusal',
      outputTokens: data.usage.output_tokens,
      model: Object.keys(data.modelUsage)[0],
    };
  },
};
