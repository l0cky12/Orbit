import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';
import type { ApiKey } from './provider.js';
import { ModelName } from './selection.js';

const McpServerConfig = z.strictObject({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  safeTools: z.array(z.string()).default([]),
  timeoutMs: z.number().int().positive().default(60_000),
});
export type McpServerConfig = z.infer<typeof McpServerConfig>;

const KeyName = z
  .string()
  .regex(/^[A-Z][A-Z0-9_]*$/, 'must be the name of an environment variable or secret in capitals, not the key itself')
  .refine((name) => name !== 'DAEMON_TOKEN', 'must not be DAEMON_TOKEN, which names the token of the daemon');
const ApiBase = z
  .url({ protocol: /^https?$/ })
  .refine((text) => {
    const { username, password } = new URL(text);
    return username === '' && password === '' && !/[?#]/.test(text);
  }, 'must not contain credentials, a query or a fragment')
  .transform((text) => text.replace(/\/+$/, ''));
const compatible = { model: z.string().min(1), effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional() };
const hosted = <const Kind extends string>(kind: Kind, baseURL: string, apiKeyName: string) =>
  z.strictObject({ kind: z.literal(kind), ...compatible, baseURL: ApiBase.default(baseURL), apiKeyName: KeyName.default(apiKeyName) });
const subscription = { model: ModelName.optional(), effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional() };

const ConfigFile = z.strictObject({
  workspace: z.string().optional(),
  port: z.number().int().min(0).max(65_535).default(7717),
  provider: z
    .discriminatedUnion('kind', [
      z.strictObject({
        kind: z.literal('anthropic'),
        model: z.string().default('claude-opus-5-6'),
        effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
        baseURL: z.url().optional(),
      }),
      hosted('openai', 'https://api.openai.com/v1', 'OPENAI_API_KEY'),
      hosted('xai', 'https://api.x.ai/v1', 'XAI_API_KEY'),
      hosted('openrouter', 'https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY'),
      z.strictObject({ kind: z.literal('ollama'), ...compatible, baseURL: ApiBase.default('http://127.0.0.1:11434/v1'), apiKeyName: KeyName.optional() }),
      z.strictObject({ kind: z.literal('openai-compatible'), ...compatible, baseURL: ApiBase, apiKeyName: KeyName.optional() }),
      z.strictObject({
        kind: z.literal('gemini'),
        model: z.string().min(1),
        baseURL: ApiBase.default('https://generativelanguage.googleapis.com/v1beta'),
        apiKeyName: KeyName.default('GEMINI_API_KEY'),
      }),
      z.strictObject({ kind: z.literal('claude-cli'), ...subscription }),
      z.strictObject({ kind: z.literal('codex-cli'), ...subscription }),
      z.strictObject({ kind: z.literal('fake') }),
    ])
    .default({ kind: 'anthropic', model: 'claude-opus-5-6', effort: 'medium' }),
  maxModelCallsPerTurn: z.number().int().positive().default(50),
  compactAtTokens: z.number().int().positive().default(150_000),
  memoryTokenBudget: z.number().int().positive().default(8_000),
  commandTimeoutMs: z.number().int().positive().default(60_000),
  outputLimitBytes: z.number().int().positive().default(32_768),
  mcpServers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/), McpServerConfig).default({}),
});

export type Config = Omit<z.infer<typeof ConfigFile>, 'workspace'> & { home: string; workspace: string };

export const defaultHome = () => resolve(process.env.AGENTD_HOME ?? join(homedir(), '.agentd'));

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read ${path}: ${error instanceof SyntaxError ? 'it is not valid JSON' : String(error)}`);
  }
}

export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith('../') && !isAbsolute(rel));
}

export function loadConfig(home: string): Config {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  const path = join(home, 'config.json');
  const { workspace, ...file } = ConfigFile.parse(existsSync(path) ? readJson(path) : {});
  const directory = resolve(home, workspace ?? 'workspace');
  mkdirSync(directory, { recursive: true });
  const config = { ...file, home: realpathSync(home), workspace: realpathSync(directory) };
  if (isInside(config.workspace, config.home)) throw new Error(`the workspace ${config.workspace} must not contain the daemon home ${config.home}`);
  if (isInside(join(config.home, 'cli'), config.workspace)) throw new Error(`the workspace ${config.workspace} must not be in ${join(config.home, 'cli')}, which agentd empties when it starts`);
  return config;
}

function assertPrivate(path: string) {
  if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${path} is readable by other users; run: chmod 600 ${path}`);
}

export const CONNECTORS_KEY = 'mcp-connectors';

export function readSecretsFile(home: string): Record<string, unknown> {
  const path = join(home, 'secrets.json');
  if (!existsSync(path)) return {};
  assertPrivate(path);
  return z.record(z.string(), z.unknown()).parse(readJson(path));
}

export function writeSecretsFile(home: string, content: Record<string, unknown>) {
  const path = join(home, 'secrets.json');
  const target = existsSync(path) ? realpathSync(path) : path;
  const draft = `${target}.${randomBytes(6).toString('hex')}.tmp`;
  writeFileSync(draft, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600, flag: 'wx', flush: true });
  renameSync(draft, target);
}

export function loadSecrets(home: string): Record<string, string> {
  const { [CONNECTORS_KEY]: _, ...named } = readSecretsFile(home);
  return z.record(z.string().regex(/^[A-Za-z0-9_]+$/), z.string()).parse(named);
}

export function findApiKey(provider: Config['provider'], secrets: Record<string, string>): ApiKey | undefined {
  if (!('apiKeyName' in provider) || provider.apiKeyName === undefined) return undefined;
  const name = provider.apiKeyName;
  return { name, value: process.env[name]?.trim() || secrets[name]?.trim() || undefined };
}

export function loadOrCreateToken(home: string): string {
  const path = join(home, 'token');
  if (!existsSync(path)) writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  assertPrivate(path);
  return readFileSync(path, 'utf8').trim();
}

const Endpoint = z.object({ url: z.url() });

export function writeEndpoint(home: string, url: string) {
  const path = join(home, 'endpoint.json');
  writeFileSync(path, JSON.stringify({ url }), { mode: 0o600 });
  chmodSync(path, 0o600);
}

export const readEndpoint = (home: string) => Endpoint.parse(readJson(join(home, 'endpoint.json'))).url;
