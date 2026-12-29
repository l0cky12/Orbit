import { hash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { AnthropicProvider } from './anthropic.js';
import { noKey, type ApiKeys, type FoundKey, type KeyStatus } from './api-keys.js';
import { ApiModels, NOT_READ, type ModelList } from './api-models.js';
import { claudeCli } from './claude-cli.js';
import { CliInstalls, installCommand, type InstallView } from './cli-install.js';
import { CliLogins, type LoginView } from './cli-login.js';
import { CliProvider, loginMethods, readStatus, type CliStatus, type CliTool, type LoginMethod } from './cli-provider.js';
import type { CliRunner } from './cli-runner.js';
import { codexCli } from './codex-cli.js';
import type { ProviderConfig } from './config.js';
import { FakeProvider } from './fake.js';
import { GeminiProvider } from './gemini.js';
import { grokCli } from './grok-cli.js';
import { errorMessage } from './logger.js';
import { OpenAICompatibleProvider } from './openai-compat.js';
import { openCodeCli } from './opencode-cli.js';
import type { AccountAction, ProviderAccounts } from './provider-accounts.js';
import type { Provider } from './provider.js';
import { nativeEffort, publicEffort, selectionSchema, type CliKind, type Selection } from './selection.js';
import { OfflineRouteRefused, type VoiceCall } from './voice/call-mode.js';
import { offlineOllama } from './voice/offline-model.js';

export type ApiProviderConfig = Exclude<ProviderConfig, { kind: CliKind | 'fake' }>;
type ApiProviderView = Selection & ModelList & { key: KeyStatus | null; problem: string | null };
type CliView = CliStatus & { worksSignedOut: boolean; methods: LoginMethod[]; login: LoginView | null; install: { command: string; run: InstallView | null } };
type AccountView = { provider: string; id: string; label: string; isDefault: boolean; login: LoginView | null; key: KeyStatus | null };
type Overview = { configured: Selection; api: ApiProviderView[]; cli: CliView[]; accounts: AccountView[] };

const CLI_TOOLS: Record<CliKind, CliTool> = { 'claude-cli': claudeCli, 'codex-cli': codexCli, 'grok-cli': grokCli, 'opencode-cli': openCodeCli };

/** A look at a provider reads files and blocks agentd, so other requests get their turn between two looks. */
function inTurns<T, R>(items: T[], look: (item: T) => Promise<R>): Promise<R[]> {
  let turn: Promise<unknown> = Promise.resolve();
  return Promise.all(items.map((item) => {
    turn = turn.then(() => setImmediate());
    return turn.then(() => look(item));
  }));
}

const isApiProvider = (config: ProviderConfig): config is ApiProviderConfig => config.kind !== 'fake' && !findCliTool(config.kind);

/** Who receives what a model call sends. The id names the provider kind and the server it sends to, without a key. */
export type Recipient = { id: string; label: string; unavailable?: true };

const API_NAMES: Record<ApiProviderConfig['kind'], string> = {
  anthropic: 'Anthropic API',
  openai: 'OpenAI API',
  xai: 'xAI API',
  openrouter: 'OpenRouter',
  ollama: 'Ollama',
  'openai-compatible': 'OpenAI-compatible server',
  gemini: 'Google Gemini API',
};
const CLI_SERVICES: Record<Exclude<CliKind, 'opencode-cli'>, string> = {
  'claude-cli': 'which sends to Anthropic',
  'codex-cli': 'which sends to OpenAI',
  'grok-cli': 'which sends to xAI',
};

function hostOf(address: string): string {
  try {
    return new URL(address).host;
  } catch {
    return 'an address that is not valid';
  }
}

const recipientId = (kind: string, endpoint: string) => `${kind}:${hash('sha256', `${kind}\n${endpoint}`).slice(0, 16)}`;

/** Null when nothing leaves this computer: the built-in fake provider, or a server that is not set up. */
function recipientOf(config: ProviderConfig): Recipient | null {
  if (config.kind === 'fake') return null;
  if (!isApiProvider(config)) {
    if (config.kind === 'opencode-cli') {
      const upstream = /^([\w.-]+)\/.+/.exec(config.model ?? '')?.[1];
      if (!upstream) return { id: 'opencode-cli:unknown', label: 'OpenCode without a named service', unavailable: true };
      return { id: recipientId(config.kind, upstream), label: `${upstream} through OpenCode` };
    }
    const tool = CLI_TOOLS[config.kind];
    return { id: recipientId(config.kind, 'cli'), label: `${tool.name} on this computer, ${CLI_SERVICES[config.kind]}` };
  }
  const endpoint = config.kind === 'anthropic' ? (config.baseURL ?? process.env.ANTHROPIC_BASE_URL ?? 'https://api.anthropic.com') : config.baseURL;
  if (endpoint === undefined) return null;
  return { id: recipientId(config.kind, endpoint), label: `${API_NAMES[config.kind]} at ${hostOf(endpoint)}` };
}

/** A provider handed to the daemon in place of the configured one. Only the plain fake provider sends nothing. */
function recipientOfOverride(provider: Provider): Recipient | null {
  if (provider.constructor === FakeProvider) return null;
  const name = provider.constructor.name || 'unnamed';
  return { id: recipientId('in-process', name), label: `In-process test provider ${name}` };
}

/** Every provider that can supply skills, whichever of them is configured. */
export const skillProviders = Object.values(CLI_TOOLS).map(({ skills }) => skills);

export const findCliTool = (kind: string): CliTool | undefined => Object.values(CLI_TOOLS).find((tool) => tool.kind === kind);
export const cliPackage = (program: string) => Object.values(CLI_TOOLS).find((tool) => tool.program === program)?.package;

function selectionOf(config: ProviderConfig): Selection {
  const { kind, model, effort } = { model: undefined, effort: undefined, ...config };
  return { provider: kind, model, effort: publicEffort(effort) };
}

function withChoice(config: ProviderConfig, { model, effort }: Selection): ProviderConfig {
  if (config.kind === 'fake') return config;
  if (config.kind === 'gemini') return { ...config, ...(model && { model }) };
  return { ...config, ...(model && { model }), ...(effort && { effort: nativeEffort(effort) }) };
}

export class Providers {
  readonly logins: CliLogins;
  readonly installs: CliInstalls;
  readonly selection;
  /** The provider of a turn that chose none. */
  readonly configured: string;
  readonly #config: ProviderConfig;
  readonly #configs: ProviderConfig[];
  readonly #keys: ApiKeys;
  readonly #runner: CliRunner;
  readonly #accounts: ProviderAccounts;
  readonly #models = new ApiModels();
  readonly #override: Provider | undefined;
  #default: Provider | undefined;

  constructor(config: ProviderConfig, configs: ProviderConfig[], keys: ApiKeys, runner: CliRunner, accounts: ProviderAccounts, override?: Provider) {
    this.logins = new CliLogins(runner);
    this.installs = new CliInstalls(runner);
    this.selection = selectionSchema(configs.map(({ kind }) => kind));
    this.configured = config.kind;
    this.#config = config;
    this.#configs = configs;
    this.#keys = keys;
    this.#runner = runner;
    this.#accounts = accounts;
    this.#override = override;
  }

  /** Whom `resolve` with the same arguments sends to. */
  recipient(selection: Selection | null, voiceCall?: VoiceCall): Recipient | null {
    if (voiceCall === 'offline') return recipientOf(selection ? this.#selected(selection) : this.#config);
    if (selection) return recipientOf(this.#selected(selection));
    return this.#override ? recipientOfOverride(this.#override) : recipientOf(this.#config);
  }

  /** The default recipient first, then every other provider that can be chosen for a turn. */
  recipients(): { list: Recipient[]; defaultId: string | null } {
    const first = this.recipient(null);
    const all = [first, ...this.#configs.map(recipientOf)].filter((recipient): recipient is Recipient => recipient !== null && !recipient.unavailable);
    return { list: [...new Map(all.map((recipient) => [recipient.id, recipient])).values()], defaultId: first?.unavailable ? null : first?.id ?? null };
  }

  resolve(selection: Selection | null, voiceCall?: VoiceCall): Provider {
    if (voiceCall === 'offline') {
      const config = selection ? this.#selected(selection) : this.#config;
      if (config.kind !== 'ollama') throw new OfflineRouteRefused('Offline calls need an installed Ollama model. Choose Ollama for this Bot or switch to a standard call.');
      const key = this.#key(config, selection?.account);
      if (config.apiKeyName !== undefined && !key) throw new OfflineRouteRefused(noKey(config.kind, config.apiKeyName));
      return offlineOllama(config, key);
    }
    return selection ? this.#create(this.#selected(selection), selection.account) : (this.#override ?? (this.#default ??= this.#create(this.#config)));
  }

  #selected(selection: Selection): ProviderConfig {
    const config = this.#configs.find(({ kind }) => kind === selection.provider);
    if (!config) throw new Error(`the provider ${selection.provider} is no longer configured`);
    return withChoice(config, selection);
  }

  /** Scheduled routines use the daemon default. Reading this route never queries provider models. */
  routineRoute(): { provider: string; model: string; fingerprint: string } | null {
    const config = this.#config;
    if (config.kind === 'fake') return { provider: 'fake', model: 'fake', fingerprint: 'fake' };
    if (!isApiProvider(config) || !config.model) return null;
    try {
      const key = this.#key(config);
      if (config.kind === 'anthropic' && !key) return null;
      this.resolve(null);
      const fingerprint = hash('sha256', JSON.stringify([config, key?.value, config.kind === 'anthropic' ? process.env.ANTHROPIC_BASE_URL : null]));
      return { provider: config.kind, model: config.model, fingerprint };
    } catch {
      return null;
    }
  }

  /** One slow CLI holds back the whole list, so a caller that only needs the configured provider can ask for it alone. */
  async overview({ configuredOnly = false } = {}): Promise<Overview> {
    const isWanted = (kind: string) => !configuredOnly || kind === this.#config.kind;
    const [api, cli] = await Promise.all([
      inTurns(this.#configs.filter(isApiProvider).filter(({ kind }) => isWanted(kind)), (config) => this.#view(config)),
      inTurns(Object.values(CLI_TOOLS).filter(({ kind }) => isWanted(kind)), (tool) => this.#viewCli(tool)),
    ]);
    const accounts = this.#configs.flatMap((config) => {
      if (config.kind === 'fake' || (config.kind === 'openai-compatible' && !config.baseURL)) return [];
      const tool = findCliTool(config.kind);
      return this.#accounts.list(config.kind).map((account) => ({
        ...account,
        login: tool && account.id !== 'primary' ? this.logins.view({ ...tool, account: account.id }) : null,
        key: isApiProvider(config) && account.id === 'primary' ? this.#keys.status(config) : null,
      }));
    });
    return { configured: selectionOf(this.#config), api, cli, accounts };
  }

  findApiProvider(kind: string): ApiProviderConfig | undefined {
    return this.#configs.filter(isApiProvider).find((config) => config.kind === kind);
  }

  account(kind: 'xai' | 'gemini'): { baseURL: string; key: FoundKey } {
    const config = this.#configs.find((candidate) => candidate.kind === kind);
    if (config?.kind !== 'xai' && config?.kind !== 'gemini') throw new Error(`the provider ${kind} is no longer configured`);
    const key = this.#key(config);
    if (!key) throw new Error(noKey(kind, config.apiKeyName));
    return { baseURL: config.baseURL, key };
  }

  async changeAccount(provider: string, input: AccountAction) {
    const cli = findCliTool(provider);
    const api = this.findApiProvider(provider);
    if (!cli && (!api || (api.kind === 'openai-compatible' && !api.baseURL))) throw new Error('Set up this provider first.');
    if (input.action === 'add') {
      if (cli && (input.value || !input.method || !cli.login.args[input.method])) throw new Error('Choose a supported sign-in method.');
      if (api && (!input.value || input.method)) throw new Error('Enter an API key.');
    }
    if (input.action === 'replace' && !api) throw new Error('This account uses CLI sign-in.');
    if (input.action === 'remove' && cli && this.logins.view({ ...cli, account: input.id })?.state === 'pending') {
      throw new Error('Cancel the sign-in before removing this account.');
    }
    if (input.action === 'add' || input.action === 'rename' || input.action === 'replace' || input.action === 'default' || input.action === 'remove') {
      const id = this.#accounts.change(provider, input);
      if (cli && input.action === 'remove') this.logins.forgetAccount(id);
      if (input.action === 'default' || input.action === 'replace') this.keysChanged();
      if (input.action !== 'add' || !cli || !input.method) return { id, login: null };
      input = { action: 'login', id, method: input.method };
    }
    if (!cli) throw new Error('This provider does not use CLI sign-in.');
    const tool = this.#accounts.tool(cli, input.id);
    if (input.action === 'login') {
      const started = this.logins.start(tool, input.method);
      if (typeof started === 'string') throw new Error('Cannot start sign-in. Check the login method and any pending sign-in.');
    }
    if (input.action === 'submit' && !this.logins.submitCode(tool, input.code)) throw new Error('No sign-in is waiting for a code.');
    if (input.action === 'cancel') await this.logins.cancel(tool);
    return { id: input.id, login: this.logins.view(tool) };
  }

  async changeKey(config: ApiProviderConfig, keyName: string, value: string | null): Promise<ApiProviderView> {
    if (value === null) this.#keys.remove(keyName);
    else this.#keys.save(keyName, value);
    this.keysChanged();
    return this.#view(config);
  }

  keysChanged(): void {
    this.#default = undefined;
    this.#models.forgetAll();
  }

  async #viewCli(tool: CliTool): Promise<CliView> {
    const status = await readStatus(this.#accounts.tool(tool), this.#runner);
    return {
      ...status,
      worksSignedOut: tool.worksSignedOut ?? false,
      methods: loginMethods(tool),
      login: this.logins.view(tool),
      install: { command: installCommand(tool), run: this.installs.view(tool) },
    };
  }

  async #view(config: ApiProviderConfig): Promise<ApiProviderView> {
    let problem: string | null = null;
    try {
      this.#create({ ...config, model: config.model ?? 'any-model' });
    } catch (error) {
      problem = errorMessage(error);
    }
    const named = this.#accounts.key(config.kind);
    const key: KeyStatus | null = named ? { name: named.name, configured: true, source: named.source, shadowedBy: null } : this.#keys.status(config);
    const canAsk = problem === null && key?.configured !== false;
    return { ...selectionOf(config), key, problem, ...(canAsk ? await this.#models.list(config, this.#key(config)) : NOT_READ) };
  }

  #key(config: ApiProviderConfig, account?: string) {
    return this.#accounts.key(config.kind, account) ?? this.#keys.find(config);
  }

  #create(config: ProviderConfig, account?: string): Provider {
    if (config.kind === 'fake') return new FakeProvider();
    if (!isApiProvider(config)) return new CliProvider(this.#accounts.tool(CLI_TOOLS[config.kind], account), this.#runner, { model: config.model, effort: publicEffort(config.effort) });
    const key = this.#key(config, account);
    if (config.kind === 'anthropic') return new AnthropicProvider(config, key);
    const { kind, apiKeyName, baseURL, model } = config;
    if (apiKeyName !== undefined && !key) throw new Error(noKey(kind, apiKeyName));
    if (baseURL === undefined) throw new Error(`${kind} has no server: set baseURL for it in config.json and restart the daemon`);
    if (model === undefined) throw new Error(`${kind} has no model: choose one for this turn or set model for it in config.json`);
    return kind === 'gemini' ? new GeminiProvider({ model, baseURL }, key) : new OpenAICompatibleProvider({ ...config, kind, model, baseURL }, key);
  }
}
