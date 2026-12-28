import { hash } from 'node:crypto';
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
import type { Provider } from './provider.js';
import { nativeEffort, publicEffort, selectionSchema, type CliKind, type Selection } from './selection.js';
import { OfflineRouteRefused, type VoiceCall } from './voice/call-mode.js';
import { offlineOllama } from './voice/offline-model.js';

export type ApiProviderConfig = Exclude<ProviderConfig, { kind: CliKind | 'fake' }>;
type ApiProviderView = Selection & ModelList & { key: KeyStatus | null; problem: string | null };
type CliView = CliStatus & { worksSignedOut: boolean; methods: LoginMethod[]; login: LoginView | null; install: { command: string; run: InstallView | null } };
type Overview = { configured: Selection; api: ApiProviderView[]; cli: CliView[] };

const CLI_TOOLS: Record<CliKind, CliTool> = { 'claude-cli': claudeCli, 'codex-cli': codexCli, 'grok-cli': grokCli, 'opencode-cli': openCodeCli };

/** Every provider that can supply skills, whichever of them is configured. */
export const skillProviders = Object.values(CLI_TOOLS).map(({ skills }) => skills);

export const findCliTool = (kind: string): CliTool | undefined => Object.values(CLI_TOOLS).find((tool) => tool.kind === kind);
export const cliPackage = (program: string) => Object.values(CLI_TOOLS).find((tool) => tool.program === program)?.package;

const isApiProvider = (config: ProviderConfig): config is ApiProviderConfig => config.kind !== 'fake' && !findCliTool(config.kind);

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
  readonly #models = new ApiModels();
  readonly #override: Provider | undefined;
  #default: Provider | undefined;

  constructor(config: ProviderConfig, configs: ProviderConfig[], keys: ApiKeys, runner: CliRunner, override?: Provider) {
    this.logins = new CliLogins(runner);
    this.installs = new CliInstalls(runner);
    this.selection = selectionSchema(configs.map(({ kind }) => kind));
    this.configured = config.kind;
    this.#config = config;
    this.#configs = configs;
    this.#keys = keys;
    this.#runner = runner;
    this.#override = override;
  }

  resolve(selection: Selection | null, voiceCall?: VoiceCall): Provider {
    if (voiceCall === 'offline') {
      const config = selection ? this.#selected(selection) : this.#config;
      if (config.kind !== 'ollama') throw new OfflineRouteRefused('Offline calls need an installed Ollama model. Choose Ollama for this Bot or switch to a standard call.');
      const key = this.#keys.find(config);
      if (config.apiKeyName !== undefined && !key) throw new OfflineRouteRefused(noKey(config.kind, config.apiKeyName));
      return offlineOllama(config, key);
    }
    return selection ? this.#create(this.#selected(selection)) : (this.#override ?? (this.#default ??= this.#create(this.#config)));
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
      const key = this.#keys.find(config);
      if (config.kind === 'anthropic' && !key) return null;
      this.resolve(null);
      const fingerprint = hash('sha256', JSON.stringify([config, key?.value, config.kind === 'anthropic' ? process.env.ANTHROPIC_BASE_URL : null]));
      return { provider: config.kind, model: config.model, fingerprint };
    } catch {
      return null;
    }
  }

  async overview(): Promise<Overview> {
    const [api, cli] = await Promise.all([
      Promise.all(this.#configs.filter(isApiProvider).map((config) => this.#view(config))),
      Promise.all(Object.values(CLI_TOOLS).map((tool) => this.#viewCli(tool))),
    ]);
    return { configured: selectionOf(this.#config), api, cli };
  }

  findApiProvider(kind: string): ApiProviderConfig | undefined {
    return this.#configs.filter(isApiProvider).find((config) => config.kind === kind);
  }

  account(kind: 'xai' | 'gemini'): { baseURL: string; key: FoundKey } {
    const config = this.#configs.find((candidate) => candidate.kind === kind);
    if (config?.kind !== 'xai' && config?.kind !== 'gemini') throw new Error(`the provider ${kind} is no longer configured`);
    const key = this.#keys.find(config);
    if (!key) throw new Error(noKey(kind, config.apiKeyName));
    return { baseURL: config.baseURL, key };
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
    const status = await readStatus(tool, this.#runner);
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
    const key = this.#keys.status(config);
    const canAsk = problem === null && key?.configured !== false;
    return { ...selectionOf(config), key, problem, ...(canAsk ? await this.#models.list(config, this.#keys.find(config)) : NOT_READ) };
  }

  #create(config: ProviderConfig): Provider {
    if (config.kind === 'fake') return new FakeProvider();
    if (!isApiProvider(config)) return new CliProvider(CLI_TOOLS[config.kind], this.#runner, { model: config.model, effort: publicEffort(config.effort) });
    const key = this.#keys.find(config);
    if (config.kind === 'anthropic') return new AnthropicProvider(config, key);
    const { kind, apiKeyName, baseURL, model } = config;
    if (apiKeyName !== undefined && !key) throw new Error(noKey(kind, apiKeyName));
    if (baseURL === undefined) throw new Error(`${kind} has no server: set baseURL for it in config.json and restart the daemon`);
    if (model === undefined) throw new Error(`${kind} has no model: choose one for this turn or set model for it in config.json`);
    return kind === 'gemini' ? new GeminiProvider({ model, baseURL }, key) : new OpenAICompatibleProvider({ ...config, kind, model, baseURL }, key);
  }
}
