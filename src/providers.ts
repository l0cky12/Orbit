import { hash } from 'node:crypto';
import { setImmediate } from 'node:timers/promises';
import { AcpAgents, type AgentView } from './acp/agents.js';
import { isAgentKind } from './acp/catalog.js';
import { AnthropicProvider, hasAnthropicProfile } from './anthropic.js';
import { noKey, savedKeyName, type ApiKeys, type FoundKey, type KeyStatus } from './api-keys.js';
import { ApiModels, NOT_READ, readModels, type ModelList } from './api-models.js';
import { claudeCli } from './claude-cli.js';
import { CliInstalls, installCommand, type InstallView } from './cli-install.js';
import { CliLogins, type LoginView } from './cli-login.js';
import { CliProvider, loginMethods, readSignIn, readStatus, type CliStatus, type CliTool, type LoginMethod } from './cli-provider.js';
import type { CliRunner } from './cli-runner.js';
import { codexCli } from './codex-cli.js';
import { isStockProvider, KEYS_FILE, type ProviderConfig } from './config.js';
import type { AccessNeeded } from './events.js';
import { FakeProvider } from './fake.js';
import { labelOf } from './hosted-providers.js';
import { GeminiProvider } from './gemini.js';
import { grokCli } from './grok-cli.js';
import { LocalAi } from './local-ai/setup.js';
import { isCloudModel, isOnThisComputer, listLocalModels, LocalModel, type LocalServer } from './local-model.js';
import { errorMessage } from './logger.js';
import { OpenAICompatibleProvider } from './openai-compat.js';
import { openCodeCli } from './opencode-cli.js';
import { PRIMARY, type AccountAction, type ProviderAccounts } from './provider-accounts.js';
import { RequestRejected, type AccessRefused, type Provider } from './provider.js';
import { KeysLocked } from './saved-keys.js';
import { nativeEffort, publicEffort, selectionSchema, type CliKind, type Selection } from './selection.js';
import { OfflineRouteRefused, type VoiceCall } from './voice/call-mode.js';
import { offlineOllama } from './voice/offline-model.js';

export type ApiProviderConfig = Exclude<ProviderConfig, { kind: CliKind | 'fake' }>;
type ApiProviderView = Selection & ModelList & { name: string; brand: string;  key: KeyStatus | null; problem: string | null };
type CliView = CliStatus & { worksSignedOut: boolean; methods: LoginMethod[]; login: LoginView | null; install: { command: string; run: InstallView | null } };
type AccountView = { endpoint?: string; provider: string; id: string; label: string; isDefault: boolean; isNew: boolean; login: LoginView | null; key: KeyStatus | null };
type Overview = {
  configured: Selection & { isStock: boolean };
  api: ApiProviderView[];
  cli: CliView[];
  /** Apart from `cli`, because an older app refuses a program that it does not know. */
  agents: AgentView[];
  /** One with `isNew` is still signing in for the first time, so it does not count yet. */
  accounts: AccountView[];
  /** The providers that can take a message: they have an account or need none. */
  connected: string[];
  /** The providers whose sign-in or key on this computer the user removed from Skydocked. `restore` takes it back. */
  setAside: string[];
};

const CLI_TOOLS: Record<CliKind, CliTool> = { 'claude-cli': claudeCli, 'codex-cli': codexCli, 'grok-cli': grokCli, 'opencode-cli': openCodeCli };

const VERIFY_FAILURE = 'Could not list models. Check the key and server address, then try again.';
const OLLAMA_URL = 'http://127.0.0.1:11434/v1';
/** How Ollama says it, in this and in older versions. */
const CONTEXT_TOO_SMALL = /context (length|size|window)/i;
const SONNET: Record<string, string | undefined> = { 'claude-cli': 'sonnet', anthropic: 'claude-sonnet-5-6' };

/** Models that passed scripts/chat-routing. A provider without an entry gets no such call. */
const SMALL: Record<string, string | undefined> = { 'claude-cli': 'haiku', anthropic: 'claude-haiku-5-5' };

/** A look at a provider reads files and blocks agentd, so other requests get their turn between two looks. */
function inTurns<T, R>(items: T[], look: (item: T) => Promise<R>): Promise<R[]> {
  let turn: Promise<unknown> = Promise.resolve();
  return Promise.all(items.map((item) => {
    turn = turn.then(() => setImmediate());
    return turn.then(() => look(item));
  }));
}

/** It answers without a key, so it can have no account. */
const needsNoKey = (config: ApiProviderConfig) => config.kind !== 'anthropic' && config.apiKeyName === undefined;

const isApiProvider = (config: ProviderConfig): config is ApiProviderConfig => config.kind !== 'fake' && !findCliTool(config.kind);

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
  readonly agents: AcpAgents;
  readonly localAi: LocalAi;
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
  /** The models on this computer that Ollama gave too little context for a Bot. */
  readonly #outgrown = new Set<string>();
  #default: Provider | undefined;

  constructor(config: ProviderConfig, configs: ProviderConfig[], keys: ApiKeys, runner: CliRunner, accounts: ProviderAccounts, home: string, workspace: string, override?: Provider) {
    this.logins = new CliLogins(runner);
    this.installs = new CliInstalls(runner, home);
    this.agents = new AcpAgents(home, runner, accounts, workspace);
    const ollama = configs.find((each) => each.kind === 'ollama');
    this.localAi = new LocalAi(home, ollama?.baseURL ?? OLLAMA_URL, (name) => runner.find(name), () => this.keysChanged());
    this.selection = selectionSchema((kind) => configs.some((each) => each.kind === kind) || this.agents.has(kind));
    this.configured = config.kind;
    this.#config = config;
    this.#configs = configs;
    this.#keys = keys;
    this.#runner = runner;
    this.#accounts = accounts;
    this.#override = override;
  }

  defaultAccount(provider: string): string | undefined {
    return this.#accounts.defaultOf(provider);
  }

  /** What the chat shows when a turn failed because of a missing or refused sign-in. */
  accessNeeded(selection: Selection | null, refusal: AccessRefused): AccessNeeded {
    const provider = selection?.provider ?? this.configured;
    const id = selection?.account ?? this.#accounts.defaultOf(provider);
    const isOwnSignIn = id === PRIMARY && findCliTool(provider) !== undefined;
    if (isOwnSignIn && refusal.trouble === 'sign_in') this.#accounts.rememberSignIn(provider);
    const trouble = isOwnSignIn && this.#accounts.wasSignedIn(provider) ? 'sign_in' : refusal.trouble;
    const account = trouble === 'no_account' ? undefined : this.#accounts.list(provider, this.#primaryLabel(provider)).find((each) => each.id === id);
    return { trouble, provider, ...(account && { account: { id: account.id, label: account.label } }) };
  }

  #primaryLabel(provider: string): string {
    const config = this.#configs.find(({ kind }) => kind === provider);
    if (config && isApiProvider(config) && needsNoKey(config)) return 'No key';
    const key = config && isApiProvider(config) ? this.#keys.status(config) : null;
    return key?.source === 'environment' ? key.name : key?.source ? 'Saved key' : 'This computer';
  }

  /** Whether the computer itself has a sign-in or key for this provider. A program that does not say gets the benefit of the doubt. */
  async #hasPrimary(config: ProviderConfig): Promise<boolean> {
    if (config.kind === 'fake') return false;
    if (!isApiProvider(config)) {
      const isSignedIn = await readSignIn(CLI_TOOLS[config.kind], this.#runner);
      if (isSignedIn) this.#accounts.rememberSignIn(config.kind);
      return isSignedIn !== false || this.#accounts.wasSignedIn(config.kind);
    }
    if (config.kind === 'openai-compatible' && !config.baseURL) return false;
    if (needsNoKey(config)) return this.#accounts.hasOthers(config.kind);
    await this.#keys.ready();
    return this.#keys.status(config)?.configured === true || (config.kind === 'anthropic' && (await hasAnthropicProfile()));
  }

  async #settle(config: ProviderConfig): Promise<boolean> {
    const hasPrimary = await this.#hasPrimary(config);
    const before = this.#accounts.defaultOf(config.kind);
    this.#accounts.settle(config.kind, hasPrimary);
    if (this.#accounts.defaultOf(config.kind) !== before) this.keysChanged();
    return hasPrimary;
  }

  /** Before accounts could be missing, a computer without a sign-in still had the default. A routine must not wait for somebody to open Settings. */
  async settleAll(): Promise<void> {
    const saved = this.#accounts.providers;
    await Promise.all(this.#configs.filter(({ kind }) => saved.includes(kind)).map((config) => this.#settle(config)));
  }

  resolve(selection: Selection | null, voiceCall?: VoiceCall): Provider {
    const isAgent = selection !== null && isAgentKind(selection.provider);
    if (isAgent && voiceCall !== 'offline') return this.agents.provider(selection.provider, selection.account, selection.model);
    if (voiceCall === 'offline') {
      const config = selection && !isAgent ? this.#selected(selection) : this.#config;
      if (isAgent || config.kind !== 'ollama') throw new OfflineRouteRefused('Offline calls need an installed Ollama model. Choose Ollama for this Bot or switch to a standard call.');
      const key = this.#key(config, selection?.account);
      if (config.apiKeyName !== undefined && !key) throw new OfflineRouteRefused(noKey(config.kind, config.apiKeyName).message);
      return offlineOllama(config, key);
    }
    if (this.isFree(selection) && !(selection === null && this.#override)) return this.#onThisComputer(selection);
    if (selection) return this.#create(this.#selected(selection), selection.account);
    if (this.#override) return this.#override;
    // A named server can start requiring a key before the keychain write finishes.
    if (this.#config.kind === 'openai-compatible' && this.#accounts.endpoint()) return this.#create(this.#config);
    return this.#default ??= this.#create(this.#config);
  }

  /** Haiku stops too much ordinary work as a reviewer, so its Bots get Sonnet of the same account unless the user picked a reviewer. */
  reviewerFor(selection: Selection | null): Selection | null {
    const { provider, account, model } = selection ?? selectionOf(this.#config);
    const sonnet = SONNET[provider];
    return sonnet && /haiku/i.test(model ?? '') ? { provider, account, model: sonnet } : selection;
  }

  /** A model that costs nothing, because it runs in Ollama on this computer. */
  isFree(selection: Selection | null): boolean {
    const { provider, model } = selection ?? selectionOf(this.#config);
    if (provider !== 'ollama') return false;
    const config = this.findApiProvider(provider);
    return isOnThisComputer(config?.baseURL) && !isCloudModel(model ?? config?.model ?? '');
  }

  /**
   * A model that the user installed runs with the settings of their Ollama, until a prompt does not fit in its context.
   * From then on it gets a larger one, like a model that Skydocked set up. The two kinds of request that need a fixed form go the way they do for every other provider.
   */
  #onThisComputer(selection: Selection | null): Provider {
    const config = selection ? this.#selected(selection) : this.#config;
    const compatible = this.#create(config, selection?.account);
    if (config.kind !== 'ollama' || !config.model || new URL(config.baseURL).pathname !== '/v1') return compatible;
    const { model, effort } = config;
    const sized = new LocalModel({ baseURL: config.baseURL, key: this.#key(config, selection?.account) }, model, effort);
    return {
      complete: async (request, signal, listener) => {
        if (request.outputSchema || request.dictation) return compatible.complete(request, signal, listener);
        if (this.hasSizedContext(selection)) return sized.complete(request, signal, listener);
        try {
          return await compatible.complete(request, signal, listener);
        } catch (error) {
          if (!(error instanceof RequestRejected) || !CONTEXT_TOO_SMALL.test(error.message)) throw error;
          this.#outgrown.add(model);
          return sized.complete(request, signal, listener);
        }
      },
    };
  }

  standIn(model: string): Provider {
    return new LocalModel(this.#localServer(), model);
  }

  localModels(): Promise<string[]> {
    return listLocalModels(this.#localServer());
  }

  #localServer(): LocalServer {
    const config = this.#selected({ provider: 'ollama' });
    if (config.kind !== 'ollama') throw new Error('Ollama is not configured');
    return { baseURL: config.baseURL ?? '', key: this.#key(config) };
  }

  /** The smallest suitable model of the same provider and account, for a short question with a short answer. */
  small(selection: Selection | null): Provider | null {
    if (!selection && this.#override) return this.#override;
    const { provider, account } = selection ?? selectionOf(this.#config);
    const model = SMALL[provider];
    return model ? this.resolve({ provider, account, model, effort: 'low' }) : null;
  }

  #selected(selection: Selection): ProviderConfig {
    const config = this.#configs.find(({ kind }) => kind === selection.provider);
    if (!config) throw new Error(`the provider ${selection.provider} is no longer configured`);
    return withChoice(config, selection);
  }

  /** Skydocked chooses the context of a model that it set up, and of one that needed more than Ollama gave it. */
  hasSizedContext(selection: Selection | null): boolean {
    const model = selection?.model ?? this.findApiProvider('ollama')?.model;
    return model !== undefined && (model === this.localAi.model || this.#outgrown.has(model)) && this.isFree(selection);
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
      const fingerprint = hash('sha256', JSON.stringify([this.#destination(config), key?.value, config.kind === 'anthropic' ? process.env.ANTHROPIC_BASE_URL : null]));
      return { provider: config.kind, model: config.model, fingerprint };
    } catch (error) {
      // A routine pauses when its route has changed, and a locked key does not tell that.
      if (error instanceof KeysLocked) throw error;
      return null;
    }
  }

  /** One slow CLI holds back the whole list, so a caller that only needs the configured provider can ask for it alone. */
  async overview({ configuredOnly = false } = {}): Promise<Overview> {
    await this.#keys.ready();
    const isWanted = (kind: string) => !configuredOnly || kind === this.#config.kind;
    const wanted = this.#configs.filter((config) => isWanted(config.kind));
    const primaries = new Map<string, boolean>();
    const settled = async (config: ProviderConfig) => void primaries.set(config.kind, await this.#settle(config));
    const [api, cli, agents] = await Promise.all([
      inTurns(this.#configs.filter(isApiProvider).filter(({ kind }) => isWanted(kind)), async (config) => {
        await settled(config);
        return this.#view(config);
      }),
      inTurns(this.#configs.flatMap((config) => (isWanted(config.kind) && findCliTool(config.kind) ? [config] : [])), async (config) => {
        await settled(config);
        return this.#viewCli(CLI_TOOLS[config.kind as CliKind]);
      }),
      configuredOnly ? [] : this.agents.views(),
    ]);
    const accounts = wanted.flatMap((config) => {
      const tool = findCliTool(config.kind);
      return this.#accounts.list(config.kind, primaries.get(config.kind) ? this.#primaryLabel(config.kind) : null).map((account) => ({
        ...account,
        login: tool && account.id !== PRIMARY ? this.logins.view({ ...tool, account: account.id }) : null,
        key: isApiProvider(config) && account.id === PRIMARY ? this.#keys.status(config) : null,
      }));
    });
    const agentAccounts = agents.flatMap(({ provider }) => this.#accounts.list(provider, null).map((account) => ({ ...account, login: this.agents.loginOf(account.id), key: null })));
    const answersWithoutAccount = (config: ProviderConfig) => {
      if (config.kind === 'fake') return config === this.#config;
      if (!isApiProvider(config)) return cli.some(({ provider, worksSignedOut, models }) => provider === config.kind && worksSignedOut && models.length > 0);
      return needsNoKey(config) && api.some(({ provider, models }) => provider === config.kind && models.length > 0);
    };
    return {
      configured: { ...selectionOf(this.#config), isStock: isStockProvider(this.#config) },
      api,
      cli,
      agents,
      accounts: [...accounts, ...agentAccounts],
      connected: [...wanted.filter((config) => accounts.some(({ provider, isNew }) => provider === config.kind && !isNew) || answersWithoutAccount(config)).map(({ kind }) => kind),
        ...agents.filter(({ provider, path, models, worksSignedOut }) => path && ((worksSignedOut && models.length > 0) || agentAccounts.some((account) => account.provider === provider && !account.isNew))).map(({ provider }) => provider)],
      setAside: wanted.filter(({ kind }) => primaries.get(kind) && this.#accounts.isSetAside(kind)).map(({ kind }) => kind),
    };
  }

  findApiProvider(kind: string): ApiProviderConfig | undefined {
    return this.#configs.filter(isApiProvider).find((config) => config.kind === kind);
  }

  account(kind: 'xai' | 'gemini'): { baseURL: string; key: FoundKey } {
    const config = this.#configs.find((candidate) => candidate.kind === kind);
    if (config?.kind !== 'xai' && config?.kind !== 'gemini') throw new Error(`the provider ${kind} is no longer configured`);
    const key = this.#key(config);
    if (!key) throw noKey(kind, config.apiKeyName);
    return { baseURL: config.baseURL, key };
  }

  async changeAccount(provider: string, input: AccountAction) {
    if (input.action === 'add' && input.endpoint && provider !== 'openai-compatible') throw new Error('Choose a custom OpenAI-compatible provider.');
    if (input.action === 'check') {
      const api = this.findApiProvider(provider);
      if (!api) throw new Error('Choose an API provider.');
      const target = this.#destination(api, input.id);
      const key = this.#key(target, input.id);
      if ((target.kind === 'openai-compatible' && !target.baseURL) || (target.kind !== 'anthropic' && target.apiKeyName && !key)) throw new Error('Set up this provider first.');
      const active = this.#accounts.defaultOf(provider) === input.id;
      const result = await (active ? this.#models.list(target, key, { refresh: true }) : readModels(target, key));
      if (result.modelsProblem !== null) throw new Error(VERIFY_FAILURE);
      return { id: input.id, login: null, models: result.models };
    }
    if (isAgentKind(provider)) return this.agents.change(provider, input);
    const cli = findCliTool(provider);
    const api = this.findApiProvider(provider);
    if (api?.kind === 'openai-compatible' && !api.baseURL && input.action === 'add' && !input.endpoint) throw new Error('Set up this provider first.');
    if (input.action === 'add') {
      if (cli && (input.value || !input.method || !cli.login.args[input.method])) throw new Error('Choose a supported sign-in method.');
      if (api && ((!input.value && !input.endpoint) || input.method)) throw new Error('Enter an API key.');
      if (api && (input.verify || input.endpoint)) {
        const target = input.endpoint ? { kind: 'openai-compatible' as const, baseURL: input.endpoint } : api;
        const key = input.value ? { name: 'proposed', value: input.value, source: KEYS_FILE } as const : undefined;
        const { modelsProblem } = await readModels(target, key);
        if (modelsProblem !== null) throw new Error(VERIFY_FAILURE);
      }
    }
    if (input.action === 'replace' && !api) throw new Error('This account uses CLI sign-in.');
    const config = this.#configs.find(({ kind }) => kind === provider);
    if (!config) throw new Error('Set up this provider first.');
    if (input.action === 'restore') {
      this.#accounts.setAside(provider, false);
      await this.#settle(config);
      this.keysChanged();
      return { id: PRIMARY, login: null };
    }
    if (input.action === 'remove') {
      if (cli && this.logins.view(input.id === PRIMARY ? cli : { ...cli, account: input.id })?.state === 'pending') {
        throw new Error('Cancel the sign-in before removing this account.');
      }
      if (input.id === PRIMARY) await this.#removePrimary(provider, api);
      else await this.#accounts.remove(provider, input.id);
      if (cli && input.id !== PRIMARY) this.logins.forgetAccount(input.id);
      await this.#settle(config);
      this.keysChanged();
      return { id: input.id, login: null };
    }
    if (input.action === 'add' || input.action === 'rename' || input.action === 'replace' || input.action === 'default') {
      const primaryLabel = (await this.#hasPrimary(config)) ? this.#primaryLabel(provider) : null;
      const id = await this.#accounts.change(provider, input, primaryLabel);
      if (input.action === 'add' && (input.value || input.endpoint)) await this.#settle(config);
      if (input.action !== 'rename') this.keysChanged();
      if (input.action !== 'add' || !cli || !input.method) return { id, login: null };
      input = { action: 'login', id, method: input.method };
    }
    if (!cli) throw new Error('This provider does not use CLI sign-in.');
    const tool = this.#accounts.tool(cli, input.id);
    if (input.action === 'login') {
      const started = this.logins.start(tool, input.method);
      if (typeof started === 'string') {
        if (this.#accounts.isNew(input.id)) await this.#accounts.remove(provider, input.id);
        throw new Error('Cannot start sign-in. Check the login method and any pending sign-in.');
      }
      // The next overview moves the default when this cannot.
      void this.#finishSignIn(config, tool, input.id).catch(() => {});
    }
    if (input.action === 'submit' && !this.logins.submitCode(tool, input.code)) throw new Error('No sign-in is waiting for a code.');
    if (input.action === 'cancel') await this.logins.cancel(tool);
    const login = this.logins.view(tool);
    if (login?.state === 'cancelled' && this.#accounts.isNew(input.id)) {
      await this.#accounts.remove(provider, input.id);
      this.logins.forgetAccount(input.id);
    }
    return { id: input.id, login };
  }

  async #finishSignIn(config: ProviderConfig, tool: CliTool, id: string): Promise<void> {
    const login = await this.logins.ended(tool);
    if (login?.state !== 'completed') return;
    this.#accounts.confirm(config.kind, id);
    await this.#settle(config);
  }

  /** Skydocked can delete only the key that it saved. It leaves a CLI signed in and the environment as it is. */
  async #removePrimary(provider: string, api: ApiProviderConfig | undefined): Promise<void> {
    const status = api && this.#keys.status(api);
    const cli = findCliTool(provider);
    if (status?.source && status.source !== 'environment') await this.#keys.remove(status.name);
    else if (!cli || (await readSignIn(cli, this.#runner)) !== false) return this.#accounts.setAside(provider, true);
    this.#accounts.forgetPrimary(provider);
  }

  /** The user signed in on this computer or saved a key, so Skydocked uses it again. */
  usePrimary(provider: string): void {
    this.#accounts.setAside(provider, false);
  }

  async changeKey(config: ApiProviderConfig, keyName: string, value: string | null): Promise<ApiProviderView> {
    await (value === null ? this.#keys.remove(keyName) : this.#keys.save(keyName, value));
    if (value !== null) this.usePrimary(config.kind);
    this.keysChanged();
    await this.#settle(config);
    return this.#view(config);
  }

  keysChanged(): void {
    this.#default = undefined;
    this.#models.forgetAll();
  }

  async #viewCli(tool: CliTool): Promise<CliView> {
    const isUnused = this.#accounts.defaultOf(tool.kind) === PRIMARY && this.#accounts.isSetAside(tool.kind);
    const used = isUnused ? tool : this.#accounts.tool(tool);
    const latest = this.logins.view(used);
    const status = await readStatus(used, this.#runner, latest ? `${latest.startedAt} ${latest.state}` : '');
    return {
      ...status,
      ...(isUnused && { signedIn: false, plan: null, usesApiKey: false }),
      worksSignedOut: tool.worksSignedOut ?? false,
      methods: loginMethods(tool),
      login: this.logins.view(tool),
      install: { command: installCommand(tool), run: this.installs.view(tool) },
    };
  }

  async #view(config: ApiProviderConfig): Promise<ApiProviderView> {
    let problem: string | null = null;
    let named: FoundKey | undefined;
    try {
      config = this.#destination(config);
      named = this.#accounts.key(config.kind);
      this.#create({ ...config, model: config.model ?? 'any-model' });
    } catch (error) {
      problem = errorMessage(error);
    }
    const isUnused = this.#accounts.defaultOf(config.kind) === PRIMARY && this.#accounts.isSetAside(config.kind);
    const key: KeyStatus | null = isUnused ? { name: savedKeyName(config) ?? '', configured: false, source: null, shadowedBy: null } : named ? { name: named.name, configured: true, source: named.source, shadowedBy: null } : this.#keys.status(config);
    const canAsk = problem === null && key?.configured !== false;
    return { ...selectionOf(config), ...labelOf(config.kind), key, problem, ...(canAsk ? await this.#models.list(config, this.#key(config)) : NOT_READ) };
  }

  #destination(config: ApiProviderConfig, account?: string): ApiProviderConfig {
    if (config.kind !== 'openai-compatible') return config;
    const baseURL = this.#accounts.endpoint(account);
    return baseURL ? { ...config, baseURL, apiKeyName: undefined } : config;
  }

  #key(config: ApiProviderConfig, account?: string) {
    return this.#accounts.key(config.kind, account) ?? this.#keys.find(this.#destination(config, account));
  }

  #create(config: ProviderConfig, account?: string): Provider {
    if (config.kind === 'fake') return new FakeProvider();
    if (!isApiProvider(config)) return new CliProvider(this.#accounts.tool(CLI_TOOLS[config.kind], account), this.#runner, { model: config.model, effort: publicEffort(config.effort) });
    config = this.#destination(config, account);
    const key = this.#key(config, account);
    if (config.kind === 'anthropic') return new AnthropicProvider(config, key);
    const { kind, apiKeyName, baseURL, model } = config;
    if (apiKeyName !== undefined && !key) throw noKey(kind, apiKeyName);
    if (baseURL === undefined) throw new Error(`${kind} has no server: set baseURL for it in config.json and restart the daemon`);
    if (model === undefined) throw new Error(`${kind} has no model: choose one for this turn or set model for it in config.json`);
    return kind === 'gemini' ? new GeminiProvider({ model, baseURL }, key) : new OpenAICompatibleProvider({ ...config, kind, model, baseURL }, key);
  }
}
