import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync } from 'node:fs';
import { chmod, readdir, rename, rmdir, unlink } from 'node:fs/promises';
import { join, sep } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { ApiKeyValue, type FoundKey } from './api-keys.js';
import type { CliTool } from './cli-provider.js';
import { ACCOUNTS_KEY, ApiBase, providerAccountFolder, readSecretsFile } from './config.js';
import { AccessRefused } from './provider.js';
import { accountKeyName, writeAccounts, type SavedKeys } from './saved-keys.js';
import { AccountId } from './selection.js';

const label = z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u, 'use a single line');
const method = z.enum(['browser', 'device']);
const stored = z.object({
  provider: z.string(), id: AccountId, label, isDefault: z.boolean(),
  endpoint: ApiBase.optional(),
  keyless: z.literal(true).optional(),
  /** The first sign-in is not over, so this is no account yet. */
  isNew: z.literal(true).optional(),
  /** The user removed the computer's own sign-in or key from Skydocked. It still works outside of it. */
  isSetAside: z.literal(true).optional(),
  /** This computer had a CLI sign-in. A CLI forgets one that expired, and then says the same as one that nobody ever signed in to. */
  wasSignedIn: z.literal(true).optional(),
});
type Account = z.infer<typeof stored>;

export const AccountAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), label: label.optional(), value: ApiKeyValue.optional(), method: method.optional(), endpoint: ApiBase.optional(), verify: z.literal(true).optional() }),
  z.strictObject({ action: z.literal('check'), id: AccountId }),
  z.strictObject({ action: z.literal('rename'), id: AccountId, label }),
  z.strictObject({ action: z.literal('replace'), id: z.uuid(), value: ApiKeyValue }),
  z.strictObject({ action: z.literal('default'), id: AccountId }),
  z.strictObject({ action: z.literal('remove'), id: AccountId }),
  z.strictObject({ action: z.literal('restore') }),
  z.strictObject({ action: z.literal('login'), id: z.uuid(), method }),
  z.strictObject({ action: z.literal('status'), id: z.uuid() }),
  z.strictObject({ action: z.literal('submit'), id: z.uuid(), code: z.string().regex(/^[\x21-\x7e]{1,4000}$/) }),
  z.strictObject({ action: z.literal('cancel'), id: z.uuid() }),
]);
export type AccountAction = z.infer<typeof AccountAction>;
type AccountChange = Extract<AccountAction, { action: 'add' | 'rename' | 'replace' | 'default' }>;

const REMOVED = '.removed';
const REMOVE_TRIES = 5;

/**
 * Deletes what a program left behind, whatever it is. A folder can refuse writes, have a name that is not UTF-8, or be nested deeper than a path can be long.
 * So each inner folder moves to the top before it is emptied.
 */
async function removeFolder(folder: string): Promise<void> {
  const folders = [folder];
  for (const each of folders) {
    await chmod(each, 0o700);
    for (const entry of await readdir(each, { withFileTypes: true, encoding: 'buffer' })) {
      const path = Buffer.concat([Buffer.from(each + sep), entry.name]);
      if (!entry.isDirectory()) {
        await unlink(path);
        continue;
      }
      const top = join(folder, randomUUID());
      await chmod(path, 0o700);
      await rename(path, top);
      folders.push(top);
    }
  }
  for (const each of folders.reverse()) await rmdir(each);
}

export const PRIMARY = 'primary';
/** The label that every provider got before accounts could be missing. A record with it has no name of its own. */
const UNNAMED = 'Main';

/**
 * The accounts of each provider. `primary` is what the computer itself has: a CLI sign-in or a named key.
 * It has a record only to keep its name and the choice of the default, so a record does not mean that it exists.
 */
export class ProviderAccounts {
  readonly #home: string;
  readonly #keys: SavedKeys;
  #records: Account[];
  #lastChange: Promise<unknown> = Promise.resolve();

  constructor(home: string, keys: SavedKeys) {
    this.#home = home;
    this.#keys = keys;
    const records = z.array(stored).parse(readSecretsFile(home)[ACCOUNTS_KEY] ?? []);
    this.#records = records.filter(({ isNew }) => !isNew);
    const folder = providerAccountFolder(home);
    const removed = existsSync(folder) ? readdirSync(folder).filter((name) => name.endsWith(REMOVED)).map((name) => name.slice(0, -REMOVED.length)) : [];
    // A sign-in ends with the daemon that started it. A folder that cannot be deleted must not keep agentd from starting.
    for (const id of [...records.flatMap(({ id, isNew }) => (isNew ? [id] : [])), ...removed]) void this.#inOrder(() => this.#deleteProfile(id)).catch(() => {});
  }

  /** The providers with a saved choice, which are the only ones whose default can need to move. */
  get providers(): string[] {
    return [...new Set(this.#records.map(({ provider }) => provider))];
  }

  #group(provider: string): Account[] {
    const saved = this.#records.filter((each) => each.provider === provider);
    if (saved.some(({ id }) => id === PRIMARY)) return saved;
    return [{ provider, id: PRIMARY, label: UNNAMED, isDefault: !saved.some(({ isDefault }) => isDefault) }, ...saved];
  }

  /** `primaryLabel` is null when the computer has no sign-in or key of its own. */
  list(provider: string, primaryLabel: string | null) {
    return this.#group(provider).flatMap(({ id, label, isDefault, isNew = false, isSetAside, endpoint }) => {
      if (id !== PRIMARY) return [{ provider, id, label, isDefault, isNew, ...(endpoint && { endpoint }) }];
      return primaryLabel === null || isSetAside ? [] : [{ provider, id, label: label === UNNAMED ? primaryLabel : label, isDefault, isNew }];
    });
  }

  defaultOf(provider: string): string | undefined {
    return this.#group(provider).find(({ isDefault }) => isDefault)?.id;
  }

  isSetAside(provider: string): boolean {
    return this.#group(provider).some((each) => each.id === PRIMARY && each.isSetAside);
  }

  wasSignedIn(provider: string): boolean {
    return this.#group(provider).some((each) => each.id === PRIMARY && each.wasSignedIn && !each.isSetAside);
  }

  rememberSignIn(provider: string): void {
    if (this.wasSignedIn(provider) || this.isSetAside(provider)) return;
    this.#note(provider, this.#group(provider).map((each) => (each.id === PRIMARY ? { ...each, wasSignedIn: true } : each)));
  }

  hasOthers(provider: string): boolean {
    return this.#records.some((each) => each.provider === provider && each.id !== PRIMARY && !each.isNew);
  }

  /** Moves the default to the first account that exists when the current one does not. Without any account, it stays. */
  settle(provider: string, hasPrimary: boolean): void {
    const group = this.#group(provider);
    const existing = group.filter(({ id, isNew, isSetAside }) => (id === PRIMARY ? hasPrimary && !isSetAside : !isNew));
    const [first] = existing;
    if (!first || existing.some(({ isDefault }) => isDefault)) return;
    this.#note(provider, group.map((each) => ({ ...each, isDefault: each === first })));
  }

  #find(provider: string, id?: string) {
    const account = this.#group(provider).find((each) => id === undefined ? each.isDefault : each.id === id);
    if (!account || account.isSetAside) throw new AccessRefused('no_account', 'This provider account is no longer available. Choose another account.');
    return account;
  }

  endpoint(id?: string): string | undefined {
    return this.#find('openai-compatible', id).endpoint;
  }

  key(provider: string, id?: string): FoundKey | undefined {
    const account = this.#find(provider, id);
    if (account.id === PRIMARY) return undefined;
    const name = accountKeyName(account.id);
    const saved = this.#keys.get(name);
    if (!saved && account.endpoint && account.keyless) return undefined;
    if (!saved) throw new Error('This account needs an API key.');
    return { name, ...saved };
  }

  /** The saved key of an account that may have signed in without one. */
  savedKey(provider: string, id?: string): FoundKey | undefined {
    const account = this.#find(provider, id);
    const saved = account.id === PRIMARY ? undefined : this.#keys.get(accountKeyName(account.id));
    return saved && { name: accountKeyName(account.id), ...saved };
  }

  /** The folder that keeps the sign-in of an account. The first account of a computer has none. */
  profile(provider: string, id?: string): string | undefined {
    const account = this.#find(provider, id);
    if (account.id === PRIMARY) return undefined;
    const root = join(providerAccountFolder(this.#home), account.id);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    return root;
  }

  /** Keep per-call tool isolation. Only the credential location survives the temporary call folder. */
  tool(tool: CliTool, id?: string): CliTool {
    const account = this.#find(tool.kind, id);
    if (account.id === PRIMARY) return tool;
    const root = join(providerAccountFolder(this.#home), account.id);
    mkdirSync(root, { recursive: true, mode: 0o700 });
    const env: Record<string, string> = {
      'codex-cli': { CODEX_HOME: root },
      'claude-cli': { CLAUDE_CONFIG_DIR: root },
      'grok-cli': { GROK_AUTH_PATH: join(root, 'auth.json') },
      'opencode-cli': { XDG_DATA_HOME: root },
    }[tool.kind];
    return {
      ...tool, account: account.id, loginEnv: { HOME: root, ...(tool.kind === 'grok-cli' && { GROK_HOME: root }), ...env },
      isolate: (folder) => ({ HOME: root, ...tool.isolate?.(folder), ...env }),
    };
  }

  /** Adding a key or a custom server creates an account immediately. CLI sign-ins wait for `confirm`. */
  change(provider: string, input: AccountChange, primaryLabel: string | null): Promise<string> {
    return this.#inOrder(() => this.#change(provider, input, primaryLabel));
  }

  async #change(provider: string, input: AccountChange, primaryLabel: string | null): Promise<string> {
    const current = input.action === 'add' ? undefined : this.#find(provider, input.id);
    const id = current?.id ?? randomUUID();
    const wanted = 'label' in input ? input.label : undefined;
    if (wanted !== undefined && this.list(provider, primaryLabel).some((each) => each.id !== id && each.label.toLowerCase() === wanted.toLowerCase())) {
      throw new Error('Choose a different name for this account.');
    }
    if (input.action === 'default' && !this.list(provider, primaryLabel).some((each) => each.id === id && !each.isNew)) {
      throw new Error('Sign in to this account before you make it the default.');
    }
    if (input.action === 'replace' && current?.keyless) {
      // Persist the requirement first. An interrupted keychain write must never restore anonymous access.
      this.#save(provider, this.#group(provider).map((each) => each.id === id ? { ...each, keyless: undefined } : each));
    }
    if ('value' in input && input.value) await this.#keys.set(accountKeyName(id), input.value);
    if (input.action === 'replace') return id;
    // A sign-in can end while the key is saved, so the accounts are read only now.
    const group = this.#group(provider);
    if (input.action === 'add') group.push({
      provider, id, label: input.label ?? this.#freeLabel(provider, input.value ? 'API key' : 'Account', primaryLabel), isDefault: false,
      ...(input.endpoint && { endpoint: input.endpoint, ...(!input.value && { keyless: true }) }),
      ...(!input.value && !input.endpoint && { isNew: true }),
    });
    this.#save(provider, group.map((each) => {
      if (input.action === 'default') return { ...each, isDefault: each.id === id };
      if (each.id === id && input.action === 'rename') return { ...each, label: input.label };
      return each;
    }));
    return id;
  }

  #freeLabel(provider: string, name: string, primaryLabel: string | null): string {
    const taken = this.list(provider, primaryLabel).map(({ label }) => label.toLowerCase());
    for (let i = 1; ; i++) {
      const label = i === 1 ? name : `${name} ${i}`;
      if (!taken.includes(label.toLowerCase())) return label;
    }
  }

  confirm(provider: string, id: string): void {
    if (!this.isNew(id)) return;
    this.#note(provider, this.#group(provider).map(({ isNew, ...each }) => (each.id === id || !isNew ? each : { ...each, isNew })));
  }

  isNew(id: string): boolean {
    return this.#records.some((each) => each.id === id && each.isNew);
  }

  remove(provider: string, id: string): Promise<void> {
    return this.#inOrder(async () => {
      this.#find(provider, id);
      if (!this.isNew(id)) await this.#keys.delete(accountKeyName(id));
      this.#save(provider, this.#group(provider).filter((each) => each.id !== id));
      await this.#deleteProfile(id);
    });
  }

  #inOrder<T>(change: () => Promise<T>): Promise<T> {
    const done = this.#lastChange.then(change);
    this.#lastChange = done.catch(() => {});
    return done;
  }

  setAside(provider: string, isSetAside: boolean): void {
    if (this.isSetAside(provider) === isSetAside) return;
    this.#save(provider, this.#group(provider).map(({ isSetAside: _, wasSignedIn: _signedIn, ...each }) => (each.id === PRIMARY && isSetAside ? { ...each, isSetAside } : each)));
  }

  /** The key or sign-in is gone, so the next one must not get its name. */
  forgetPrimary(provider: string): void {
    this.#save(provider, this.#group(provider).map(({ wasSignedIn: _, ...each }) => (each.id === PRIMARY ? { ...each, label: UNNAMED } : each)));
  }

  /** Saves what agentd can find out again, so reading the accounts still works when the file cannot change. */
  #note(provider: string, group: Account[]): void {
    try {
      this.#save(provider, group);
    } catch {
      this.#records = this.#with(provider, group);
    }
  }

  #save(provider: string, group: Account[]): void {
    const records = this.#with(provider, group);
    writeAccounts(this.#home, records);
    this.#records = records;
  }

  /** Always leaves one default, so that a turn never finds none while `settle` asks a CLI whether it is signed in. */
  #with(provider: string, group: Account[]): Account[] {
    const usable = group.filter(({ isNew, isSetAside }) => !isNew && !isSetAside);
    const next = usable.find(({ isDefault }) => isDefault) ?? usable.find(({ id }) => id !== PRIMARY) ?? group.find(({ id }) => id === PRIMARY);
    return [...this.#records.filter((each) => each.provider !== provider), ...group.map((each) => ({ ...each, isDefault: each === next }))];
  }

  /** The new name lets the next start finish a deletion that this one could not. */
  async #deleteProfile(id: string): Promise<void> {
    const folder = join(providerAccountFolder(this.#home), id);
    const removed = folder + REMOVED;
    if (existsSync(folder)) await rename(folder, removed);
    for (let tries = 1; existsSync(removed); tries++) {
      try {
        await removeFolder(removed);
      } catch (error) {
        if (tries === REMOVE_TRIES) throw error;
        await sleep(100);
      }
    }
  }
}
