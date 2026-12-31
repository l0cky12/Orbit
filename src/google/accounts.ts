import { createHash, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Keychain } from '../keychain.js';
import { errorMessage, type Logger } from '../logger.js';
import { describeError } from '../log-fields.js';
import type { Secrets } from '../secrets.js';
import { AccountId, EndedReason, GrantEnded, type GoogleOAuth, type SignIn, type Tokens } from './oauth.js';
import { labelOf, scopesOf, ServiceId } from './services.js';

/** Whether a read has renewed access already, so a refusal that follows is not answered with a second renewal. */
export type ReadRenewals = { renewed: boolean };

export const RENEW_BEFORE_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;

export const Nickname = z.string().trim().min(1).max(64).regex(/^[^\p{C}\p{Zl}\p{Zp}]+$/u, "Enter a nickname on one line.");

const Account = z.strictObject({
  id: AccountId,
  email: z.email(),
  nickname: z.union([Nickname, z.email()]).optional(),
  services: z.array(ServiceId).min(1),
  refreshedAt: z.number(),
  ended: EndedReason.nullable(),
  connections: z.partialRecord(ServiceId, z.uuid()).optional(),
});
export type GoogleAccount = z.infer<typeof Account> & { nickname: string };
const Defaults = z.partialRecord(ServiceId, AccountId);
type Defaults = z.infer<typeof Defaults>;
const AccountsFile = z.strictObject({ accounts: z.array(Account), defaults: Defaults.optional(), gmailDefault: AccountId.optional() });

function defaultsOf(accounts: z.infer<typeof Account>[], preferred: Defaults): Defaults {
  const defaults: Defaults = {};
  for (const { id, services } of accounts) {
    for (const service of services) {
      if (defaults[service] === undefined || preferred[service] === id) defaults[service] = id;
    }
  }
  return defaults;
}

type Held = { token: string; expiresAt: number };
/** What a sign-in still lacks before Skydocked can keep it. */
export type Missing = { scopes: string[]; consent: boolean };

/** Holds one refresh token for each Google account, whatever the number of services. The file on disk names the accounts, and only the keychain has the tokens. */
export class GoogleAccounts {
  readonly #path: string;
  readonly #namespace: string;
  readonly #oauth: GoogleOAuth;
  readonly #openVault: () => Promise<Keychain>;
  readonly #secrets: Secrets;
  readonly #log: Logger;
  readonly #held = new Map<string, Held>();
  readonly #changed: ((before: GoogleAccount, after: GoogleAccount | undefined) => void) | undefined;
  readonly #queues = new Map<string, Promise<unknown>>();
  #accounts: ReadonlyMap<string, GoogleAccount>;
  #defaults: Defaults;

  constructor(deps: { home: string; oauth: GoogleOAuth; openVault: () => Promise<Keychain>; secrets: Secrets; log: Logger; changed?(before: GoogleAccount, after: GoogleAccount | undefined): void }) {
    const client = deps.oauth.packagedId;
    this.#namespace = client ? `-${createHash('sha256').update(client).digest('hex').slice(0, 24)}` : '';
    this.#path = join(deps.home, `google-accounts${this.#namespace}.json`);
    this.#oauth = deps.oauth;
    this.#openVault = deps.openVault;
    this.#secrets = deps.secrets;
    this.#log = deps.log;
    this.#changed = deps.changed;
    const { accounts, defaults, gmailDefault } = existsSync(this.#path) ? this.#read() : { accounts: [] };
    // A legacy sign-in gets its IDs in memory. The first token renewal saves
    // them before any Google read, without rewriting account files on startup.
    this.#defaults = defaultsOf(accounts, { ...(gmailDefault && { gmail: gmailDefault }), ...defaults });
    const primary = this.#defaults.gmail ?? Object.values(this.#defaults)[0];
    this.#accounts = new Map(accounts.map((account) => [
      account.id, { ...account, nickname: account.nickname ?? (account.id === primary ? 'default' : account.email), connections: connectionIds(account.services, account.connections) },
    ]));
  }

  #vaultName(id: string): string {
    return `google-refresh-token${this.#namespace}:${id}`;
  }

  get isEmpty(): boolean {
    return this.#accounts.size === 0;
  }

  get = (id: string): GoogleAccount | undefined => this.#accounts.get(id);

  using(service: ServiceId): GoogleAccount[] {
    const accounts = [...this.#accounts.values()].filter(({ services }) => services.includes(service));
    const preferred = this.#defaults[service];
    return accounts.sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred));
  }

  rename(id: string, nickname: string): Promise<boolean | 'duplicate'> {
    return this.#alone(id, async () => {
      const account = this.get(id);
      if (!account) return false;
      for (const other of this.#accounts.values()) {
        if (other.id !== id && other.nickname.toLowerCase() === nickname.toLowerCase()) return 'duplicate' as const;
      }
      this.#put({ ...account, nickname });
      return true;
    });
  }

  select(service: ServiceId, wanted?: string): GoogleAccount {
    const available = this.using(service);
    const key = wanted?.trim().toLowerCase();
    const identities = [...this.#accounts.values()];
    const matches = !key ? available.slice(0, 1) : identities.filter(
      z.email().safeParse(key).success
        ? ({ email }) => email.toLowerCase() === key
        : ({ nickname }) => nickname.toLowerCase() === key,
    );
    const [account] = matches;
    const label = labelOf(service);
    if (matches.length > 1) {
      const emails = matches.map(({ email }) => email).join(', ');
      throw new Error(`"${wanted}" matches several Google accounts (${emails}). Ask the user which email address to use for ${label}.`);
    }
    if (!account?.services.includes(service) || account.ended !== null) {
      const name = !key ? 'The default account' : `"${wanted}"`;
      const choices = available.filter(({ ended }) => ended === null).map(({ email }) => email).join(', ');
      throw new Error(`${name} is unavailable for ${label}. Ask the user which account to use.${choices ? ` Connected accounts: ${choices}.` : ''}`);
    }
    return account;
  }

  setDefault(service: ServiceId, id: string): boolean {
    if (!this.get(id)?.services.includes(service)) return false;
    this.#save([...this.#accounts.values()], { ...this.#defaults, [service]: id });
    return true;
  }

  /** A token that lives for at least five more minutes. Calls for one account wait for each other, so they share one renewal. */
  async accessToken(id: string, rejected?: string, read?: ReadRenewals): Promise<string> {
    const held = this.#fresh(id, rejected);
    if (held !== null) return held;
    return this.#alone(id, async () => {
      const fresh = this.#fresh(id, rejected);
      if (fresh !== null) return fresh;
      // The first token of a daemon is an acquisition. Only a renewal of a token that was held uses up the allowance of a read.
      if (read && this.#held.has(id)) read.renewed = true;
      return this.#renew(id, rejected);
    });
  }

  /** Keeps a sign-in only if it covers every service of the account, so a narrower token never replaces a wider one. */
  accept(signIn: SignIn, service: ServiceId): Promise<Missing | null> {
    return this.#alone(signIn.id, async () => {
      const { id, email } = signIn;
      if (!scopesOf([service]).every((scope) => signIn.scopes.includes(scope))) {
        throw new Error(`Google did not allow everything that ${labelOf(service)} needs. Sign in again and leave every box ticked.`);
      }
      if ([...this.#accounts.values()].some((other) => other.id !== id && other.email === email)) {
        throw new Error(`${email} now belongs to another Google account. Remove the old one from its Google services in Skydocked, then sign in again.`);
      }
      const previous = this.get(id);
      const existing = previous?.services ?? [];
      const services = [...new Set([...existing, service])];
      const scopes = scopesOf(services);
      const vault = await this.#openVault();
      const refreshToken = signIn.refreshToken ?? (await vault.get(this.#vaultName(id)));
      if (refreshToken === null) return { scopes, consent: true };
      const tokens = signIn.refreshToken === undefined ? await this.#refreshOrNull(refreshToken) : signIn;
      if (tokens === null) return { scopes, consent: true };
      const granted = (scope: string) => tokens.scopes.includes(scope);
      if (!scopes.every(granted)) {
        const rotatedToken = signIn.refreshToken === undefined ? tokens.refreshToken : undefined;
        if (rotatedToken !== undefined && scopesOf(existing).every(granted)) {
          await vault.set(this.#vaultName(id), rotatedToken);
        }
        return { scopes, consent: signIn.refreshToken === undefined || (previous !== undefined && previous.ended !== null) };
      }
      const newest = tokens.refreshToken ?? refreshToken;
      await vault.set(this.#vaultName(id), newest);
      this.#hold(id, tokens, newest);
      const connections = connectionIds(services, previous?.email === email && previous.ended === null ? previous.connections : undefined);
      this.#put({ id, email, nickname: previous?.nickname ?? (this.isEmpty ? 'default' : email), services, refreshedAt: Date.now(), ended: null, connections });
      return null;
    });
  }

  /** Google can only revoke everything at once, so the shared token stays until its last service goes. */
  drop(id: string, service: ServiceId): Promise<boolean> {
    return this.#alone(id, async () => {
      const account = this.get(id);
      if (!account?.services.includes(service)) return false;
      const services = account.services.filter((other) => other !== service);
      if (services.length > 0) {
        this.#put({ ...account, services, connections: connectionIds(services, account.connections) });
        return true;
      }
      const vault = await this.#openVault();
      const refreshToken = await vault.get(this.#vaultName(id));
      await vault.delete(this.#vaultName(id));
      this.#held.delete(id);
      this.#save([...this.#accounts.values()].filter((other) => other.id !== id));
      if (refreshToken !== null) {
        await this.#oauth.revoke(refreshToken).catch((error: unknown) => this.#log.error('Google did not revoke a removed sign-in', describeError(error)));
      }
      return true;
    });
  }

  async renewExpiring(): Promise<void> {
    await this.#renewAll([...this.#held].filter(([, { expiresAt }]) => expiresAt - Date.now() <= RENEW_BEFORE_MS).map(([id]) => id));
  }

  /** Google drops a refresh token that nobody uses for six months. */
  async renewIdle(days: number): Promise<void> {
    const oldest = Date.now() - days * DAY_MS;
    await this.#renewAll([...this.#accounts.values()].filter(({ ended, refreshedAt }) => ended === null && refreshedAt <= oldest).map(({ id }) => id));
  }

  async close(): Promise<void> {
    await Promise.allSettled(this.#queues.values());
  }

  async #renewAll(ids: string[]): Promise<void> {
    const failed = (error: unknown) => this.#log.error('a Google sign-in was not renewed', describeError(error));
    await Promise.all(ids.map((id) => this.accessToken(id).catch(failed)));
  }

  #fresh(id: string, rejected?: string): string | null {
    const held = this.#held.get(id);
    return held && held.token !== rejected && held.expiresAt - Date.now() > RENEW_BEFORE_MS ? held.token : null;
  }

  async #renew(id: string, rejected?: string): Promise<string> {
    const account = this.get(id);
    if (!account) throw new Error('this Google account is no longer connected');
    if (account.ended !== null && account.ended !== 'missing') throw new GrantEnded(account.ended);
    const vault = await this.#openVault();
    const saved = await vault.get(this.#vaultName(id));
    try {
      if (saved === null) throw new GrantEnded('missing');
      const tokens = await this.#oauth.refresh(saved);
      this.#hold(id, tokens, tokens.refreshToken ?? saved);
      if (tokens.refreshToken !== undefined) await vault.set(this.#vaultName(id), tokens.refreshToken);
      this.#put({
        ...account, refreshedAt: Date.now(), ended: null,
        connections: connectionIds(account.services, account.ended === null ? account.connections : undefined),
      });
      return tokens.accessToken;
    } catch (error) {
      const held = this.#held.get(id);
      if (!(error instanceof GrantEnded)) {
        if (held && held.token !== rejected && held.expiresAt > Date.now()) return held.token;
        throw error;
      }
      this.#held.delete(id);
      this.#put({ ...account, ended: error.reason });
      if (error.reason !== 'missing') await vault.delete(this.#vaultName(id));
      throw error;
    }
  }

  async #refreshOrNull(refreshToken: string): Promise<Tokens | null> {
    try {
      return await this.#oauth.refresh(refreshToken);
    } catch (error) {
      if (error instanceof GrantEnded) return null;
      throw error;
    }
  }

  #hold(id: string, { accessToken, expiresAt }: Tokens, refreshToken: string): void {
    this.#secrets.hideRotating(`google ${id}`, [accessToken, refreshToken]);
    this.#held.set(id, { token: accessToken, expiresAt });
  }

  #alone<T>(id: string, work: () => Promise<T>): Promise<T> {
    const done = (this.#queues.get(id) ?? Promise.resolve()).then(work);
    const settled = done.catch(() => {}).then(() => {
      if (this.#queues.get(id) === settled) this.#queues.delete(id);
    });
    this.#queues.set(id, settled);
    return done;
  }

  #read(): z.infer<typeof AccountsFile> {
    try {
      return AccountsFile.parse(JSON.parse(readFileSync(this.#path, 'utf8')));
    } catch (error) {
      throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again:\n${errorMessage(error)}`);
    }
  }

  #put(account: GoogleAccount): void {
    this.#save([...new Map(this.#accounts).set(account.id, account).values()]);
  }

  #save(accounts: GoogleAccount[], preferred = this.#defaults): void {
    const defaults = defaultsOf(accounts, preferred);
    const draft = `${this.#path}.new`;
    rmSync(draft, { force: true });
    writeFileSync(draft, `${JSON.stringify({ accounts, defaults }, null, 2)}\n`, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(draft, this.#path);
    this.#defaults = defaults;
    const previous = this.#accounts;
    this.#accounts = new Map(accounts.map((account) => [account.id, account]));
    for (const before of previous.values()) {
      try {
        this.#changed?.(before, this.get(before.id));
      } catch (error) {
        // The account is already saved. Its caller must still revoke or renew the grant at Google.
        this.#log.error('Google account history was not cleared', describeError(error));
      }
    }
  }
}

function connectionIds(services: ServiceId[], previous?: GoogleAccount['connections']): GoogleAccount['connections'] {
  const sources = services.filter((service) => service === 'calendar' || service === 'tasks' || service === 'gmail');
  if (!sources.length) return undefined;
  return Object.fromEntries(sources.map((service) => [service, previous?.[service] ?? randomUUID()]));
}
