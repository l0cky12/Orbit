import { randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Keychain } from '../../keychain.js';
import { errorMessage } from '../../logger.js';
import type { Secrets } from '../../secrets.js';
import { secretName, VaultEntry, VaultFormProblem, type Saved, type VaultForm } from './form.js';

const PREFIX = 'vault:';
/* Values that a later one replaced. They stay redacted, because old files can still hold them. */
const OLD_PREFIX = 'vault-old:';
const placeholders = (names: string[]) => names.map((name) => `{{secret:${name}}}`).join(', ');

/** Keeps each entry in the keychain as one item, so a crash cannot save half a sign-in. */
export class Vault {
  readonly #marker: string;
  readonly #openKeychain: () => Promise<Keychain>;
  readonly #secrets: Secrets;
  readonly #isUnfinished: (savedBy: Saved['savedBy']) => boolean;
  #entries = new Map<string, VaultEntry>();
  #opened: Promise<Keychain> | null = null;

  constructor(deps: { home: string; openKeychain: () => Promise<Keychain>; secrets: Secrets; isUnfinished: (savedBy: Saved['savedBy']) => boolean }) {
    this.#marker = join(deps.home, 'vault-in-use');
    this.#openKeychain = deps.openKeychain;
    this.#secrets = deps.secrets;
    this.#isUnfinished = deps.isUnfinished;
  }

  /** Engine turns wait for this, because nothing can keep a saved value out of a chat before the Vault is open. A Vault without entries asks for no keyring. */
  ready = async (): Promise<void> => {
    if (existsSync(this.#marker)) await this.open();
  };

  async open(): Promise<Keychain> {
    this.#opened ??= this.#load();
    try {
      return await this.#opened;
    } catch (error) {
      this.#opened = null;
      throw this.#unavailable('The keychain of this computer is not available. Unlock it and try again', error);
    }
  }

  /** Reads everything again, which takes back each entry whose call was not approved. */
  async reload(): Promise<void> {
    this.#opened = null;
    await this.open();
  }

  has(name: string): boolean {
    return this.#entries.has(name);
  }

  placeholdersOf(name: string): string {
    return placeholders(this.#namesOf(name));
  }

  /** Why the form cannot be saved under its names, in words for the Bot. */
  conflictOf(form: VaultForm): string | null {
    const own = this.#namesOf(form.name);
    if (own.length > 0 && !form.replace) return `the Vault already has ${form.name}. Use it with ${placeholders(own)}. If the user wants to change it, ask again with replace set to true.`;
    const taken = form.fields.map(({ name }) => secretName(form, name)).filter((name) => this.#secrets.names.includes(name) && !own.includes(name));
    return taken.length > 0 ? `another secret already has the name ${taken.join(', ')}. Choose another name for the entry.` : null;
  }

  async put(name: string, saved: Saved): Promise<void> {
    const keychain = await this.open();
    const before = this.#entries.get(name);
    const entry: VaultEntry = before ? { ...saved, replaced: { savedBy: before.savedBy, fields: before.fields } } : saved;
    this.#hide(entry);
    try {
      writeFileSync(this.#marker, '', { mode: 0o600, flush: true });
      if (before?.replaced) await keychain.set(OLD_PREFIX + randomUUID(), JSON.stringify(before.replaced));
      await keychain.set(PREFIX + name, JSON.stringify(entry));
    } catch (error) {
      await this.reload().catch(() => {});
      throw this.#unavailable('The keychain did not save it', error);
    }
    this.#offer(new Map(this.#entries).set(name, entry));
  }

  async #load(): Promise<Keychain> {
    const keychain = await this.#openKeychain();
    const saved = new Map<string, VaultEntry>();
    const old: Saved[] = [];
    for (const item of await keychain.list()) {
      if (!item.startsWith(PREFIX) && !item.startsWith(OLD_PREFIX)) continue;
      const text = await keychain.get(item);
      if (text === null) continue;
      const entry = VaultEntry.parse(JSON.parse(text));
      if (item.startsWith(PREFIX)) saved.set(item.slice(PREFIX.length), entry);
      else old.push(entry);
    }
    const unfinished = [...saved].filter(([, { savedBy }]) => this.#isUnfinished(savedBy));
    for (const entry of [...old, ...saved.values()]) this.#hide(entry);
    for (const [name, { replaced }] of unfinished) {
      if (replaced) await keychain.set(PREFIX + name, JSON.stringify(replaced));
      else await keychain.delete(PREFIX + name);
      if (replaced) saved.set(name, replaced);
      else saved.delete(name);
    }
    this.#offer(saved);
    return keychain;
  }

  #hide(entry: VaultEntry): void {
    const secret = [...(entry.replaced?.fields ?? []), ...entry.fields].filter((field) => field.secret);
    for (const { name, value } of secret) this.#secrets.hide({ [name]: value });
  }

  #offer(entries: Map<string, VaultEntry>): void {
    this.#secrets.withdraw([...this.#entries.keys()].flatMap(this.#namesOf));
    this.#entries = entries;
    for (const { fields } of entries.values()) this.#secrets.offer(Object.fromEntries(fields.map(({ name, value }) => [name, value])));
  }

  #namesOf = (name: string): string[] => this.#entries.get(name)?.fields.map((field) => field.name) ?? [];

  #unavailable = (what: string, cause: unknown) => new VaultFormProblem('unavailable', `${what}: ${this.#secrets.redact(errorMessage(cause))}`, { cause });
}
