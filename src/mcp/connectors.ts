import { isDeepStrictEqual } from 'node:util';
import { setTimeout as sleep } from 'node:timers/promises';
import { StreamableHTTPClientTransport } from '@modelcontextprotocol/sdk/client/streamableHttp.js';
import { OAUTH_ERRORS } from '@modelcontextprotocol/sdk/server/auth/errors.js';
import type { FetchLike, Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { isJSONRPCRequest } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import type { Config } from '../config.js';
import { SLACK_SERVER } from '../connectors/slack/tools.js';
import { isGoogleServer } from '../google/services.js';
import { errorMessage, type Logger } from '../logger.js';
import { checkBeforeSend, openStdio, readOnlyNames, serverEnv, type ListedTool, type McpServers } from '../mcp.js';
import { ownerEnv } from '../process.js';
import { MIN_SECRET_LENGTH, OLD_HIDDEN_MS, type Secrets } from '../secrets.js';
import { callbackAddress, CONNECTOR_CALLBACK_PATH } from './callback.js';
import { SIGN_IN_COMMANDS, type CliAccounts, type CliProgram } from './cli-accounts.js';
import { guarded, sendWithoutRedirect, withHeader, withTimeLimit } from './fetch.js';
import { beginGitHub, githubApp, installations, installUrl, refreshGitHub } from './github-app.js';
import { githubLogin } from './github-login.js';
import { beginLogin, refreshGrant, SignInNeeded, type PendingLogin } from './oauth.js';
import { GITHUB_URL, presetView, valuesSchema, type Preset } from './presets.js';
import { openService, vercelService } from './services.js';
import { ConnectorName, isPrivateUrl, oauth, secretsOf, SecretText, ServerInput, TAILNET_CONNECTOR, type Connector, type ConnectorServer, type ConnectorStore, type Grant, type HttpServer, type OAuth, type StdioServer, type TailnetServer, type TokenAuth } from './store.js';
import { tailnetService } from './tailnet-tools.js';
import { Tailnets, type TailnetsDeps } from './tailnets.js';

const CALL_TIMEOUT_MS = 60_000;
const STDIO_CONNECT_TIMEOUT_MS = 30_000;
const CLI_CONNECT_TIMEOUT_MS = 30_000;
const TAILNET_CONNECT_TIMEOUT_MS = 30_000;
const HTTP_CONNECT_TIMEOUT_MS = 15_000;
const LOGIN_TIMEOUT_MS = 15 * 60_000;
const RENEW_BEFORE_MS = 60_000;
const MAX_RECENT_RENEWALS = 20;
const MAX_SAVE_WAIT_MS = 3_000;
const MAX_ERROR_LENGTH = 500;
const LOGIN_EXPIRED = 'the sign-in took too long; start it again';
const LOGIN_REPLACED = 'this sign-in was replaced or cancelled';
const NOT_FROM_HOME = 'Skydocked Home cannot use custom apps or command-line sign-ins. Set them up on the computer that runs Home.';
const CHANGED = 'the connector changed during this request; try again';
const MIN_CHECK_GAP_MS = 5_000;
export const MAX_TOOL_ERRORS = 10;

export const AddConnector = z.union([
  z.strictObject({ preset: z.string(), values: z.record(z.string(), z.string()) }),
  z.strictObject({ preset: z.string(), cli: z.literal(true) }),
  z.strictObject({ name: ConnectorName, server: ServerInput }),
]);
export const UpdateConnector = z.strictObject({
  enabled: z.boolean().optional(),
  safe: z.record(z.string(), z.boolean()).optional(),
  token: SecretText.optional(),
  defaultAccount: z.string().optional(),
});

export class ConnectorProblem extends Error {
  readonly kind: 'missing' | 'refused' | 'conflict' | 'invalid' | 'unreachable';
  constructor(kind: ConnectorProblem['kind'], message: string) {
    super(message);
    this.kind = kind;
  }
}

type Live = {
  status: 'connecting' | 'connected' | 'needs_sign_in' | 'error';
  error: string | null;
  tools: ListedTool[] | null;
  token?: string;
  checkedAt: number | null;
  latencyMs: number | null;
  checking: Promise<void> | null;
};
type ToolError = { at: string; tool: string; message: string };
type Login = {
  github?: { controller: AbortController; attempt: string | undefined; userCode?: string; install?: string };
  expiresAt: number;
  error: string | null;
  pending: PendingLogin | null;
};

function shouldRenew({ tokens, expiresAt }: OAuth): boolean {
  if (tokens?.refresh_token === undefined || tokens.expires_in === undefined || expiresAt === undefined) return false;
  return expiresAt - Date.now() < Math.min(RENEW_BEFORE_MS, tokens.expires_in * 500);
}

function describe(error: unknown): string {
  const cause = error instanceof Error && error.cause instanceof Error ? error.cause.message : '';
  return [errorMessage(error), cause].filter(Boolean).join(': ');
}

async function request(input: string | URL, init?: RequestInit): Promise<Response> {
  if (typeof init?.body === 'string' && isJSONRPCRequest(JSON.parse(init.body))) checkBeforeSend();
  return guarded(await fetch(input, init));
}

function connectTimeoutOf(server: ConnectorServer): number {
  if (server.type === 'stdio') return STDIO_CONNECT_TIMEOUT_MS;
  if (server.type === 'tailnet') return TAILNET_CONNECT_TIMEOUT_MS;
  return server.auth.type === 'cli' ? CLI_CONNECT_TIMEOUT_MS : HTTP_CONNECT_TIMEOUT_MS;
}

function withToken(server: ConnectorServer, token: string): ConnectorServer {
  if (server.type === 'service' && server.auth.type === 'token') return { ...server, auth: { ...server.auth, token } };
  if (server.type === 'http' && server.auth.type === 'token') return { ...server, auth: { ...server.auth, token } };
  throw new ConnectorProblem('conflict', 'this connector does not use a token');
}

const runsProgram = (server: ConnectorServer) => server.type === 'stdio' || ('auth' in server && server.auth.type === 'cli');
const servesHome = ({ preset, server }: Connector) => preset !== undefined && !runsProgram(server);

const signInOf = (name: string) => `${name} sign-in`;
const ghOf = (name: string) => `${name} gh`;
const headerValue = ({ header, token }: TokenAuth) => (header.toLowerCase() === 'authorization' ? `Bearer ${token}` : token);

function serverView(server: Exclude<ConnectorServer, TailnetServer>) {
  if (server.type === 'stdio') {
    const { type, command, args, env, secretEnv } = server;
    return { type, command, args, env: Object.keys(env), secretEnv: Object.keys(secretEnv) };
  }
  if (server.type === 'service') {
    const { type, service, url, auth } = server;
    return { type, url, auth: auth.type === 'token' ? { type: auth.type, hasToken: true } : { type: auth.type, program: service } };
  }
  const { type, url, auth } = server;
  if (auth.type === 'none' || auth.type === 'cli') return { type, url, auth };
  if (auth.type === 'token') return { type, url, auth: { type: auth.type, header: auth.header, hasToken: true } };
  return {
    type, url,
    auth: {
      type: auth.type, hasClient: auth.ownClient, signedIn: auth.tokens !== undefined,
      ...(auth.account && { account: auth.account }),
      ...(auth.github && { installations: auth.github.installations }),
    },
  };
}

export class Connectors {
  readonly #config: Config;
  readonly #store: ConnectorStore;
  readonly #forgetGrants: ((name: string) => void) | undefined;
  readonly #mcp: McpServers;
  readonly #secrets: Secrets;
  readonly #log: Logger;
  readonly #presets: Preset[];
  readonly #cliAccounts: CliAccounts;
  readonly #tailnets: Tailnets;
  readonly #closing = new AbortController();
  readonly #hasOpenCall: (name: string, except?: string) => boolean;
  readonly #live = new Map<string, Live>();
  readonly #logins = new Map<string, Login>();
  readonly #renewals = new Map<string, { done: Promise<void> }>();
  readonly #renewedAt = new Map<string, number[]>();
  readonly #toolErrors = new Map<string, ToolError[]>();
  #origin = '';

  constructor(deps: {
    config: Config;
    store: ConnectorStore;
    forgetGrants?(name: string): void;
    mcp: McpServers;
    secrets: Secrets;
    log: Logger;
    presets: Preset[];
    cliAccounts: CliAccounts;
    tailnet?: Pick<TailnetsDeps, 'program' | 'openPage'> | undefined;
    /** Leaves out the calls to the tool `except`. */
    hasOpenCall(name: string, except?: string): boolean;
  }) {
    this.#config = deps.config;
    this.#store = deps.store;
    this.#forgetGrants = deps.forgetGrants;
    this.#mcp = deps.mcp;
    this.#secrets = deps.secrets;
    this.#log = deps.log;
    this.#presets = deps.presets;
    this.#cliAccounts = deps.cliAccounts;
    this.#hasOpenCall = deps.hasOpenCall;
    this.#tailnets = new Tailnets({
      ...deps.tailnet,
      config: deps.config,
      log: deps.log,
      accounts: () => this.#tailnetServer()?.accounts ?? [],
      save: (accounts) => this.#store.put(TAILNET_CONNECTOR, { ...this.#find(TAILNET_CONNECTOR), server: { type: 'tailnet', accounts } }),
      changed: () => {
        if (this.#live.has(TAILNET_CONNECTOR)) void this.#list(TAILNET_CONNECTOR);
      },
    });
    for (const [name, connector] of this.#store.entries()) this.#hide(name, secretsOf(connector));
  }

  start(origin: string): void {
    this.#origin = origin;
    this.#tailnets.forgetUnknown();
    for (const [name, { enabled }] of this.#store.entries()) if (enabled) this.#connect(name);
  }

  overview() {
    return this.#overview(this.#store.entries());
  }

  homeOverview() {
    return { ...this.#overview(this.#store.entries().filter(([, connector]) => servesHome(connector))), viaHome: true };
  }

  requireHomeAccess(name: string): void {
    const connector = this.#store.get(name);
    if (connector && !servesHome(connector)) throw new ConnectorProblem('refused', NOT_FROM_HOME);
  }

  addFromHome(input: z.infer<typeof AddConnector>) {
    if (!('values' in input)) throw new ConnectorProblem('refused', NOT_FROM_HOME);
    const { name } = this.#fromPreset(input);
    this.requireHomeAccess(name);
    return this.add(input);
  }

  #overview(entries: [string, Connector][]) {
    return this.#secrets.redactDeep({
      redirectUrl: this.#callbackAt(),
      presets: this.#presets.map(presetView),
      connectors: entries.map(([name, connector]) => this.#view(name, connector)),
    });
  }

  async inspectCli(program: CliProgram) {
    return this.#secrets.redactDeep(await this.#cliAccounts.inspect(program, this.#closing.signal));
  }

  githubSession() {
    const name = 'github';
    const connector = this.#store.get(name);
    const live = this.#live.get(name);
    const offline = () => new Error('GitHub is not connected; connect it in Settings > Connectors');
    if (!live || !connector?.enabled || connector.preset !== name || connector.server.type !== 'http' || connector.server.url !== GITHUB_URL) throw offline();
    const { auth } = connector.server;
    if (auth.type === 'none' || (auth.type === 'oauth' && !auth.tokens)) throw offline();
    const current = () => this.#isCurrent(name, live);
    const send: FetchLike = async (url, init) => {
      if (!current()) throw new Error(CHANGED);
      if (auth.type === 'cli') return this.#sendAsGh(name, url, init);
      if (auth.type === 'token') return request(url, withHeader(init, 'Authorization', 'Bearer ' + auth.token.replace(/^(?:Bearer|token) /i, '')));
      return this.#sendSignedIn(name, live, url, init);
    };
    return { current, send };
  }

  view(name: string) {
    return this.#secrets.redactDeep(this.#view(name, this.#find(name)));
  }

  add(input: z.infer<typeof AddConnector>) {
    const { name, server, preset } = 'preset' in input ? this.#fromPreset(input) : { ...input, preset: undefined };
    if (this.#isReserved(name)) throw new ConnectorProblem('conflict', `mcpServers in the config file already has a server named ${name}`);
    if (isGoogleServer(name)) throw new ConnectorProblem('conflict', `Skydocked uses the name ${name} for a Google service`);
    if (name === SLACK_SERVER) throw new ConnectorProblem('conflict', `Skydocked uses the name ${name} for Slack`);
    const current = this.#store.get(name)?.server.type;
    if (current !== undefined && (current === 'tailnet' || server.type === 'tailnet')) {
      if (current === server.type) return this.update(name, { enabled: true });
      throw new ConnectorProblem('conflict', `${name} is connected already; remove it first`);
    }
    this.#refuseOpenCall(name);
    const connector = { ...(preset !== undefined && { preset }), enabled: true, safeTools: [], server };
    // A replacement can have exactly the same tool names and a different operator.
    this.#forgetGrants?.(name);
    this.#hide(name, secretsOf(connector));
    this.#store.put(name, connector);
    this.#renewals.delete(name);
    this.#cancelLogin(name);
    this.#toolErrors.delete(name);
    this.#connect(name);
    return this.view(name);
  }

  update(name: string, { enabled, safe = {}, token, defaultAccount }: z.infer<typeof UpdateConnector>) {
    if (token !== undefined) this.#refuseOpenCall(name);
    if (defaultAccount !== undefined) {
      this.#findAccount(name, defaultAccount);
      this.#refuseOpenCall(name);
    }
    const connector = this.#find(name);
    const readOnly = readOnlyNames(this.#live.get(name)?.tools ?? []);
    const safeTools = new Set(connector.safeTools);
    for (const [tool, isSafe] of Object.entries(safe)) {
      if (!isSafe) safeTools.delete(tool);
      else if (readOnly.has(tool)) safeTools.add(tool);
      else if (!safeTools.has(tool)) throw new ConnectorProblem('invalid', 'only a tool that its server lists as read-only can run without asking');
    }
    const signedIn = token === undefined ? undefined : withToken(connector.server, token);
    if (defaultAccount !== undefined) this.#tailnets.setDefault(defaultAccount);
    const next = { ...connector, enabled: enabled ?? connector.enabled, safeTools: [...safeTools], server: signedIn ?? this.#find(name).server };
    this.#hide(name, secretsOf(next));
    this.#store.put(name, next);
    this.#mcp.withdraw(name, connector.safeTools.filter((tool) => !safeTools.has(tool)));
    if (enabled === false) this.#disconnect(name);
    else if (next.enabled && (!connector.enabled || token !== undefined)) this.#connect(name, connector.enabled);
    return this.view(name);
  }

  reconnect(name: string) {
    if (!this.#find(name).enabled) throw new ConnectorProblem('conflict', 'this connector is turned off; turn it on instead');
    this.#connect(name, true);
    return this.view(name);
  }

  remove(name: string): boolean {
    const connector = this.#store.get(name);
    if (!connector) return false;
    this.#forgetGrants?.(name);
    this.#store.remove(name);
    this.#renewals.delete(name);
    this.#toolErrors.delete(name);
    if (connector.server.type === 'tailnet') for (const { id } of connector.server.accounts) this.#tailnets.forget(id);
    this.#disconnect(name);
    return true;
  }

  removeAccount(name: string, id: string) {
    this.#findAccount(name, id);
    this.#refuseOpenCall(name);
    const server = this.#store.get(name)?.server;
    if (server?.type === 'tailnet' && server.accounts.length === 1) this.#forgetGrants?.(name);
    this.#tailnets.remove(id);
    return this.view(name);
  }

  /** Calls that overlap share one check, and a check that ended moments ago is not repeated, so an open page cannot flood a server. */
  async check(name: string) {
    if (!this.#find(name).enabled) throw new ConnectorProblem('conflict', 'this connector is turned off; turn it on instead');
    const live = this.#live.get(name);
    if (live && !(live.checkedAt !== null && Date.now() - live.checkedAt < MIN_CHECK_GAP_MS)) {
      await (live.checking ??= this.#check(name, live).finally(() => (live.checking = null)));
    }
    return this.view(name);
  }

  /** Without an account, a Tailscale sign-in adds one. With an account, it signs that one in again, maybe as someone else. */
  async startLogin(name: string, { account, attempt, callbackPort, isRemote = false }: { account?: string; attempt?: string | undefined; callbackPort?: number | undefined; isRemote?: boolean } = {}) {
    if (account !== undefined) {
      this.#findAccount(name, account);
      this.#refuseOpenCall(name);
    }
    if (this.#find(name).server.type === 'tailnet') {
      if (!this.#find(name).enabled) throw new ConnectorProblem('conflict', 'this connector is turned off; turn it on instead');
      await this.#tailnets.signIn(account, attempt, isRemote).catch((error: unknown) => {
        throw new ConnectorProblem('unreachable', `the sign-in could not start: ${this.#text(error)}`);
      });
      return this.view(name);
    }
    const { url, auth } = this.#oauthServer(name);
    const login: Login = { expiresAt: Date.now() + LOGIN_TIMEOUT_MS, error: null, pending: null };
    const { preset } = this.#find(name);
    const github = preset === 'github' && url === GITHUB_URL;
    if (github || preset === 'vercel') this.#refuseOpenCall(name);
    if (github && !this.#find(name).enabled) throw new ConnectorProblem('conflict', 'turn on GitHub before signing in');
    this.#cancelLogin(name);
    this.#logins.set(name, login);
    try {
      if (github) await this.#startGitHub(name, login, this.#callbackAt(callbackPort), attempt);
      // The user gave the service the address of the daemon for a client of their own, and the service may compare the port.
      else login.pending = await beginLogin(url, auth, this.#callbackAt(auth.ownClient ? undefined : callbackPort), (secrets) => this.#hide(signInOf(name), secrets));
    } catch (error) {
      if (this.#logins.get(name) !== login) throw new ConnectorProblem('conflict', LOGIN_REPLACED);
      login.error = this.#text(error);
      throw new ConnectorProblem('unreachable', `the sign-in could not start: ${login.error}`);
    }
    if (this.#logins.get(name) !== login) throw new ConnectorProblem('conflict', LOGIN_REPLACED);
    return this.view(name);
  }

  async #startGitHub(name: string, login: Login, redirectUrl: string, attempt?: string): Promise<void> {
    const controller = new AbortController();
    login.github = { controller, attempt };
    const app = githubApp();
    if (app) {
      login.pending = await beginGitHub(app, redirectUrl, controller.signal);
      return;
    }
    const device = await githubLogin(controller.signal);
    if (this.#logins.get(name) !== login) return;
    login.github.userCode = device.userCode;
    const lifetime = Math.min(LOGIN_TIMEOUT_MS, device.expiresIn * 1000);
    login.expiresAt = Date.now() + lifetime;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(lifetime)]);
    void device.poll(signal)
      .then((grant) => {
        if (this.#logins.get(name) !== login) return;
        if (signal.aborted || Date.now() >= login.expiresAt) throw new Error(LOGIN_EXPIRED);
        this.#refuseOpenCall(name);
        this.#completeLogin(name, grant);
        this.#connect(name, true);
      })
      .catch((error: unknown) => {
        login.error = signal.aborted ? LOGIN_EXPIRED : this.#text(error);
      });
  }

  #cancelLogin(name: string, attempt?: string): boolean {
    const github = this.#logins.get(name)?.github;
    if (github && attempt !== undefined && attempt !== github.attempt) return false;
    github?.controller.abort();
    return this.#logins.delete(name);
  }

  cancelLogin(name: string, attempt?: string) {
    const { server } = this.#find(name);
    if (!(server.type === 'tailnet' ? this.#tailnets.cancelSignIn(attempt) : this.#cancelLogin(name, attempt))) throw new ConnectorProblem('conflict', 'no sign-in for this connector is waiting');
    return this.view(name);
  }

  async finishLogin(answer: URLSearchParams, only?: string): Promise<string> {
    const state = answer.get('state');
    const [name, login] = [...this.#logins].find(([, { pending }]) => pending?.state === state) ?? [];
    if (name === undefined || !login?.pending || (only !== undefined && only !== name)) throw new ConnectorProblem('conflict', 'this address does not belong to a sign-in that is waiting');
    const { pending } = login;
    login.pending = null;
    try {
      if (Date.now() > login.expiresAt) throw new Error(LOGIN_EXPIRED);
      const code = login.github ? answer.get('tokens') : answer.get('code');
      if (login.github && (answer.get('provider') !== 'github' || answer.has('error') || !code)) {
        throw new Error('GitHub sign-in was denied or expired. Sign in again.');
      }
      const refusal = answer.get('error') ?? '';
      if (!code) throw new Error(`the server refused the sign-in: ${Object.hasOwn(OAUTH_ERRORS, refusal) ? refusal : 'it sent no code'}`);
      if (!login.github && code.length >= MIN_SECRET_LENGTH) this.#hide(signInOf(name), [code]);
      const grant = await pending.finish(code);
      if (this.#logins.get(name) !== login) throw new Error(LOGIN_REPLACED);
      if (Date.now() >= login.expiresAt) throw new Error(LOGIN_EXPIRED);
      if (login.github && grant.github && grant.tokens && !grant.github.installations.length) {
        login.github.install = installUrl(grant.github.slug);
        void this.#waitForInstallation(name, login, grant, login.github.controller.signal);
        return name;
      }
      if (login.github || this.#find(name).preset === 'vercel') this.#refuseOpenCall(name);
      this.#completeLogin(name, grant);
    } catch (error) {
      login.error = this.#text(error);
      throw new ConnectorProblem('invalid', login.error);
    }
    if (this.#find(name).enabled) this.#connect(name, true);
    return name;
  }

  async finishBrowserLogin(answer: URLSearchParams) {
    const name = await this.finishLogin(answer);
    return this.#logins.get(name)?.github?.install ?? null;
  }

  async #waitForInstallation(name: string, login: Login, grant: Grant, signal: AbortSignal) {
    if (!grant.github || !grant.tokens) return;
    try {
      while (Date.now() < login.expiresAt) {
        await sleep(3000, undefined, { signal, ref: false });
        const active = await installations(grant.github.slug, grant.tokens.access_token, signal);
        if (this.#logins.get(name) !== login) return;
        if (!active.length) continue;
        if (Date.now() >= login.expiresAt) break;
        this.#refuseOpenCall(name);
        grant.github.installations = active;
        this.#completeLogin(name, grant);
        this.#connect(name, true);
        return;
      }
      login.error = LOGIN_EXPIRED;
    } catch (error) {
      login.error = this.#text(error);
    }
  }

  #completeLogin(name: string, grant: Grant): void {
    this.#saveGrant(name, grant);
    this.#renewals.delete(name);
    this.#logins.delete(name);
  }

  async close(): Promise<void> {
    this.#closing.abort(new Error('the daemon is stopping'));
    for (const name of this.#logins.keys()) this.#cancelLogin(name);
    const saving = Promise.allSettled([...this.#renewals.values()].map(({ done }) => done));
    await Promise.race([Promise.all([saving, this.#tailnets.close()]), sleep(MAX_SAVE_WAIT_MS, undefined, { ref: false })]);
    this.#store.close();
  }

  #view(name: string, { preset, enabled, server, safeTools }: Connector) {
    const live = this.#live.get(name);
    const { status, error, tools } = live ?? { status: 'disabled', error: null, tools: null };
    return {
      name,
      preset: preset ?? null,
      enabled,
      server: server.type === 'tailnet' ? { type: server.type, accounts: this.#tailnets.view() } : serverView(server),
      status,
      error,
      toolCount: status === 'connected' && tools ? tools.length : null,
      tools: (tools ?? []).map((tool) => ({ ...tool, safe: safeTools.includes(tool.name) })),
      login: server.type === 'tailnet' ? this.#tailnets.signInView() : this.#loginView(name),
      health: {
        checkedAt: live?.checkedAt ? new Date(live.checkedAt).toISOString() : null,
        latencyMs: status === 'connected' ? (live?.latencyMs ?? null) : null,
        toolErrors: this.#toolErrors.get(name) ?? [],
      },
    };
  }

  #loginView(name: string) {
    const login = this.#logins.get(name);
    if (!login) return null;
    const error = login.error ?? (Date.now() > login.expiresAt ? LOGIN_EXPIRED : null);
    if (!error && login.github?.install) return { state: 'pending', phase: 'install', url: login.github.install, error };
    if (!error && login.github && login.pending) return { state: 'pending', phase: 'authorize', url: login.pending.url, error };
    if (!error && login.github?.userCode) return { state: 'pending', url: 'https://github.com/login/device', userCode: login.github.userCode, error };
    return { state: error === null ? 'pending' : 'failed', url: error === null ? (login.pending?.url ?? null) : null, error };
  }

  #fromPreset(input: { preset: string; values: Record<string, string> } | { preset: string; cli: true }) {
    const preset = this.#presets.find(({ id }) => id === input.preset);
    if (!preset) throw new ConnectorProblem('missing', 'there is no such preset');
    if ('values' in input) return { ...preset.build(valuesSchema(preset).parse(input.values)), preset: preset.id };
    if (!preset.cli) throw new ConnectorProblem('invalid', `${preset.label} cannot use the sign-in of a command-line tool`);
    return { name: preset.cli.name, server: preset.cli.server, preset: preset.id };
  }

  #find(name: string): Connector {
    const connector = this.#store.get(name);
    if (!connector) throw new ConnectorProblem('missing', 'there is no such connector');
    return connector;
  }

  #tailnetServer(): TailnetServer | null {
    const server = this.#store.get(TAILNET_CONNECTOR)?.server;
    return server?.type === 'tailnet' ? server : null;
  }

  #findAccount(name: string, id: string): void {
    const { server } = this.#find(name);
    if (server.type !== 'tailnet' || !server.accounts.some((account) => account.id === id)) throw new ConnectorProblem('missing', 'there is no such account');
  }

  /** A call that waits for an approval must not run with the account of a later token or default. */
  #refuseOpenCall(name: string, except?: string): void {
    if (this.#hasOpenCall(name, except)) throw new ConnectorProblem('conflict', `a chat still has an open call to ${name}; answer it or stop that chat first`);
  }

  #oauthServer(name: string): HttpServer & { auth: OAuth } {
    const { server } = this.#find(name);
    if (server.type !== 'http' || server.auth.type !== 'oauth') throw new ConnectorProblem('conflict', 'this connector does not sign in with OAuth');
    return { ...server, auth: server.auth };
  }

  #callbackAt(port?: number): string {
    return callbackAddress(this.#origin, CONNECTOR_CALLBACK_PATH, port);
  }

  #isReserved = (name: string) => Object.hasOwn(this.#config.mcpServers, name);
  /** A server in the config file keeps its name, so listing that name would start that server and not the app. */
  #list = async (name: string) => {
    if (!this.#isReserved(name)) await this.#mcp.list(name);
  };
  #hide = (name: string, values: string[]) => this.#secrets.hideRotating(`connector ${name}`, values);
  #text = (error: unknown) => this.#secrets.redact(describe(error)).slice(0, MAX_ERROR_LENGTH);

  #isCurrent = (name: string, live: Live) => this.#live.get(name) === live;

  async #check(name: string, live: Live): Promise<void> {
    const started = performance.now();
    const { server } = this.#find(name);
    if (server.type === 'http' && server.auth.type === 'oauth' && server.auth.github) {
      try {
        await this.#checkGitHub(name, server.auth.github.slug, live);
      } catch (error) {
        if (!this.#isCurrent(name, live)) return;
        this.#fail(live, error);
        live.checkedAt = Date.now();
        live.latencyMs = null;
        return;
      }
    }
    if (!this.#isCurrent(name, live)) return;
    await this.#list(name);
    if (!this.#isCurrent(name, live)) return;
    live.checkedAt = Date.now();
    live.latencyMs = live.status === 'connected' ? Math.round(performance.now() - started) : null;
  }

  async #checkGitHub(name: string, slug: string, live: Live) {
    const active = await installations(slug, this.githubSession().send, this.#closing.signal);
    if (!this.#isCurrent(name, live)) return;
    const { auth } = this.#oauthServer(name);
    if (!auth.github) return;
    if (!active.length) {
      this.#dropGitHub(name);
      return;
    }
    if (!isDeepStrictEqual(active, auth.github.installations)) {
      this.#saveGrant(name, { ...auth, github: { ...auth.github, installations: active } });
    }
  }

  #dropGitHub(name: string) {
    this.#renewals.delete(name);
    this.#saveGrant(name, {});
    if (this.#find(name).enabled && !this.#closing.signal.aborted) this.#connect(name);
  }

  #recordToolError(name: string, tool: string, message: string): void {
    const latest = { at: new Date().toISOString(), tool, message: this.#text(message) };
    this.#toolErrors.set(name, [latest, ...(this.#toolErrors.get(name) ?? [])].slice(0, MAX_TOOL_ERRORS));
  }

  #connect(name: string, keepsCalls = false): void {
    const { server } = this.#find(name);
    const live: Live = { status: 'connecting', error: null, tools: null, checkedAt: null, latencyMs: null, checking: null };
    this.#live.set(name, live);
    if (this.#isReserved(name)) return this.#fail(live, new Error(`mcpServers in the config file already has a server named ${name}`));
    if (server.type === 'tailnet') this.#tailnets.start();
    this.#mcp[keepsCalls ? 'replace' : 'put'](name, {
      timeoutMs: CALL_TIMEOUT_MS,
      connectTimeoutMs: connectTimeoutOf(server),
      isSafe: (tool) => (live.tools === null || readOnlyNames(live.tools).has(tool)) && (this.#store.get(name)?.safeTools.includes(tool) ?? false),
      open: () => this.#open(name, server, live),
      listed: (tools) => {
        Object.assign(live, { status: 'connected', error: null, tools });
        if (this.#isCurrent(name, live)) this.#dropUnsafe(name, tools);
      },
      failed: (error) => this.#fail(live, error),
      toolFailed: (tool, message) => this.#recordToolError(name, tool, message),
    });
    void this.#list(name);
  }

  #disconnect(name: string): void {
    if (!this.#isReserved(name)) this.#mcp.remove(name);
    if (name === TAILNET_CONNECTOR) this.#tailnets.stop();
    this.#live.delete(name);
    this.#cancelLogin(name);
  }

  #fail(live: Live, error: unknown): void {
    live.status = error instanceof SignInNeeded ? 'needs_sign_in' : 'error';
    live.error = this.#text(error);
  }

  #dropUnsafe(name: string, tools: ListedTool[]): void {
    const connector = this.#find(name);
    const readOnly = readOnlyNames(tools);
    const withdrawn = connector.safeTools.filter((tool) => !readOnly.has(tool));
    if (withdrawn.length === 0) return;
    this.#store.put(name, { ...connector, safeTools: connector.safeTools.filter((tool) => readOnly.has(tool)) });
    this.#mcp.withdraw(name, withdrawn);
    this.#log.info('MCP tools are no longer listed as read-only, so they ask again', { server: name, tools: withdrawn.length });
  }

  #open(name: string, server: ConnectorServer, live: Live): Transport {
    if (server.type === 'stdio') return this.#openStdio(name, server);
    if (server.type === 'http') return this.#openHttp(name, server, live);
    if (server.type === 'service') return openService(name, vercelService(server, this.#cliAccounts), (error) => this.#fail(live, error));
    // One account that fails a call does not stop the others, so the state of the connector comes from the accounts.
    const setDefault = (id: string) => {
      this.#refuseOpenCall(name, 'set_default');
      this.#tailnets.setDefault(id);
    };
    return openService(name, tailnetService(this.#tailnets, setDefault), () => undefined);
  }

  #openStdio(name: string, { command, args, env, secretEnv }: StdioServer): Transport {
    const { home, workspace } = this.#config;
    return openStdio(command, args, home, { ...serverEnv(workspace), ...env, ...secretEnv, ...ownerEnv(home, `mcp:${name}`) });
  }

  #openHttp(name: string, { url, auth }: HttpServer, live: Live): Transport {
    const send: FetchLike = async (input, init) => {
      if (auth.type === 'oauth') return this.#sendSignedIn(name, live, input, init);
      if (auth.type === 'cli') return this.#sendAsGh(name, input, init);
      const response = await request(input, auth.type === 'token' ? withHeader(init, auth.header, headerValue(auth)) : init);
      if (response.status !== 401) return response;
      if (auth.type === 'none') {
        await response.body?.cancel();
        throw this.#askToSignIn(name, url, live);
      }
      throw new SignInNeeded('the server refused the token; replace it');
    };
    return new StreamableHTTPClientTransport(new URL(url), {
      fetch: (input, init) =>
        sendWithoutRedirect(send, input, init?.method === 'POST' ? withTimeLimit(init, CALL_TIMEOUT_MS) : init).catch((error: unknown) => {
          if (error instanceof SignInNeeded) this.#fail(live, error);
          throw error;
        }),
    }) as Transport;
  }

  /** The user need not know how a server signs in. One that turns out to need it becomes a connector with OAuth. */
  #askToSignIn(name: string, url: string, live: Live): Error {
    if (!isPrivateUrl(url)) return new Error('the server needs a sign-in, which works only with an https address');
    const connector = this.#isCurrent(name, live) ? this.#find(name) : null;
    if (connector?.server.type === 'http' && connector.server.auth.type === 'none') {
      this.#store.put(name, { ...connector, server: { ...connector.server, auth: oauth({}) } });
    }
    return new SignInNeeded('sign in, or add the server again with the HTTP header that it asks for');
  }

  async #sendAsGh(name: string, input: string | URL, init?: RequestInit): Promise<Response> {
    const token = await this.#cliAccounts.githubToken(init?.signal ?? this.#closing.signal);
    this.#hide(ghOf(name), [token]);
    const response = await request(input, withHeader(init, 'Authorization', `Bearer ${token}`));
    if (response.status !== 401) return response;
    await response.body?.cancel();
    throw new SignInNeeded(`GitHub refused the sign-in of gh; run "${SIGN_IN_COMMANDS.gh}" in a terminal, then reconnect`);
  }

  async #sendSignedIn(name: string, live: Live, input: string | URL, init?: RequestInit): Promise<Response> {
    if (this.#isCurrent(name, live)) {
      const { auth } = this.#oauthServer(name);
      if (shouldRenew(auth) && this.#mayRenew(name)) {
        await this.#renew(name, auth);
        if (auth.github && !this.#isCurrent(name, live)) throw new Error(CHANGED);
      }
    }
    const token = this.#accessToken(name, live);
    const response = await request(input, withHeader(init, 'Authorization', `Bearer ${token}`));
    if (response.status !== 401) return response;
    await response.body?.cancel();
    if (!this.#isCurrent(name, live)) throw new Error(CHANGED);
    const { auth } = this.#oauthServer(name);
    if (auth.tokens?.access_token === token) await this.#renew(name, auth);
    if (!this.#isCurrent(name, live)) throw new Error(CHANGED);
    const replacement = this.#accessToken(name, live);
    const retried = await request(input, withHeader(init, 'Authorization', `Bearer ${replacement}`));
    if (retried.status === 401) {
      await retried.body?.cancel();
      if (auth.github && this.#isCurrent(name, live) && this.#oauthServer(name).auth.tokens?.access_token === replacement) this.#dropGitHub(name);
      throw new SignInNeeded('the server no longer accepts this sign-in; sign in again');
    }
    return retried;
  }

  #accessToken(name: string, live: Live): string {
    if (this.#isCurrent(name, live)) {
      const { tokens } = this.#oauthServer(name).auth;
      if (!tokens) throw new SignInNeeded('sign in to use this connector');
      live.token = tokens.access_token;
    }
    if (live.token === undefined) throw new Error(CHANGED);
    return live.token;
  }

  #recentRenewals = (name: string) => (this.#renewedAt.get(name) ?? []).filter((time) => performance.now() - time < OLD_HIDDEN_MS);
  #mayRenew = (name: string) => this.#recentRenewals(name).length < MAX_RECENT_RENEWALS;

  async #renew(name: string, auth: OAuth): Promise<void> {
    const running = this.#renewals.get(name);
    if (running) return running.done;
    if (!this.#mayRenew(name)) throw new Error('the connector needed too many new tokens; try again in a few minutes');
    this.#renewedAt.set(name, [...this.#recentRenewals(name), performance.now()]);
    const isWanted = () => this.#renewals.get(name) === renewal;
    const savedSecrets = () => {
      const connector = this.#store.get(name);
      return connector ? secretsOf(connector) : [];
    };
    const refreshed = auth.github ? refreshGitHub(auth) : refreshGrant(this.#oauthServer(name).url, auth, (secrets) => this.#hide(name, [...secrets, ...savedSecrets()]));
    const done = refreshed
      .then(
        (grant) => {
          if (isWanted()) this.#saveGrant(name, grant);
        },
        (error: unknown) => {
          if (error instanceof SignInNeeded && isWanted()) {
            if (auth.github) this.#dropGitHub(name);
            else this.#saveGrant(name, { client: auth.client });
          }
          throw error;
        },
      )
      .finally(() => {
        if (isWanted()) this.#renewals.delete(name);
      });
    const renewal = { done };
    this.#renewals.set(name, renewal);
    return done;
  }

  #saveGrant(name: string, grant: Grant): void {
    const connector = this.#find(name);
    const server = this.#oauthServer(name);
    const { github: _github, account: _account, client: _client, tokens: _tokens, expiresAt: _expiresAt, discovery: _discovery, ...settings } = server.auth;
    const next = { ...connector, server: { ...server, auth: { ...settings, ...grant } } };
    this.#hide(name, secretsOf(next));
    this.#store.put(name, next);
  }
}
