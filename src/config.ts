import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { isAbsolute, join, relative, resolve } from 'node:path';
import { z } from 'zod';

const McpServerConfig = z.strictObject({
  command: z.string().min(1),
  args: z.array(z.string()).default([]),
  env: z.record(z.string(), z.string()).default({}),
  safeTools: z.array(z.string()).default([]),
  timeoutMs: z.number().int().positive().default(60_000),
});
export type McpServerConfig = z.infer<typeof McpServerConfig>;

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
  return config;
}

function assertPrivate(path: string) {
  if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${path} is readable by other users; run: chmod 600 ${path}`);
}

export function loadSecrets(home: string): Record<string, string> {
  const path = join(home, 'secrets.json');
  if (!existsSync(path)) return {};
  assertPrivate(path);
  return z.record(z.string().regex(/^[A-Za-z0-9_]+$/), z.string()).parse(readJson(path));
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
