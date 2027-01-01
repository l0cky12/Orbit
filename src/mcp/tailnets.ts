import { spawn } from 'node:child_process';
import { randomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, readdirSync, rmSync } from 'node:fs';
import { hostname } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tailnetFolder, type Config } from '../config.js';
import { errorMessage, type Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import { checkBeforeSend, serverEnv } from '../mcp.js';
import { ownerEnv } from '../process.js';
import { SignInNeeded } from './oauth.js';
import { isPrivateUrl, TailnetId, type TailnetAccount } from './store.js';
import { TailnetNode, type NodeCommand, type NodeState, type Self } from './tailnet-node.js';

const PROGRAM = { file: fileURLToPath(new URL(process.platform === 'win32' ? '../../dist/orbit-tailnet.exe' : '../../dist/orbit-tailnet', import.meta.url)), args: [] };
const PAGE_TIMEOUT_MS = 30_000;
const SIGN_IN_TIMEOUT_MS = 15 * 60_000;
const SIGN_OUT_TIMEOUT_MS = 10_000;
const ENDED = 'this sign-in was cancelled or is over; start it again';

type OpenPage = (url: string, signal: AbortSignal) => void | Promise<void>;

type SignIn = { id: string; attempt: string; ending: AbortController; error: string | null };

export type TailnetsDeps = {
  config: Config;
  log: Logger;
  program?: Pick<NodeCommand, 'file' | 'args'> | undefined;
  openPage?: OpenPage | undefined;
  accounts(): TailnetAccount[];
  save(accounts: TailnetAccount[]): void;
  /** Runs when an account is removed, or its device starts again or reports a state other than an error. */
  changed(): void;
};

/** The name of the device in the tailnet. Tailscale adds a number when the tailnet already has the name. */
const deviceName = () => `orbit-${(hostname().split('.')[0] ?? '').toLowerCase().replace(/[^a-z0-9-]+/g, '-')}`.slice(0, 63).replace(/-+$/, '');

const settled = ({ status }: NodeState) => status !== 'connecting';
const hasPage = (state: NodeState) => settled(state) && !(state.status === 'needs_sign_in' && state.url === null);

function problemOf(account: TailnetAccount, state: NodeState): Error {
  if (state.status === 'needs_sign_in') return new SignInNeeded(`${account.login} is signed out of Tailscale; sign in again`);
  if (state.status === 'needs_approval') return new Error(`an admin of ${account.tailnet} must approve this device in the Tailscale admin console`);
  return new Error(state.status === 'error' ? state.error : 'Tailscale is still connecting');
}

/** Shows a page to the person at this computer. The browser outlives the daemon, so it gets no owner marker. */
function openInBrowser(workspace: string, log: Logger) {
  return async (url: string, signal: AbortSignal) => {
    if (process.platform === 'win32') {
      const root = process.env.SystemRoot;
      if (!root) throw new Error('Windows SystemRoot is missing');
      const powershell = join(root, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      const command = '$url = $env:SKYDOCKED_SIGN_IN_URL; Remove-Item Env:SKYDOCKED_SIGN_IN_URL; Start-Process -FilePath $url -ErrorAction Stop';
      const shell = spawn(powershell, ['-NoProfile', '-NonInteractive', '-Command', command], {
        env: { ...process.env, SKYDOCKED_SIGN_IN_URL: url },
        windowsHide: true,
        stdio: 'ignore',
        signal,
      });
      const [code] = await once(shell, 'exit');
      if (code !== 0) throw new Error('Windows could not open the Tailscale sign-in page. Check your default browser.');
      return;
    }
    const opener = spawn('xdg-open', [url], { detached: true, stdio: 'ignore', env: { ...process.env, PATH: serverEnv(workspace).PATH } });
    const failed = (reason: string) => log.error('no browser opened for the Tailscale sign-in', { reason });
    await once(opener, 'spawn');
    opener.once('exit', (code) => {
      if (code) failed(`xdg-open ended with code ${code}`);
    });
    opener.unref();
  };
}

/** Each account is a device of its own, so Skydocked needs no Tailscale on this computer. */
export class Tailnets {
  readonly #config: Config;
  readonly #log: Logger;
  readonly #program: Pick<NodeCommand, 'file' | 'args'>;
  readonly #openPage: OpenPage;
  readonly #deps: Pick<TailnetsDeps, 'accounts' | 'save' | 'changed'>;
  readonly #folder: string;
  readonly #nodes = new Map<string, TailnetNode>();
  readonly #leaving = new Set<Promise<void>>();
  readonly #usedAttempts = new Set<string>();
  #signIn: SignIn | null = null;
  #isOn = false;

  constructor({ config, log, program = PROGRAM, openPage = openInBrowser(config.workspace, log), ...deps }: TailnetsDeps) {
    this.#config = config;
    this.#log = log;
    this.#program = program;
    this.#openPage = openPage;
    this.#deps = deps;
    this.#folder = tailnetFolder(config.home);
  }

  start(): void {
    this.#isOn = true;
  }

  stop(): void {
    this.#isOn = false;
    this.cancelSignIn();
    for (const node of this.#nodes.values()) void node.stop();
    this.#nodes.clear();
  }

  async close(): Promise<void> {
    this.stop();
    await Promise.all(this.#leaving);
  }

  view() {
    return this.#deps.accounts().map(({ id, login, tailnet }) => {
      const state = this.#nodes.get(id)?.state;
      const isSigningIn = this.#signIn?.id === id && this.#signIn.error === null;
      return { id, login, tailnet, status: isSigningIn ? ('signing_in' as const) : (state?.status ?? ('off' as const)), error: state?.status === 'error' ? state.error : null };
    });
  }

  signInView() {
    if (!this.#signIn) return null;
    const { id, attempt, error } = this.#signIn;
    const state = this.#nodes.get(id)?.state;
    return { state: error === null ? ('pending' as const) : ('failed' as const), url: error === null && state?.status === 'needs_sign_in' ? state.url : null, error, attempt };
  }

  /** One account online is enough, so a signed-out account does not block the others. */
  async ready(signal: AbortSignal): Promise<void> {
    const accounts = this.#deps.accounts();
    if (accounts.length === 0) throw new SignInNeeded('connect a Tailscale account');
    await Promise.any(accounts.map((account) => this.#online(account, signal))).catch((error: AggregateError) => {
      throw error.errors[0];
    });
  }

  async ask(name: string | undefined, method: string, params: object, signal: AbortSignal): Promise<{ login: string; tailnet: string; answer: unknown }> {
    const account = this.find(name);
    const node = await this.#online(account, signal);
    checkBeforeSend();
    return { login: account.login, tailnet: account.tailnet, answer: await node.ask(method, params, signal) };
  }

  find(name: string | undefined): TailnetAccount {
    const accounts = this.#deps.accounts();
    const found = name === undefined ? accounts.slice(0, 1) : accounts.filter(({ id, login, tailnet }) => [id, login, tailnet].includes(name));
    if (found[0] && found.length === 1) return found[0];
    const choices = accounts.map(({ login, tailnet, id }) => `${login} in ${tailnet} (${id})`).join(', ');
    throw new Error(found.length === 0 ? `there is no such Tailscale account; choose one of: ${choices || 'none is connected'}` : `more than one Tailscale account matches ${name}; use the ID of one of: ${choices}`);
  }

  /** Returns when the page is open, before the sign-in ends. A user at another computer opens the page there, from the view. An account that is still signed in opens no page. An attempt runs once, so a start that comes again, or after its cancel, opens no other page. */
  async signIn(id: string = randomBytes(8).toString('hex'), attempt: string = randomBytes(8).toString('hex'), isRemote = false): Promise<void> {
    if (this.#signIn?.attempt === attempt && this.#signIn.error === null) return;
    if (this.#usedAttempts.has(attempt)) throw new Error(ENDED);
    if (!this.#isOn) throw new Error('Tailscale is turned off; turn it on first');
    this.cancelSignIn();
    this.#usedAttempts.add(attempt);
    const signIn: SignIn = { id, attempt, ending: new AbortController(), error: null };
    this.#signIn = signIn;
    const signal = AbortSignal.any([signIn.ending.signal, AbortSignal.timeout(PAGE_TIMEOUT_MS)]);
    try {
      const node = this.#node(id);
      if (this.#isSaved(id) && (await node.until(settled, signal)).status === 'needs_sign_in') await node.askToSignIn(signal);
      const state = await node.until(hasPage, signal);
      if (state.status === 'error') throw new Error(state.error);
      if (state.status !== 'needs_sign_in' || state.url === null) return this.#endSignIn(signIn);
      if (!isPrivateUrl(state.url)) throw new Error('Tailscale gave a sign-in page without https');
      signal.throwIfAborted();
      if (!isRemote) await this.#openPage(state.url, signal);
      if (this.#signIn !== signIn) return;
    } catch (error) {
      this.#failSignIn(signIn, errorMessage(error));
      throw error;
    }
    const timeout = setTimeout(() => this.#failSignIn(signIn, 'the sign-in took too long; start it again'), SIGN_IN_TIMEOUT_MS).unref();
    signIn.ending.signal.addEventListener('abort', () => clearTimeout(timeout));
  }

  /** The cancel of an attempt can come before its start. A sign-in of another attempt goes on. */
  cancelSignIn(attempt = this.#signIn?.attempt): boolean {
    if (attempt === undefined) return false;
    this.#usedAttempts.add(attempt);
    const signIn = this.#signIn;
    if (signIn?.attempt !== attempt) return true;
    this.#endSignIn(signIn);
    if (signIn.error === null) this.#abandon(signIn.id);
    return true;
  }

  setDefault(id: string): void {
    const accounts = this.#deps.accounts();
    this.#deps.save([...accounts.filter((account) => account.id === id), ...accounts.filter((account) => account.id !== id)]);
  }

  remove(id: string): void {
    this.#deps.save(this.#deps.accounts().filter((account) => account.id !== id));
    this.forget(id);
    this.#deps.changed();
  }

  /** Signs an account out and deletes its state, after the store forgot it. */
  forget(id: string): void {
    if (this.#signIn?.id === id) this.#endSignIn(this.#signIn);
    this.#forget(id, true);
  }

  /** Finishes each removal that could not sign out, and each sign-in that a stop of the daemon cut short. */
  forgetUnknown(): void {
    if (!existsSync(this.#folder)) return;
    try {
      for (const id of readdirSync(this.#folder)) {
        if (TailnetId.safeParse(id).success && !this.#isSaved(id)) this.#forget(id, true);
      }
    } catch (error) {
      this.#log.error('could not look for old Tailscale devices', describeError(error));
    }
  }

  #isSaved = (id: string) => this.#deps.accounts().some((account) => account.id === id);
  #stateFolder = (id: string) => join(this.#folder, id);

  #node(id: string): TailnetNode {
    if (!this.#isOn) throw new Error('Tailscale is turned off');
    const current = this.#nodes.get(id);
    if (current && current.state.status !== 'error') return current;
    void current?.stop();
    const node = this.#launch(id, (state) => {
      if (this.#nodes.get(id) === node) this.#follow(id, state);
    });
    this.#nodes.set(id, node);
    return node;
  }

  #launch(id: string, changed: (state: NodeState) => void): TailnetNode {
    const { home, workspace, tailscaleControlUrl } = this.#config;
    const folder = this.#stateFolder(id);
    mkdirSync(folder, { recursive: true, mode: 0o700 });
    const args = [...this.#program.args, '--dir', folder, '--hostname', deviceName(), ...(tailscaleControlUrl === undefined ? [] : ['--control-url', tailscaleControlUrl])];
    return new TailnetNode({ file: this.#program.file, args, cwd: folder, env: { ...serverEnv(workspace), ...ownerEnv(home, `tailnet:${id}`) } }, changed);
  }

  async #online(account: TailnetAccount, signal: AbortSignal): Promise<TailnetNode> {
    const node = this.#node(account.id);
    const state = await node.until(settled, signal);
    if (state.status !== 'connected') throw problemOf(account, state);
    return node;
  }

  /** A device that failed starts again with the next check, so it does not ask for one here: that would never end. */
  #follow(id: string, state: NodeState): void {
    const signIn = this.#signIn?.id === id ? this.#signIn : null;
    if (state.status === 'error') {
      if (signIn) this.#failSignIn(signIn, state.error);
      return;
    }
    try {
      if ('self' in state) this.#signedIn(id, state.self, signIn);
    } catch (error) {
      this.#log.error('could not save a Tailscale account', describeError(error));
      if (signIn) this.#failSignIn(signIn, errorMessage(error));
    }
    if (this.#isSaved(id)) this.#deps.changed();
  }

  #signedIn(id: string, { login, tailnet }: Self, signIn: SignIn | null): void {
    const accounts = this.#deps.accounts();
    if (accounts.some((other) => other.id !== id && other.login === login && other.tailnet === tailnet)) {
      this.#deps.save(accounts.filter((account) => account.id !== id));
      return signIn ? this.#failSignIn(signIn, `${login} is already connected`) : this.#forget(id, true);
    }
    const known = accounts.find((account) => account.id === id);
    if (known?.login !== login || known.tailnet !== tailnet) {
      const account = { id, login, tailnet };
      this.#deps.save(known ? accounts.map((other) => (other === known ? account : other)) : [...accounts, account]);
    }
    if (signIn) this.#endSignIn(signIn);
  }

  #endSignIn(signIn: SignIn): void {
    signIn.ending.abort(new Error(ENDED));
    if (this.#signIn === signIn) this.#signIn = null;
  }

  #failSignIn(signIn: SignIn, error: string): void {
    if (this.#signIn !== signIn || signIn.error !== null) return;
    signIn.error = error;
    signIn.ending.abort(new Error(error));
    this.#abandon(signIn.id);
  }

  /** The page stays open in the browser, so its device stops. If not, the page could still connect someone. */
  #abandon(id: string): void {
    if (!this.#isSaved(id)) return this.#forget(id);
    void this.#nodes.get(id)?.stop();
    this.#nodes.delete(id);
    if (this.#isOn) this.#deps.changed();
  }

  #forget(id: string, hasDevice = false): void {
    const node = this.#nodes.get(id);
    this.#nodes.delete(id);
    const leaving = this.#leave(id, node, hasDevice).finally(() => this.#leaving.delete(leaving));
    this.#leaving.add(leaving);
  }

  /** Only the state can sign the device out, so it stays until that worked. The next start tries again. */
  async #leave(id: string, running: TailnetNode | undefined, hasDevice: boolean): Promise<void> {
    let node = running;
    try {
      node ??= this.#launch(id, () => undefined);
      const signal = AbortSignal.timeout(SIGN_OUT_TIMEOUT_MS);
      const state = await node.until(settled, signal);
      if (state.status !== 'error') await node.ask('logout', {}, signal);
      else if (hasDevice) throw new Error(state.error);
      await node.stop();
      rmSync(this.#stateFolder(id), { recursive: true, force: true });
    } catch (error) {
      this.#log.error('a Tailscale device could not sign out; the next start of the daemon tries again', describeError(error));
      await node?.stop();
    }
  }
}
