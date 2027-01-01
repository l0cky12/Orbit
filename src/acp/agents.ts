import { StringDecoder } from 'node:string_decoder';
import { stripVTControlCharacters } from 'node:util';
import { z } from 'zod';
import type { InstallRefusal, InstallView } from '../cli-install.js';
import { deviceCode, signInUrl, type LoginView } from '../cli-login.js';
import type { LoginMethod } from '../cli-provider.js';
import type { CliRunner } from '../cli-runner.js';
import { errorMessage } from '../logger.js';
import { PRIMARY, type AccountAction, type ProviderAccounts } from '../provider-accounts.js';
import { AccessRefused, type Provider } from '../provider.js';
import { ModelName, type ListedModel } from '../selection.js';
import { AgentCatalog, configurationOf, isAgentKind, kindOf, type Agent, type AgentAction, type NewAgent } from './catalog.js';
import { Connection } from './connection.js';
import { installAgent, programOf, removeAgent } from './install.js';
import { AcpProvider, explain, initialize, openSession, type Access } from './provider.js';
import { openedLinks, sandboxed, type Program } from './sandbox.js';

const TURN_MS = 30 * 60_000;
const LOOK_MS = 45_000;
/** The list of providers waits this long for an agent that has not answered before, and then for one that has. */
const FIRST_LOOK_MS = 10_000;
const NEXT_LOOK_MS = 2_000;
const LOGIN_MS = 15 * 60_000;
const LINK_EVERY_MS = 250;
const KEPT_MS = 10 * 60_000;
const FAILURE_KEPT_MS = 30_000;
const OUTPUT_LIMIT = 8_192;

type Look = { signedIn: boolean | null; models: ListedModel[]; problem: string | null };
const NOT_LOOKED: Look = { signedIn: null, models: [], problem: null };
const SLOW: Look = { ...NOT_LOOKED, problem: 'It has not answered yet. Look again in a minute.' };
type Kept = { until: number; known: Look | undefined; shown: Promise<Look> };
type Run = { kind: string; id: string; controller: AbortController; done: Promise<unknown> };
export type AgentInstallRefusal = InstallRefusal | 'in_use' | 'removing' | 'disabled';
type Login = { view: LoginView; controller: AbortController; done: Promise<void> };
type Install = { view: InstallView; controller: AbortController; done: Promise<void> };

type Sandbox = { args: (command?: string[]) => string[]; env: Record<string, string>; key: string | undefined; call: string; signal: AbortSignal };

export type AgentView = Look & {
  disabled: boolean;
  configuration?: ReturnType<typeof configurationOf>;
  provider: string; name: string; brand: string; description: string; website: string | null; isCustom: boolean;
  path: string | null; version: string | null; worksSignedOut: boolean; plan: null; usesApiKey: boolean;
  methods: LoginMethod[]; keyName: string | null; login: null; install: { command: string; run: InstallView | null } | null;
};

const methodsOf = ({ signIn }: Agent): LoginMethod[] => (signIn ? [signIn.isRemote ? 'device' : 'browser'] : []);

/** The coding agents that speak the Agent Client Protocol. agentd uses each one only as a model: it runs in a sandbox, without its own tools. */
export class AcpAgents {
  readonly #catalog: AgentCatalog;
  readonly #home: string;
  readonly #runner: CliRunner;
  readonly #accounts: ProviderAccounts;
  readonly #logins = new Map<string, Login>();
  readonly #adding = new Set<string>();
  readonly #installs = new Map<string, Install>();
  readonly #looks = new Map<string, Kept>();
  readonly #runs = new Set<Run>();
  /** The agents and accounts that are being removed. Nothing may start with them. */
  readonly #leaving = new Set<string>();
  readonly #own: string[];
  #closed = false;

  constructor(home: string, runner: CliRunner, accounts: ProviderAccounts, workspace = home) {
    this.#own = [home, workspace];
    this.#catalog = new AgentCatalog(home, this.#own);
    this.#home = home;
    this.#runner = runner;
    this.#accounts = accounts;
  }

  has = (kind: string): boolean => isAgentKind(kind) && this.#catalog.find(kind) !== undefined;

  #find(kind: string): Agent {
    const agent = this.#catalog.find(kind);
    if (!agent) throw new Error('Skydocked does not have this agent any more.');
    return agent;
  }

  views(): Promise<AgentView[]> {
    return Promise.all(this.#catalog.list().map((agent) => this.#view(agent)));
  }

  async #view(listed: Agent): Promise<AgentView> {
    const provider = kindOf(listed);
    this.#accounts.settle(provider, false);
    const hasAccount = this.#accounts.hasOthers(provider);
    let problem: string | null = null;
    let program: Program | null = null;
    try {
      if (listed.disabled) problem = 'Disabled on this computer. Enable the agent to use it again.';
      else {
        program = programOf(this.#home, this.#own, listed);
        if (!program && listed.program) problem = 'Cannot find this program. Edit the agent and check its path.';
      }
    } catch (error) {
      problem = errorMessage(error);
    }
    const look = program && !this.#isInstalling(provider) && (hasAccount || listed.worksSignedOut || listed.isCustom) ? await this.#look(listed) : NOT_LOOKED;
    const agent = this.#catalog.find(provider) ?? listed;
    return {
      ...look, disabled: agent.disabled, configuration: configurationOf(agent), problem: problem ?? look.problem, provider, name: agent.name, brand: agent.brand, description: agent.description, website: agent.website, isCustom: agent.isCustom,
      path: program?.file ?? null, version: program && agent.version, worksSignedOut: agent.worksSignedOut, plan: null,
      usesApiKey: hasAccount && this.#accounts.savedKey(provider) !== undefined,
      methods: methodsOf(agent), keyName: agent.key?.name ?? null, login: null,
      install: agent.program || agent.disabled ? null : { command: agent.npm ? `npm install ${agent.npm.packages.join(' ')}` : (agent.builds?.[process.arch as 'x64']?.url ?? ''), run: this.#installs.get(provider)?.view ?? null },
    };
  }

  /** An agent takes seconds to start, so its answer is kept. A slow one goes on in the background, and must not hold up the others. */
  #look(agent: Agent): Promise<Look> {
    const kind = kindOf(agent);
    const key = `${kind} ${this.#accounts.defaultOf(kind)}`;
    const kept = this.#looks.get(key);
    if (kept && Date.now() < kept.until) return kept.shown;
    const known = kept?.known;
    const answer = this.#ask(agent);
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<Look>((resolve) => { timer = setTimeout(resolve, known ? NEXT_LOOK_MS : FIRST_LOOK_MS, known ?? SLOW); });
    const entry: Kept = { until: Number.POSITIVE_INFINITY, known, shown: Promise.race([answer, late]) };
    this.#looks.set(key, entry);
    void answer.then((look) => {
      clearTimeout(timer);
      Object.assign(entry, { known: look, shown: answer, until: Date.now() + (look.problem === null ? KEPT_MS : FAILURE_KEPT_MS) });
    });
    return entry.shown;
  }

  async #ask(agent: Agent, account?: string): Promise<Look> {
    try {
      const { models, method } = await this.#with(agent, account, LOOK_MS, new AbortController().signal, async (connection) => {
        const about = await initialize(connection);
        const method = about.authMethods?.find(({ type }) => type === 'agent')?.id;
        const models = await openSession(connection, about, agent.directory).then((session) => session.models, (error: unknown) => {
          if (agent.isCustom && method) this.#catalog.learn(agent, { signIn: { method, isRemote: false }, worksSignedOut: false });
          throw error;
        });
        return { models, method };
      });
      if (agent.isCustom && !this.#accounts.hasOthers(kindOf(agent))) {
        this.#catalog.learn(agent, { signIn: method === undefined ? undefined : { method, isRemote: false }, worksSignedOut: true });
      }
      return { signedIn: true, models: models.filter(({ id }) => ModelName.safeParse(id).success), problem: null };
    } catch (error) {
      const refused = this.#explain(error, agent, account);
      if (refused instanceof AccessRefused) return { signedIn: false, models: [], problem: refused.trouble === 'api_key' ? refused.message : null };
      return { signedIn: null, models: [], problem: refused.message };
    }
  }

  #access(agent: Agent, account?: string): Access {
    const kind = kindOf(agent);
    return { agent, key: this.#accounts.savedKey(kind, account)?.value, hasAccount: (account ?? this.#accounts.defaultOf(kind)) !== PRIMARY };
  }

  /** The keys can be locked, or the account gone, by the time that something fails. */
  #explain(error: unknown, agent: Agent, account?: string): Error {
    let access: Access = { agent, key: undefined, hasAccount: true };
    try {
      access = this.#access(agent, account);
    } catch {
      // `error` says why.
    }
    return explain(error, access);
  }

  #with<T>(agent: Agent, account: string | undefined, timeoutMs: number, signal: AbortSignal, use: (connection: Connection) => Promise<T>): Promise<T> {
    return this.#inSandbox(agent, account, signal, ({ args, env, key, signal: either }) =>
      Connection.with((options) => this.#runner.run('bwrap', args(), { cleanEnv: true, env, timeoutMs, ...options }), either, use, key));
  }

  async #inSandbox<T>(agent: Agent, account: string | undefined, signal: AbortSignal, use: (sandbox: Sandbox) => Promise<T>): Promise<T> {
    const kind = kindOf(agent);
    const id = account ?? this.#accounts.defaultOf(kind) ?? PRIMARY;
    if (this.#leaving.has(kind) || this.#leaving.has(id)) throw new Error('it is being removed');
    if (this.#isInstalling(kind)) throw new Error('it is being installed');
    const current = this.#find(kind);
    if (current.disabled) throw new Error('This agent is disabled. Enable it in Providers first.');
    if (current.program !== agent.program || current.npm !== agent.npm) throw new Error('The agent changed. Try again.');
    const program = programOf(this.#home, this.#own, agent);
    if (!program) throw new Error(`${agent.name} is not installed: install it in Settings, Providers`);
    const profile = this.#accounts.profile(kind, account);
    const key = this.#accounts.savedKey(kind, account)?.value;
    const env: Record<string, string> = agent.key && key ? { [agent.key.variable]: key } : {};
    const controller = new AbortController();
    const done = this.#runner.withFolder((call) => use({
      args: (command) => sandboxed({ ...program, args: command ?? program.args, directory: agent.directory }, call, profile), env, key, call, signal: AbortSignal.any([signal, controller.signal]),
    }));
    const run: Run = { kind, id, controller, done };
    this.#runs.add(run);
    try {
      return await done;
    } finally {
      this.#runs.delete(run);
    }
  }

  /** Stops what runs with an agent or an account, and keeps it stopped until `remove` is done. A program that still runs could write into the folder that `remove` deletes. */
  async #takeAway<T>(name: string, remove: () => Promise<T>): Promise<T> {
    if (this.#leaving.has(name)) throw new Error('This is already being removed.');
    this.#leaving.add(name);
    try {
      const runs = [...this.#runs].filter(({ kind, id }) => kind === name || id === name);
      for (const { controller } of runs) controller.abort(new Error('its account was removed'));
      await Promise.allSettled(runs.map(({ done }) => done));
      return await remove();
    } finally {
      this.#leaving.delete(name);
    }
  }

  #isInstalling = (kind: string) => this.#installs.get(kind)?.view.state === 'pending';

  provider(kind: string, account: string | undefined, model: string | undefined): Provider {
    const agent = this.#find(kind);
    const access = this.#access(agent, account);
    if (!access.hasAccount && !agent.worksSignedOut && !agent.isCustom) throw new AccessRefused('no_account', `${agent.name} needs an account: add one in Settings, Providers`);
    return new AcpProvider(access, (signal, use) => this.#with(agent, account, TURN_MS, signal, use), model);
  }

  async add(input: NewAgent): Promise<string> {
    if (!input.provider && !('action' in input)) return kindOf(this.#catalog.add(input));
    const kind = input.provider;
    if (!kind) throw new Error('Choose an agent.');
    await this.manage(kind, 'action' in input ? { action: input.action } : { action: 'edit', config: input });
    return kind;
  }

  async manage(kind: string, input: AgentAction) {
    const agent = this.#find(kind);
    if (!agent.isCustom) throw new Error('Choose an agent that you added.');
    if (input.action === 'test') {
      const result = await this.#with(agent, undefined, LOOK_MS, new AbortController().signal, async (connection) => {
        const session = await openSession(connection, await initialize(connection), agent.directory);
        return { models: session.models.length, images: session.takesImages };
      }).catch((error: unknown) => { throw this.#explain(error, agent); });
      this.forget(kind);
      return result;
    }
    if (this.#adding.has(kind) || this.#leaving.has(kind) || this.#isInstalling(kind) || [...this.#runs].some((run) => run.kind === kind)) {
      throw new Error('Wait for this agent to finish or stop it first.');
    }
    if (input.action === 'edit') {
      if (this.#accounts.list(kind, null).length) throw new Error('Remove this agent’s accounts before editing it, or add a separate agent.');
      this.#catalog.edit(agent, input.config);
      this.#installs.delete(kind);
    } else {
      this.#catalog.disable(agent, input.action === 'disable');
    }
    this.forget(kind);
    return {};
  }

  async removeCustom(kind: string): Promise<void> {
    const agent = this.#find(kind);
    if (this.#adding.has(kind)) throw new Error('Wait for this agent’s account to finish saving.');
    if (!agent.isCustom) throw new Error('Only an agent that you added can be removed.');
    await this.#takeAway(kind, async () => {
      await this.cancelInstall(kind);
      for (const { id } of this.#accounts.list(kind, null)) await this.change(kind, { action: 'remove', id });
      this.#catalog.remove(agent);
      this.forget(kind);
      this.#installs.delete(kind);
      removeAgent(this.#home, agent);
    });
  }

  loginOf(account: string): LoginView | null {
    return this.#logins.get(account)?.view ?? null;
  }

  async change(kind: string, input: AccountAction): Promise<{ id: string; login: LoginView | null }> {
    const agent = this.#find(kind);
    if (agent.disabled && !['remove', 'cancel', 'status'].includes(input.action)) throw new Error('This agent is disabled.');
    if (input.action === 'restore') throw new Error('This agent has no sign-in outside Skydocked.');
    if (input.action === 'add' || input.action === 'rename' || input.action === 'replace' || input.action === 'default') {
      if ('value' in input && input.value && !agent.key) throw new Error(`${agent.name} takes no API key. Sign in instead.`);
      if (input.action === 'add') {
        if (!programOf(this.#home, this.#own, agent)) throw new Error(`Install ${agent.name} first.`);
        if (!input.value && (!input.method || !methodsOf(agent).includes(input.method))) throw new Error('Choose a supported sign-in method or enter an API key.');
        if (input.value && input.method) throw new Error('Choose either a sign-in or an API key.');
      }
      if (this.#leaving.has(kind) || this.#adding.has(kind)) throw new Error('This agent is changing. Try again.');
      this.#adding.add(kind);
      let id: string;
      try {
        id = await this.#accounts.change(kind, input, null);
      } finally {
        this.#adding.delete(kind);
      }
      this.forget(kind);
      if (input.action !== 'add' || input.value) {
        this.#accounts.settle(kind, false);
        return { id, login: null };
      }
      return { id, login: this.#signIn(agent, id) };
    }
    const { id } = input;
    const login = this.#logins.get(id);
    if (input.action === 'remove') {
      if (login?.view.state === 'pending') throw new Error('Cancel the sign-in before removing this account.');
      await this.#takeAway(id, () => this.#accounts.remove(kind, id));
      this.#logins.delete(id);
      this.#accounts.settle(kind, false);
      this.forget(kind);
      return { id, login: null };
    }
    this.#accounts.profile(kind, id);
    if (input.action === 'submit') throw new Error('No sign-in is waiting for a code.');
    if (input.action === 'login') {
      if (!methodsOf(agent).includes(input.method)) throw new Error('Choose a supported sign-in method.');
      if (login?.view.state === 'pending') throw new Error('A sign-in for this account is already waiting.');
      return { id, login: this.#signIn(agent, id) };
    }
    if (input.action === 'cancel' && login) {
      login.controller.abort();
      await login.done;
      if (this.#accounts.isNew(id)) {
        await this.#takeAway(id, () => this.#accounts.remove(kind, id));
        this.#logins.delete(id);
      }
    }
    return { id, login: login?.view ?? null };
  }

  #signIn(agent: Agent, id: string): LoginView {
    if (this.#closed) throw new Error('Skydocked is stopping.');
    const login: Login = {
      view: { state: 'pending', method: methodsOf(agent)[0] ?? 'browser', url: null, code: null, acceptsCode: false, error: null, startedAt: new Date().toISOString() },
      controller: new AbortController(),
      done: Promise.resolve(),
    };
    this.#logins.set(id, login);
    login.done = this.#follow(agent, id, login);
    return login.view;
  }

  async #follow(agent: Agent, id: string, login: Login): Promise<void> {
    const signal = AbortSignal.any([login.controller.signal, AbortSignal.timeout(LOGIN_MS)]);
    const kind = kindOf(agent);
    let ended: Pick<LoginView, 'state' | 'error'>;
    try {
      await this.#inSandbox(agent, id, signal, async (sandbox) => {
        const decoder = new StringDecoder();
        let output = '';
        let shown = '';
        const show = () => {
          const text = `${openedLinks(sandbox.call)}${stripVTControlCharacters(output)}\n`;
          if (text === shown) return;
          shown = text;
          login.view.url = signInUrl(text, agent.signIn?.domains);
          login.view.code = deviceCode(text);
        };
        const timer = setInterval(show, LINK_EVERY_MS);
        const onOutput = (chunk: Buffer) => { if (output.length < 8 * OUTPUT_LIMIT) output += decoder.write(chunk); };
        try {
          await this.#authenticate(agent, sandbox, onOutput);
        } finally {
          clearInterval(timer);
        }
      });
      // Some agents report success although nobody signed in.
      const look = await this.#ask(agent, id);
      ended = look.signedIn ? { state: 'completed', error: null } : { state: 'failed', error: look.problem ?? `${agent.name} still has no account` };
    } catch (error) {
      ended = login.controller.signal.aborted ? { state: 'cancelled', error: null }
        : signal.aborted ? { state: 'timed_out', error: 'nobody finished the sign-in in time' }
          : { state: 'failed', error: this.#explain(error, agent, id).message };
    }
    if (ended.state === 'completed') {
      this.#accounts.confirm(kind, id);
      this.#accounts.settle(kind, false);
      this.forget(kind);
    }
    login.view = { ...login.view, ...ended, url: null, code: null };
  }

  async #authenticate(agent: Agent, { args, env, key, signal }: Sandbox, onOutput: (chunk: Buffer) => void): Promise<void> {
    const { method, command } = agent.signIn ?? {};
    if (command) {
      // Its input stays open, because an agent can take the end of it for a cancel.
      const { outcome } = await this.#runner.run('bwrap', args(command), { cleanEnv: true, env, feed: () => {}, onOutput, timeoutMs: LOGIN_MS, signal });
      signal.throwIfAborted();
      if (outcome.kind !== 'exited' || outcome.code !== 0) throw new Error('the sign-in stopped before it was done');
      return;
    }
    await Connection.with((options) => this.#runner.run('bwrap', args(), { cleanEnv: true, env, timeoutMs: LOGIN_MS, ...options, onOutput: (chunk, from) => {
      if (from === 'stderr') onOutput(chunk);
      options.onOutput(chunk, from);
    } }), signal, async (connection) => {
      await initialize(connection);
      await connection.request('authenticate', { methodId: method }, z.unknown());
    }, key);
  }

  installOf = (kind: string): InstallView | null => this.#installs.get(kind)?.view ?? null;

  install(kind: string): InstallView | AgentInstallRefusal {
    const agent = this.#find(kind);
    if (agent.disabled) return 'disabled';
    if (this.#closed) return 'stopping';
    if (this.#leaving.has(kind)) return 'removing';
    if (this.#isInstalling(kind)) return 'running';
    if ([...this.#runs].some((run) => run.kind === kind)) return 'in_use';
    const install: Install = { view: { state: 'pending', output: '', error: null, startedAt: new Date().toISOString() }, controller: new AbortController(), done: Promise.resolve() };
    this.#installs.set(kind, install);
    const { signal } = install.controller;
    const onOutput = (chunk: Buffer) => { install.view.output = stripVTControlCharacters(install.view.output + chunk.toString()).slice(-OUTPUT_LIMIT); };
    install.done = installAgent(this.#home, agent, this.#runner, signal, onOutput).then(
      () => { this.forget(kind); install.view = { ...install.view, state: 'completed' }; },
      (error: unknown) => { install.view = { ...install.view, ...(signal.aborted ? { state: 'cancelled' } : { state: 'failed', error: errorMessage(error) }) }; },
    );
    return install.view;
  }

  async cancelInstall(kind: string): Promise<InstallView | null> {
    const install = this.#installs.get(kind);
    if (install?.view.state !== 'pending') return null;
    install.controller.abort();
    await install.done;
    return install.view;
  }

  forget(kind: string): void {
    for (const key of this.#looks.keys()) if (key.startsWith(`${kind} `)) this.#looks.delete(key);
  }

  async close(): Promise<void> {
    this.#closed = true;
    const running = [...this.#logins.values(), ...this.#installs.values()];
    for (const { controller } of running) controller.abort();
    await Promise.all(running.map(({ done }) => done));
  }
}
