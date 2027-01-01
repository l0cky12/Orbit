import { InMemoryTransport } from '@modelcontextprotocol/sdk/inMemory.js';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { Transport } from '@modelcontextprotocol/sdk/shared/transport.js';
import { z } from 'zod';
import { untilAborted } from '../abort.js';
import type { Config } from '../config.js';
import type { Keychain } from '../keychain.js';
import { errorMessage, type Logger } from '../logger.js';
import { callbackAddress, CallbackPort } from '../mcp/callback.js';
import { ConnectorProblem } from '../mcp/connectors.js';
import { guarded, sendWithoutRedirect, withHeader, withTimeLimit } from '../mcp/fetch.js';
import { checkBeforeSend, type McpServers } from '../mcp.js';
import { MIN_SECRET_LENGTH, type Secrets } from '../secrets.js';
import { GoogleAccounts, Nickname, type GoogleAccount, type ReadRenewals } from './accounts.js';
import { AccountId, describeEnd, GoogleOAuth, GoogleRefusal, GrantEnded, randomText, type EndedReason, type GoogleUrls, type OAuthClient } from './oauth.js';
import { labelOf, scopesOf, serverNameOf, SERVICES, ServiceId } from './services.js';
import { needsCalendarCheck } from './calendar.js';
import { TOOLS, type Google } from './tools.js';
import { describeError } from '../log-fields.js';

const LOGIN_TIMEOUT_MS = 15 * 60_000;
const RENEW_CHECK_MS = 60_000;
const IDLE_CHECK_MS = 6 * 60 * 60_000;
const CALL_TIMEOUT_MS = 60_000;
const CONNECT_TIMEOUT_MS = 15_000;
const MAX_REFUSAL_LENGTH = 300;
export const GOOGLE_CALLBACK_PATH = '/callback';

/** Apps before the separate Connect buttons can still ask for `all`. Older apps can also send `shareWith`, which nothing reads. */
export const StartGoogleLogin = z.strictObject({ service: z.enum([...ServiceId.options, 'all']), account: AccountId.optional(), shareWith: z.string().min(1).max(200).optional(), attempt: z.string().min(1).max(100).optional(), callbackPort: CallbackPort.optional() });
export const GoogleNickname = z.strictObject({ nickname: Nickname });
export const GoogleDefault = z.strictObject({ account: AccountId });

const ApiRefusal = z.object({ error: z.object({ message: z.string(), status: z.string().optional().catch(undefined), errors: z.array(z.object({ reason: z.string() })).optional().catch(undefined) }) });

type Step = { state: string; verifier: string; url: string; isLast: boolean };
type Login = { attempt: string | undefined; service: ServiceId; redirectUrl: string; account: string | null; expiresAt: number; step: Step | null; error: string | null; isSaving: boolean };

const NOT_SET_UP = "Google sign-in isn't included in this build of Skydocked. Check for an update.";
const LOGIN_EXPIRED = 'The sign-in took too long. Start it again.';

function refusalText(code: string): string {
  if (code === 'access_denied') return 'The sign-in was cancelled, or Google does not let this account use Skydocked.';
  const ended = GoogleRefusal.safeParse(code);
  return ended.success ? describeEnd(ended.data) : 'Google refused the sign-in.';
}

export class GoogleRequestFailed extends Error {
  readonly status: number;
  /** Why, in a word of Google such as `insufficientPermissions`. */
  readonly code: string | undefined;
  constructor(status: number, reason: string, code?: string) {
    super(`Google answered ${status}: ${reason}`);
    this.status = status;
    this.code = code;
  }
}

const DROPPED_CODES = new Set(['ECONNRESET', 'UND_ERR_SOCKET']);

/** Node says "fetch failed" for a connection that closed or reset before an answer. A refusal, a name or certificate problem, a connect timeout and an abort are not that. */
const isDropped = (error: unknown) => error instanceof TypeError && error.message === 'fetch failed' && DROPPED_CODES.has(z.object({ code: z.string() }).safeParse(error.cause).data?.code ?? '');

/** The connection or routine a request was made for stopped being current, so Skydocked sent nothing more for it. */
export class ConnectionChanged extends Error {
  constructor() {
    super('the connection this request was made for has changed');
  }
}

/** Skydocked has no access token for the account, so Google did not act on the request. */
export class GoogleSignInFailed extends Error {
  readonly reason: string;
  constructor(cause: unknown, email: string) {
    const reason = errorMessage(cause);
    super(cause instanceof GrantEnded ? `${reason} Ask the user to select Reconnect next to ${email} in Connect apps.` : reason, { cause });
    this.reason = reason;
  }
}

/** Where a request made for one connection stands. An ended connection is a failure to report, a replaced one is not. */
type Standing = 'current' | 'changed' | { ended: EndedReason };
type Watch = { adopt: () => void; standing: () => Standing };

export class GoogleApps {
  readonly #config: Config;
  readonly #mcp: McpServers;
  readonly #secrets: Secrets;
  readonly #log: Logger;
  readonly #urls: GoogleUrls;
  readonly #isTaken: (server: string) => boolean;
  readonly #google: { oauth: GoogleOAuth; accounts: GoogleAccounts } | null;
  readonly #closing = new AbortController();
  readonly #offered = new Map<ServiceId, string>();
  #disconnected: ((service: ServiceId, id: string) => void) | undefined;
  #timers: NodeJS.Timeout[] = [];
  readonly #uninstalling = new Set<ServiceId>();
  #login: Login | null = null;
  #origin = '';

  constructor(deps: { config: Config; mcp: McpServers; secrets: Secrets; log: Logger; client: OAuthClient | null; urls: GoogleUrls; openVault: () => Promise<Keychain>; isTaken(server: string): boolean }) {
    const { config, mcp, secrets, log, client, urls, openVault } = deps;
    this.#isTaken = deps.isTaken;
    this.#config = config;
    this.#mcp = mcp;
    this.#secrets = secrets;
    this.#log = log;
    this.#urls = urls;
    if (client === null) {
      this.#google = null;
      return;
    }
    const oauth = new GoogleOAuth(client, urls, this.#closing.signal);
    this.#google = { oauth, accounts: new GoogleAccounts({ home: config.home, oauth, openVault, secrets, log, changed: (before, after) => this.#accountChanged(before, after) }) };
  }

  start(origin: string): void {
    this.#origin = origin;
    if (this.#google === null) return;
    const { accounts } = this.#google;
    this.#offerTools();
    const days = this.#config.googleKeepAliveDays;
    const every = (ms: number, work: () => Promise<void>) => this.#timers.push(setInterval(() => void work(), ms));
    every(RENEW_CHECK_MS, () => accounts.renewExpiring());
    if (days === 0) return;
    void accounts.renewIdle(days);
    every(IDLE_CHECK_MS, () => accounts.renewIdle(days));
  }

  overview() {
    const accounts = this.#google?.accounts;
    return {
      configured: this.#google !== null,
      services: ServiceId.options.map((id) => ({
        id,
        label: SERVICES[id].label,
        configured: this.#google !== null,
        description: SERVICES[id].description,
        accounts: (accounts?.using(id) ?? []).map(({ id: account, email, nickname, ended }) => ({ id: account, email, nickname, problem: ended === null ? null : describeEnd(ended) })),
      })),
      login: this.#loginView(),
    };
  }

  startLogin({ service, account, attempt, callbackPort }: z.infer<typeof StartGoogleLogin>) {
    if (service === 'all') throw new ConnectorProblem('invalid', 'Restart Skydocked, then connect each Google app on its own.');
    const { accounts } = this.#ready();
    if (this.#uninstalling.has(service)) throw new ConnectorProblem('conflict', `Wait for ${labelOf(service)} to finish uninstalling.`);
    if (this.#login?.isSaving || this.#loginView()?.state === 'pending') throw new ConnectorProblem('conflict', 'Finish or cancel the current Google sign-in first.');
    const known = account === undefined ? undefined : accounts.get(account);
    if (account !== undefined && !known) throw new ConnectorProblem('missing', 'there is no such Google account');
    this.#login = { attempt, service, redirectUrl: callbackAddress(this.#origin, GOOGLE_CALLBACK_PATH, callbackPort), account: known?.id ?? null, expiresAt: Date.now() + LOGIN_TIMEOUT_MS, step: null, error: null, isSaving: false };
    this.#login.step = this.#step(this.#login.redirectUrl, {
      scopes: scopesOf([service]),
      consent: known ? known.ended !== null : accounts.isEmpty,
      loginHint: known?.email ?? null,
      isLast: false,
    });
    return this.overview();
  }

  cancelLogin(attempt?: string) {
    if (this.#login === null || this.#login.attempt !== attempt) throw new ConnectorProblem('conflict', 'no Google sign-in is waiting');
    if (this.#login.isSaving) throw new ConnectorProblem('conflict', 'Google accepted this sign-in, and Skydocked is saving it');
    this.#login = null;
    return this.overview();
  }

  /** Answers the address to go on at when Google has to ask the user once more, and null when the sign-in is done. */
  async finishLogin(answer: URLSearchParams): Promise<string | null> {
    const { oauth, accounts } = this.#ready();
    const login = this.#login;
    if (!login?.step || answer.get('state') !== login.step.state) throw new ConnectorProblem('conflict', 'this address does not belong to a sign-in that is waiting');
    const { verifier, isLast } = login.step;
    login.step = null;
    try {
      if (Date.now() > login.expiresAt) throw new Error(LOGIN_EXPIRED);
      const code = answer.get('code');
      if (!code) throw new Error(refusalText(answer.get('error') ?? ''));
      if (code.length >= MIN_SECRET_LENGTH) this.#secrets.hideRotating('google sign-in', [code]);
      const signIn = await oauth.exchange(code, verifier, login.redirectUrl);
      if (login.account !== null && login.account !== signIn.id) throw new Error(`You signed in as ${signIn.email}, which is a different account. Nothing changed.`);
      if (this.#login !== login) throw new Error('This sign-in was replaced or cancelled.');
      if (Date.now() > login.expiresAt) throw new Error(LOGIN_EXPIRED);
      login.isSaving = true;
      const missing = await accounts.accept(signIn, login.service).finally(() => (login.isSaving = false));
      if (missing === null) {
        if (this.#login === login) this.#login = null;
        this.#offerTools();
        return null;
      }
      if (isLast) throw new Error('Google gave fewer permissions than Skydocked asked for. Remove the account from its Google services in Skydocked, then add it again.');
      login.account = signIn.id;
      login.step = this.#step(login.redirectUrl, { ...missing, loginHint: signIn.email, isLast: true });
      return login.step.url;
    } catch (error) {
      login.error = this.#secrets.redact(errorMessage(error));
      throw new ConnectorProblem('invalid', login.error);
    }
  }

  connection(service: ServiceId, email: string) {
    if (!this.#mcp.ownedBy(serverNameOf(service), this)) return null;
    const accounts = this.#google?.accounts.using(service);
    const preferred = accounts?.[0];
    const account = accounts?.find((each) => each.email === email);
    const generation = account?.connections?.[service];
    return account?.ended === null && generation && preferred ? { id: account.id, generation, preferred: preferred.id } : null;
  }

  /** The accounts that this service can use now. */
  connected(service: ServiceId): string[] {
    if (!this.#mcp.ownedBy(serverNameOf(service), this)) return [];
    return (this.#google?.accounts.using(service) ?? []).filter(({ ended, connections }) => ended === null && connections?.[service]).map(({ email }) => email);
  }

  onDisconnected(listener: (service: ServiceId, id: string) => void): void {
    this.#disconnected = listener;
  }

  #accountChanged(before: GoogleAccount, after: GoogleAccount | undefined): void {
    for (const service of before.services) {
      if (before.ended === null && (after?.ended !== null || before.connections?.[service] !== after.connections?.[service])) {
        this.#disconnected?.(service, before.id);
      }
    }
  }

  requestsFor(service: ServiceId, id: string, signal: AbortSignal): Google {
    const account = this.#account(service, id);
    return this.#requests(account, signal, this.#watch(account, service, signal));
  }

  /** Requests for a poll. They stop, and `current` turns false, once this connection ends or is replaced, or `wanted` says no. */
  watchedRequestsFor(service: ServiceId, id: string, signal: AbortSignal, wanted: () => boolean): { google: Google; current: () => boolean } {
    const account = this.#account(service, id);
    const watch = this.#watch(account, service, signal, wanted);
    return { google: this.#requests(account, signal, watch, true), current: () => watch.standing() === 'current' };
  }

  #account(service: ServiceId, id: string): GoogleAccount {
    const account = this.#ready().accounts.using(service).find((each) => each.id === id);
    if (!account) throw new Error(`this account is not connected to ${labelOf(service)}; add it in Settings > Connectors`);
    return account;
  }

  /** An account that has ended is not yet a connection, so the first token decides: it recovers the account or fails with the real reason. */
  #watch(account: GoogleAccount, service: ServiceId, signal: AbortSignal, wanted: () => boolean = () => true): Watch {
    const live = () => this.#google?.accounts.using(service).find((each) => each.id === account.id);
    let adopted = account.ended === null;
    let generation = adopted ? account.connections?.[service] : undefined;
    return {
      adopt: () => {
        if (adopted) return;
        adopted = true;
        generation = live()?.connections?.[service];
      },
      standing: () => {
        const now = live();
        if (signal.aborted || !now || this.#uninstalling.has(service) || !wanted()) return 'changed';
        if (!adopted) return 'current';
        if (now.ended !== null) return { ended: now.ended };
        return now.connections?.[service] === generation ? 'current' : 'changed';
      },
    };
  }

  #selectAccount(service: ServiceId, wanted?: string): GoogleAccount {
    return this.#ready().accounts.select(service, wanted);
  }

  draftAddress(wanted?: string): string {
    if (wanted === undefined && !this.#google?.accounts.using('gmail').length) return '';
    return this.#selectAccount('gmail', wanted).email;
  }

  async rename(account: string, nickname: string) {
    const { accounts } = this.#ready();
    const email = accounts.get(account)?.email;
    if (email && z.email().safeParse(nickname).success && nickname.toLowerCase() !== email.toLowerCase()) {
      throw new ConnectorProblem('invalid', 'Use a nickname or the email address of this account.');
    }
    const saved = await accounts.rename(account, nickname);
    if (saved === 'duplicate') throw new ConnectorProblem('invalid', 'Another Google account already uses that nickname.');
    if (!saved) throw new ConnectorProblem('missing', 'there is no such Google account');
    this.#offerTools();
    return this.overview();
  }

  setDefault(service: ServiceId, account: string) {
    if (!this.#ready().accounts.setDefault(service, account)) throw new ConnectorProblem('missing', `there is no such ${labelOf(service)} account`);
    this.#offerTools();
    return this.overview();
  }

  async remove(service: ServiceId, account: string): Promise<boolean> {
    const removed = await this.#ready().accounts.drop(account, service);
    this.#offerTools();
    return removed;
  }

  async uninstall(service: ServiceId) {
    const { accounts } = this.#ready();
    if (this.#uninstalling.has(service)) throw new ConnectorProblem('conflict', `${labelOf(service)} is already uninstalling.`);
    if (this.#login?.service === service) {
      if (this.#login.isSaving) throw new ConnectorProblem('conflict', 'Wait for Skydocked to finish saving the Google sign-in, then try again.');
      this.#login = null;
    }
    this.#uninstalling.add(service);
    try {
      const results = await Promise.allSettled(accounts.using(service).map(({ id }) => accounts.drop(id, service)));
      const failed = results.find((result) => result.status === 'rejected');
      if (failed) throw failed.reason;
      return this.overview();
    } finally {
      this.#uninstalling.delete(service);
      this.#offerTools();
    }
  }

  async signedIn(service: ServiceId, account: string, signal: AbortSignal): Promise<Google> {
    const { accounts } = this.#ready();
    const used = accounts.using(service).find(({ id }) => id === account);
    if (!used) throw new ConnectorProblem('missing', `this account is no longer connected to ${labelOf(service)}`);
    const watch = this.#watch(used, service, signal);
    await this.#token(used, signal);
    watch.adopt();
    return this.#requests(used, signal, watch);
  }

  async close(): Promise<void> {
    for (const timer of this.#timers) clearInterval(timer);
    this.#timers = [];
    this.#login = null;
    this.#closing.abort(new Error('the daemon is stopping'));
    await this.#google?.accounts.close();
  }

  #ready() {
    if (this.#google === null) throw new ConnectorProblem('conflict', NOT_SET_UP);
    return this.#google;
  }

  #step(redirectUrl: string, { isLast, ...request }: { scopes: string[]; consent: boolean; loginHint: string | null; isLast: boolean }): Step {
    const state = randomText();
    const verifier = randomText();
    return { state, verifier, isLast, url: this.#ready().oauth.authorizeUrl({ ...request, state, verifier, redirectUrl }) };
  }

  #loginView() {
    const login = this.#login;
    if (login === null) return null;
    const { service, account, attempt } = login;
    const error = login.error ?? (!login.isSaving && Date.now() > login.expiresAt ? LOGIN_EXPIRED : null);
    return { service, account, attempt, state: error === null ? 'pending' : 'failed', url: error === null ? (login.step?.url ?? null) : null, error };
  }

  #offerTools(): void {
    for (const service of ServiceId.options) {
      const name = serverNameOf(service);
      const accounts = this.#ready().accounts.using(service);
      const listing = accounts.length ? JSON.stringify(accounts.map(({ id, email, nickname }) => [id, email, nickname])) : '';
      if (listing === (this.#offered.get(service) ?? '')) continue;
      this.#offered.set(service, listing);
      if (this.#isTaken(name)) {
        this.#log.error('another MCP server has a name that Skydocked needs for Google, so the tools of this service are left out', { server: name });
        continue;
      }
      if (accounts.length === 0) this.#mcp.remove(name);
      else this.#mcp.replace(name, { timeoutMs: CALL_TIMEOUT_MS, connectTimeoutMs: CONNECT_TIMEOUT_MS, isSafe: () => false, owner: this, prepare: (input) => this.#prepareCall(service, input), open: () => this.#serve(service, accounts) });
    }
  }

  #prepareCall(service: ServiceId, input: Record<string, unknown>) {
    const wanted = z.string().optional().parse(input.account);
    const { email } = this.#selectAccount(service, wanted);
    return { ...input, account: email };
  }

  /** Each approval names the email resolved when the call arrived. */
  #serve(service: ServiceId, offered: GoogleAccount[]): Transport {
    const mcp = new McpServer({ name: serverNameOf(service), version: '0.1.0' });
    const choices = offered.map(({ email, nickname }) => JSON.stringify({ nickname, email })).join(', ');
    const hint = `Leave account out when the user hasn't named one. The default for ${labelOf(service)} is ${offered[0]?.email}. If the user names an account, pass their nickname or email as stated. Ask the user if the account cannot be resolved. Accounts: ${choices}.`;
    const account = z.string().optional().describe(hint);
    for (const { name, description, readOnly, input, run } of TOOLS[service]) {
      mcp.registerTool(name, { description, inputSchema: input.extend({ account }), annotations: { readOnlyHint: readOnly } }, async ({ account: email, ...values }, { signal }) => {
        if (service === 'calendar' && needsCalendarCheck(name, values)) throw new Error('Check availability and confirm this change in chat.');
        const used = this.#ready().accounts.using(service).find((each) => each.email === email);
        if (!used || used.ended !== null) throw new Error(`${String(email)} is unavailable for ${labelOf(service)}. Ask the user which account to use.`);
        const requests = this.#requests(used, signal, this.#watch(used, service, signal));
        return { content: [{ type: 'text', text: JSON.stringify(await run(values, requests)) }] };
      });
    }
    const [ours, theirs] = InMemoryTransport.createLinkedPair();
    void mcp.connect(theirs);
    return ours;
  }

  /** Gives up with the signal, because a locked keyring can take a minute. */
  async #token({ id, email }: GoogleAccount, signal: AbortSignal, rejected?: string, read?: ReadRenewals): Promise<string> {
    try {
      signal.throwIfAborted();
      return await untilAborted(signal, this.#ready().accounts.accessToken(id, rejected, read));
    } catch (error) {
      throw new GoogleSignInFailed(error, email);
    }
  }

  #requests(account: GoogleAccount, signal: AbortSignal, watch: Watch, poll = false): Google {
    const stillCurrent = () => {
      const standing = watch.standing();
      if (standing === 'changed') throw new ConnectionChanged();
      if (standing !== 'current') throw new GoogleSignInFailed(new GrantEnded(standing.ended), account.email);
    };
    const send = (url: string | URL, init?: RequestInit) => {
      stillCurrent();
      checkBeforeSend();
      return fetch(url, init);
    };
    const logged = (request: Google): Google => async (asked) => {
      const startedAt = performance.now();
      const about = () => ({ service: asked.api, method: asked.method ?? 'GET', ms: Math.round(performance.now() - startedAt) });
      try {
        const answer = await request(asked);
        this.#log.debug?.('Google answered', about());
        return answer;
      } catch (error) {
        if (!signal.aborted && !(error instanceof ConnectionChanged)) this.#log.error('a Google request failed', { ...about(), ...describeError(error) });
        throw error;
      }
    };
    return logged(async ({ api, path, method = 'GET', query = {}, body, ifMatch }) => {
      const url = new URL(`${this.#urls[api]}${path}`);
      for (const [name, value] of Object.entries(query)) for (const each of [value ?? []].flat()) url.searchParams.append(name, String(each));
      const init: RequestInit = { method, signal, ...(body !== undefined && { headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }) };
      if (ifMatch) init.headers = { ...init.headers, 'If-Match': ifMatch };
      const ask = async (token: string) => guarded(await sendWithoutRedirect(send, url, withTimeLimit(withHeader(init, 'Authorization', `Bearer ${token}`), CALL_TIMEOUT_MS)));
      // A poll renews access at most once per read. Tools keep renewing for each refusal.
      const read = poll ? { renewed: false } : undefined;
      if (signal.aborted) throw new GoogleSignInFailed(signal.reason, account.email);
      stillCurrent();
      let token = await this.#token(account, signal, undefined, read);
      watch.adopt();
      const attempt = async () => {
        stillCurrent();
        const first = await ask(token);
        if (first.status !== 401 || read?.renewed) return first;
        await first.body?.cancel();
        stillCurrent();
        token = await this.#token(account, signal, token, read);
        stillCurrent();
        return ask(token);
      };
      // A poll that lost its connection reads again once, with the token it has, so the renewal limit holds. Writes and tool calls never do.
      const response = await attempt().catch((error: unknown) => {
        if (!read || method !== 'GET' || !isDropped(error)) throw error;
        return attempt();
      });
      stillCurrent();
      if (response.status === 204) return null;
      const answer: unknown = await response.json().catch(() => null);
      stillCurrent();
      if (response.ok) return answer;
      const refusal = ApiRefusal.safeParse(answer).data?.error;
      const reason = refusal?.message ?? 'it gave no reason';
      throw new GoogleRequestFailed(response.status, reason.slice(0, MAX_REFUSAL_LENGTH), refusal?.errors?.[0]?.reason ?? refusal?.status);
    });
  }
}
