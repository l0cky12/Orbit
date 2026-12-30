import { randomBytes } from 'node:crypto';
import { chmodSync, existsSync, mkdirSync, readFileSync, realpathSync, renameSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { z } from 'zod';
import { BoxImage, BoxSource } from './boxes/byo-image.js';
import { ModelName } from './selection.js';
import { windowsPrivateStorage } from './windows-storage.js';

export const CatalogRepository = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9-]{0,38}\/(?!\.{1,2}$)[a-zA-Z0-9_.-]{1,100}$/);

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
const LOOPBACK_HOSTS = ['localhost', '127.0.0.1', '[::1]'];
const ApiBase = z
  .url({ protocol: /^https?$/, abort: true })
  .refine((text) => {
    const { protocol, hostname } = new URL(text);
    return protocol === 'https:' || LOOPBACK_HOSTS.includes(hostname);
  }, 'must use https, because http is only for a server on this computer (localhost, 127.0.0.1 or [::1])')
  .refine((text) => {
    const { username, password } = new URL(text);
    return username === '' && password === '' && !/[?#]/.test(text);
  }, 'must not contain credentials, a query or a fragment')
  .transform((text) => text.replace(/\/+$/, ''));
const subscription = { model: ModelName.optional(), effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).optional() };

function realProviders<Model extends z.ZodType, Address extends z.ZodType>(model: Model, address: Address) {
  const compatible = { model, effort: z.enum(['none', 'minimal', 'low', 'medium', 'high', 'xhigh', 'max']).optional() };
  const hosted = <const Kind extends string>(kind: Kind, baseURL: string, apiKeyName: string) =>
    z.strictObject({ kind: z.literal(kind), ...compatible, baseURL: ApiBase.default(baseURL), apiKeyName: KeyName.default(apiKeyName) });
  return [
    z.strictObject({
      kind: z.literal('anthropic'),
      model: z.string().default('claude-opus-5-6'),
      effort: z.enum(['low', 'medium', 'high', 'xhigh', 'max']).default('medium'),
      baseURL: ApiBase.optional(),
    }),
    hosted('openai', 'https://api.openai.com/v1', 'OPENAI_API_KEY'),
    hosted('xai', 'https://api.x.ai/v1', 'XAI_API_KEY'),
    hosted('openrouter', 'https://openrouter.ai/api/v1', 'OPENROUTER_API_KEY'),
    z.strictObject({ kind: z.literal('ollama'), ...compatible, baseURL: ApiBase.default('http://127.0.0.1:11434/v1'), apiKeyName: KeyName.optional() }),
    z.strictObject({ kind: z.literal('openai-compatible'), ...compatible, baseURL: address, apiKeyName: KeyName.optional() }),
    z.strictObject({
      kind: z.literal('gemini'),
      model,
      baseURL: ApiBase.default('https://generativelanguage.googleapis.com/v1beta'),
      apiKeyName: KeyName.default('GEMINI_API_KEY'),
    }),
    z.strictObject({ kind: z.literal('claude-cli'), ...subscription }),
    z.strictObject({ kind: z.literal('codex-cli'), ...subscription }),
    z.strictObject({ kind: z.literal('grok-cli'), ...subscription }),
    z.strictObject({ kind: z.literal('opencode-cli'), ...subscription }),
  ] as const;
}

const Model = z.string().min(1);
const SelectableProvider = z.discriminatedUnion('kind', realProviders(Model.optional(), ApiBase.optional()));

/** Node runs a longer timer at once. */
const LONGEST_TIMER_MS = 2_147_483_647;

const ConfigFile = z.strictObject({
  workspace: z.string().optional(),
  port: z.number().int().min(0).max(65_535).default(7717),
  provider: z
    .discriminatedUnion('kind', [...realProviders(Model, ApiBase), z.strictObject({ kind: z.literal('fake') })])
    .default({ kind: 'anthropic', model: 'claude-opus-5-6', effort: 'medium' }),
  providers: z.array(SelectableProvider).default([]),
  approvalReviewer: z.strictObject({ provider: z.string().min(1), model: ModelName }).optional(),
  chatConcurrency: z.number().int().min(1).max(32).default(3),
  chatProviderLimits: z.record(z.string(), z.number().int().min(1).max(32)).default({}),
  maxModelCallsPerTurn: z.number().int().positive().default(50),
  compactAtTokens: z.number().int().positive().default(150_000),
  memoryTokenBudget: z.number().int().positive().default(8_000),
  commandTimeoutMs: z.number().int().positive().max(LONGEST_TIMER_MS).default(60_000),
  outputLimitBytes: z.number().int().positive().default(32_768),
  byoBoxImage: BoxImage.default('ghcr.io/l0cky12/orbit-box:debian13'),
  boxSource: BoxSource.default('https://github.com/l0cky12/grok-bot-clone.git#main'),
  publicUrl: z.url({ protocol: /^https?$/ }).optional(),
  googleKeepAliveDays: z.number().int().min(0).max(150).default(30),
  browser: z.strictObject({
    path: z.string().refine(isAbsolute, 'must be an absolute path').optional(),
    meetGuestWindow: z.string().refine(isAbsolute, 'must be an absolute path').optional(),
    meetGuestElectron: z.string().refine(isAbsolute, 'must be an absolute path').optional(),
    meetGuestSpeech: z.strictObject({
      program: z.string().refine(isAbsolute, 'must be an absolute path'),
      model: z.string().refine(isAbsolute, 'must be an absolute path'),
    }).optional(),
    meetGuestEntry: z.enum(['assisted', 'manual', 'automatic', 'automaticChrome', 'integrated', 'integratedAssisted']).optional(),
    idleMs: z.number().int().positive().max(LONGEST_TIMER_MS).default(600_000),
  }).refine(browser => !browser.meetGuestEntry || !!browser.meetGuestWindow,
    'meetGuestEntry requires browser.meetGuestWindow').refine(browser => !browser.meetGuestElectron || !!browser.meetGuestWindow,
    'meetGuestElectron requires browser.meetGuestWindow').refine(browser => !browser.meetGuestEntry?.startsWith('integrated') || !!browser.meetGuestElectron,
    'integrated entry requires browser.meetGuestElectron').refine(browser => !browser.meetGuestSpeech || !!browser.meetGuestElectron,
    'meetGuestSpeech requires browser.meetGuestElectron').prefault({}),
  tailscaleControlUrl: z.url({ protocol: /^https?$/ }).optional(),
  mcpServers: z.record(z.string().regex(/^[A-Za-z0-9-]+$/), McpServerConfig).default({}),
  cloudUrl: ApiBase.optional(),
  skillCatalogs: z.array(CatalogRepository).max(8).optional(),
});

export type Config = Omit<z.infer<typeof ConfigFile>, 'workspace'> & { home: string; workspace: string };
export type ProviderConfig = z.infer<typeof SelectableProvider> | Config['provider'];

/** Each Tailscale account keeps the keys of its device here. */
export const tailnetFolder = (home: string) => join(home, 'tailscale');

/** `mcpServers` start here. It is not the home itself, so a server that serves its start folder does not serve the token and the secrets. */
export const mcpFolder = (home: string) => join(home, 'mcp');

export const chromiumProfile = (home: string) => join(home, 'chromium-profile');
/** The Chrome that Skydocked downloads for Bots. */
export const browserFolder = (home: string) => join(home, 'browser');
export const meetFolder = (home: string) => join(home, 'google-meet');

export const providerAccountFolder = (home: string) => join(home, 'provider-accounts');

export const defaultHome = () => resolve(process.env.AGENTD_HOME ?? join(homedir(), '.agentd'));
export const workspaceDirectory = (home: string, workspace: string | undefined) => resolve(home, workspace ?? 'workspace');

function readJson(path: string): unknown {
  try {
    return JSON.parse(readFileSync(path, 'utf8'));
  } catch (error) {
    throw new Error(`cannot read ${path}: ${error instanceof SyntaxError ? 'it is not valid JSON' : String(error)}`);
  }
}

export function isInside(root: string, path: string): boolean {
  const rel = relative(root, path);
  return rel === '' || (rel !== '..' && !rel.startsWith(`..${sep}`) && !isAbsolute(rel));
}

/** The path that `path` has, or will have once it is created, with every symbolic link that exists followed. */
function realPath(path: string): string {
  if (existsSync(path)) return realpathSync(path);
  const parent = dirname(path);
  return parent === path ? path : join(realPath(parent), basename(path));
}

/** Checks config.json as agentd does when it starts, and creates nothing. */
export function readConfigFile(home: string): Config {
  const path = join(home, 'config.json');
  const { workspace, ...file } = ConfigFile.parse(existsSync(path) ? readJson(path) : {});
  const kinds = [file.provider, ...file.providers].map(({ kind }) => kind);
  const repeated = kinds.find((kind, index) => kinds.indexOf(kind) !== index);
  if (repeated) throw new Error(`${path} has more than one entry for the provider ${repeated}`);
  const config = { ...file, home: realPath(home), workspace: realPath(workspaceDirectory(home, workspace)) };
  if (isInside(config.workspace, config.home)) throw new Error(`the workspace ${config.workspace} must not contain the daemon home ${config.home}`);
  const emptied = [join(config.home, 'cli'), chromiumProfile(config.home), browserFolder(config.home)].find((folder) => isInside(folder, config.workspace));
  if (emptied) throw new Error(`the workspace ${config.workspace} must not be in ${emptied}, which agentd empties when it starts`);
  if (isInside(mcpFolder(config.home), config.workspace)) throw new Error(`the workspace ${config.workspace} must not be in ${mcpFolder(config.home)}, where MCP servers start`);
  const keys = realPath(tailnetFolder(config.home));
  if (isInside(keys, config.workspace)) throw new Error(`the workspace ${config.workspace} must not be in ${keys}, which holds the keys of Tailscale accounts`);
  if (isInside(config.workspace, keys)) throw new Error(`the workspace ${config.workspace} must not contain ${keys}, which holds the keys of Tailscale accounts`);
  const meet = realPath(meetFolder(config.home));
  if (isInside(config.workspace, meet) || isInside(meet, config.workspace)) throw new Error(`the workspace ${config.workspace} must be separate from ${meet}, which holds Google Meet profiles`);
  const profiles = realPath(providerAccountFolder(config.home));
  if (isInside(config.workspace, profiles) || isInside(profiles, config.workspace)) throw new Error(`the workspace ${config.workspace} must be separate from ${profiles}, which holds provider sign-ins`);
  return config;
}

export function loadConfig(home: string): Config {
  mkdirSync(home, { recursive: true, mode: 0o700 });
  if (process.platform === 'win32') windowsPrivateStorage([home], { action: 'secure' });
  else chmodSync(home, 0o700);
  const config = readConfigFile(home);
  mkdirSync(config.workspace, { recursive: true });
  return config;
}

export function providerConfigs({ provider, providers }: Config): ProviderConfig[] {
  const builtIn = SelectableProvider.options.map(({ shape }) => SelectableProvider.parse({ kind: shape.kind.value }));
  return [...new Map([...builtIn, ...providers, provider].map((config) => [config.kind, config])).values()];
}

export function assertPrivate(path: string) {
  if (process.platform === 'win32') return windowsPrivateStorage([path], { action: 'check' });
  if ((statSync(path).mode & 0o077) !== 0) throw new Error(`${path} is readable by other users; run: chmod 600 ${path}`);
}

export const ACCOUNTS_KEY = 'provider-accounts';
export const CONNECTORS_KEY = 'mcp-connectors';

export function readSecretsFile(home: string): Record<string, unknown> {
  const path = join(home, 'secrets.json');
  if (!existsSync(path)) return {};
  assertPrivate(path);
  return z.record(z.string(), z.unknown()).parse(readJson(path));
}

/** Replaces the file in one step, so a crash leaves the old content or the new. */
export function writePrivateJson(path: string, content: unknown): void {
  if (process.platform === 'win32') windowsPrivateStorage([dirname(path)], { action: 'check' });
  const draft = `${path}.new`;
  rmSync(draft, { force: true });
  writeFileSync(draft, `${JSON.stringify(content, null, 2)}\n`, { mode: 0o600, flag: 'wx', flush: true });
  renameSync(draft, path);
}

export function writeSecretsFile(home: string, content: Record<string, unknown>) {
  const path = join(home, 'secrets.json');
  writePrivateJson(process.platform !== 'win32' && existsSync(path) ? realpathSync(path) : path, content);
}

export function loadSecrets(home: string): Record<string, string> {
  const { [CONNECTORS_KEY]: _, [ACCOUNTS_KEY]: _accounts, ...named } = readSecretsFile(home);
  return z.record(z.string().regex(/^[A-Za-z0-9_]+$/), z.string()).parse(named);
}

export function saveSecrets(home: string, secrets: Record<string, string>) {
  const { [CONNECTORS_KEY]: connectors, [ACCOUNTS_KEY]: accounts } = readSecretsFile(home);
  writeSecretsFile(home, { ...secrets, ...(accounts !== undefined && { [ACCOUNTS_KEY]: accounts }), ...(connectors !== undefined && { [CONNECTORS_KEY]: connectors }) });
}

export function loadOrCreateToken(home: string): string {
  const path = join(home, 'token');
  if (!existsSync(path)) {
    if (process.platform === 'win32') windowsPrivateStorage([home], { action: 'check' });
    writeFileSync(path, randomBytes(32).toString('hex'), { mode: 0o600, flag: 'wx' });
  }
  assertPrivate(path);
  return readFileSync(path, 'utf8').trim();
}

const Endpoint = z.object({ url: z.url() });

export function writeEndpoint(home: string, url: string, workspace?: string) {
  const path = join(home, 'endpoint.json');
  const endpoint = { url };
  let localFiles;
  if ((process.platform === 'linux' || process.platform === 'win32') && workspace) {
    const { dev, ino } = statSync(workspace, { bigint: true });
    localFiles = { root: workspace, identity: `${dev}:${ino}` };
  }
  if (process.platform === 'win32') return writePrivateJson(path, { ...endpoint, localFiles });
  writeFileSync(path, JSON.stringify({ ...endpoint, localFiles }), { mode: 0o600 });
  chmodSync(path, 0o600);
}

export const readEndpoint = (home: string) => Endpoint.parse(readJson(join(home, 'endpoint.json'))).url;
