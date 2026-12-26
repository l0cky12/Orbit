import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { loadSecrets, saveSecrets } from '../config.js';
import type { Keychain } from '../keychain.js';
import { errorMessage, type Logger } from '../logger.js';
import type { LiveSecret, LiveSecrets, Secrets } from '../secrets.js';
import { Entry, Fields, hiddenValues, identityOf, reservedNames, valuesOf, viewOf, wantedHandle, withChange, type Draft, type EntryView, type NamedValue } from './entries.js';
import { mergedInto, readImport, type ImportRead } from './imports.js';
import { VaultProblem } from './problem.js';
import { providerNamed, testKey, type KeyTest } from './providers.js';
import { KEY_BYTES, seal, Sealed, unseal } from './seal.js';
import { totpCode, type TotpCode } from './totp.js';

const KEY_NAME = 'vault-key';
const CONTEXT = 'orbit-vault-v1';
const VaultFile = z.object({ version: z.literal(1), sealed: Sealed });
const Contents = z.object({ entries: z.array(Entry) });

export type Saved = { added: number; updated: number; unchanged: number };

/**
 * Keeps every entry in one encrypted file, `vault.enc`, and its key in the keychain. So an import or a restore of hundreds of
 * entries is one write that happens or does not, and it asks the keychain once.
 */
export class VaultStore implements LiveSecrets {
  readonly #home: string;
  readonly #path: string;
  readonly #openKeychain: () => Promise<Keychain>;
  readonly #secrets: Secrets;
  readonly #logger: Logger;
  readonly #fetch: typeof fetch;
  #opening: Promise<Buffer> | null = null;
  #entries: ReadonlyMap<string, Entry> = new Map();
  #values: ReadonlyMap<string, { entry: Entry; value: NamedValue }> = new Map();
  #lastChange: Promise<unknown> = Promise.resolve();

  constructor(deps: { home: string; openKeychain: () => Promise<Keychain>; secrets: Secrets; logger: Logger; fetch?: typeof fetch | undefined }) {
    this.#home = deps.home;
    this.#path = join(deps.home, 'vault.enc');
    this.#openKeychain = deps.openKeychain;
    this.#secrets = deps.secrets;
    this.#logger = deps.logger;
    this.#fetch = deps.fetch ?? fetch;
  }

  /** Turns wait for this, because agentd can keep a saved value out of a chat only after it has read it. An empty Vault never opens the keychain. */
  ready = async (): Promise<void> => {
    if (existsSync(this.#path)) await this.#open();
  };

  names = (): string[] => [...this.#values.keys()];

  read = (name: string): LiveSecret | null => {
    const found = this.#values.get(name)?.value;
    return found ? { value: found.value(), isSecret: found.isSecret } : null;
  };

  used(names: string[], by: string): void {
    const ids = new Set(names.flatMap((name) => this.#values.get(name)?.entry.id ?? []));
    if (ids.size === 0) return;
    const lastUsed = { by: by || 'A Bot', at: new Date().toISOString() };
    this.#change((entries) => {
      for (const id of ids) {
        const entry = entries.get(id);
        if (entry) entries.set(id, { ...entry, lastUsed });
      }
    }).catch((error: unknown) => this.#logger.error('cannot save when a Vault entry was used', { error: errorMessage(error) }));
  }

  /**
   * Moves the names that `secrets.json` offers to Bots into the Vault. A name leaves the file only after the Vault gives back the same value.
   * A name that the Vault already has with another value stays in the file, because agentd cannot know which one is newer.
   */
  async migrate(names: string[]): Promise<void> {
    if (names.length === 0) return;
    const offered = Object.entries(loadSecrets(this.#home)).filter(([name]) => names.includes(name));
    const found = offered.flatMap(([name, value]) => Fields.safeParse({ category: 'api_key', name, value, provider: providerNamed(name) }).data ?? []);
    await this.#change((entries) => {
      const known = new Set([...entries.values()].map(({ fields }) => identityOf(fields)));
      saveInto(entries, found.filter((fields) => !known.has(identityOf(fields))));
    });
    const saved = new Map([...this.#readFile(await this.#open()).values()].flatMap(({ fields }) => (fields.category === 'api_key' ? [[fields.name, fields.value]] : [])));
    const moved = offered.flatMap(([name, value]) => (saved.get(name) === value ? [name] : []));
    saveSecrets(this.#home, Object.fromEntries(Object.entries(loadSecrets(this.#home)).filter(([name, value]) => !moved.includes(name) || saved.get(name) !== value)));
    this.#secrets.withdraw(names.filter((name) => saved.has(name)));
    this.#logger.info('moved secrets from secrets.json to the Vault', { moved: moved.length, left: offered.length - moved.length });
  }

  async list(): Promise<EntryView[]> {
    await this.ready();
    return [...this.#entries.values()].map(viewOf).sort((a, b) => a.title.localeCompare(b.title));
  }

  async listForBots(): Promise<{ view: EntryView; names: string[] }[]> {
    await this.ready();
    return [...this.#entries.values()].map((entry) => ({ view: viewOf(entry), names: valuesOf(entry, currentCode).map(({ name }) => name) }));
  }

  async add(draft: Draft): Promise<EntryView> {
    return this.#change((entries) => {
      if ([...entries.values()].some(({ fields }) => identityOf(fields) === identityOf(draft))) throw new VaultProblem('conflict', `${describe(draft)} is already in the Vault. Edit that entry instead.`);
      return viewOf(put(entries, draft));
    });
  }

  async update(id: string, change: unknown): Promise<EntryView> {
    return this.#change((entries) => {
      const before = known(entries.get(id));
      const fields = withChange(before.fields, change);
      const same = [...entries.values()].find((other) => other.id !== id && identityOf(other.fields) === identityOf(fields));
      if (same) throw new VaultProblem('conflict', `${describe(fields)} is already in the Vault.`);
      const isRenamedKey = fields.category === 'api_key' && fields.name !== before.handle;
      const handle = isRenamedKey ? freeHandle(entries, fields, id) : before.handle;
      const entry = { ...before, handle, fields, updatedAt: new Date().toISOString() };
      entries.set(id, entry);
      return viewOf(entry);
    });
  }

  async remove(id: string): Promise<void> {
    await this.#change((entries) => {
      if (!entries.delete(id)) throw missing();
    });
  }

  async code(id: string): Promise<TotpCode> {
    await this.ready();
    const { fields } = known(this.#entries.get(id));
    if (fields.category !== 'login' || !fields.totp) throw new VaultProblem('invalid', 'This entry has no 2FA key.');
    return totpCode(fields.totp);
  }

  async test(id: string): Promise<KeyTest> {
    await this.ready();
    const { fields } = known(this.#entries.get(id));
    if (fields.category !== 'api_key' || !fields.provider) throw new VaultProblem('invalid', 'Orbit has no test for this entry.');
    return testKey(fields.provider, fields.value, this.#fetch);
  }

  async previewImport(text: string): Promise<ImportRead> {
    await this.ready();
    return readImport(text, [...this.#entries.values()].map(({ fields }) => fields));
  }

  /** Saves the chosen rows. A row that would now replace an entry is left out unless it is in `replace`, because the Vault can change after the preview. */
  async import(text: string, rows: number[], replace: number[]): Promise<Saved> {
    const [chosen, mayReplace] = [new Set(rows), new Set(replace)];
    return this.#change((entries) => {
      const picked = readImport(text, [...entries.values()].map(({ fields }) => fields)).rows.filter(({ index }) => chosen.has(index));
      const wanted = picked.flatMap(({ index, status, fields }) => (fields && (status === 'new' || mayReplace.has(index)) ? [fields] : []));
      const saved = saveInto(entries, wanted);
      return { ...saved, unchanged: saved.unchanged + picked.length - wanted.length };
    });
  }

  async entries(): Promise<Entry[]> {
    await this.ready();
    return [...this.#entries.values()];
  }

  /** Adds what is missing, and keeps the newer one of two versions, so restoring twice changes nothing more. */
  async restore(backup: Entry[]): Promise<Saved> {
    return this.#change((entries) => {
      const saved = { added: 0, updated: 0, unchanged: 0 };
      for (const entry of backup) {
        const before = [...entries.values()].find(({ fields }) => identityOf(fields) === identityOf(entry.fields)) ?? entries.get(entry.id);
        if (!before) {
          entries.set(entry.id, { ...entry, handle: freeHandle(entries, entry.fields, entry.id, entry.handle) });
          saved.added++;
        } else if (isDeepStrictEqual(before.fields, entry.fields) || before.updatedAt >= entry.updatedAt) {
          saved.unchanged++;
        } else {
          const isRenamedKey = entry.fields.category === 'api_key' && entry.fields.name !== before.handle;
          const handle = isRenamedKey ? freeHandle(entries, entry.fields, before.id) : before.handle;
          entries.set(before.id, { ...before, handle, fields: entry.fields, updatedAt: entry.updatedAt });
          saved.updated++;
        }
      }
      return saved;
    });
  }

  /** Runs one change at a time on a copy, so a change that fails leaves the Vault as it was. */
  #change<T>(change: (entries: Map<string, Entry>) => T): Promise<T> {
    const done = this.#lastChange.then(async () => {
      const key = await this.#open();
      const next = new Map(this.#entries);
      const result = change(next);
      this.#writeFile(key, next);
      this.#show(next);
      return result;
    });
    this.#lastChange = done.catch(() => {});
    return done;
  }

  async #open(): Promise<Buffer> {
    this.#opening ??= this.#load();
    try {
      return await this.#opening;
    } catch (error) {
      this.#opening = null;
      if (error instanceof VaultProblem) throw error;
      throw new VaultProblem('locked', 'The Vault is locked. Unlock the keyring of this computer and try again.', { cause: error });
    }
  }

  async #load(): Promise<Buffer> {
    const keychain = await this.#openKeychain();
    const saved = await keychain.get(KEY_NAME);
    if (saved === null && existsSync(this.#path)) {
      throw new VaultProblem('locked', `The keychain of this computer no longer has the key of the Vault. To start with an empty Vault, move ${this.#path} away. Then restore your backup.`);
    }
    const key = saved === null ? randomBytes(KEY_BYTES) : Buffer.from(saved, 'base64');
    if (saved === null) await keychain.set(KEY_NAME, key.toString('base64'));
    this.#show(this.#readFile(key));
    return key;
  }

  #readFile(key: Buffer): Map<string, Entry> {
    if (!existsSync(this.#path)) return new Map();
    try {
      const { sealed } = VaultFile.parse(JSON.parse(readFileSync(this.#path, 'utf8')));
      const { entries } = Contents.parse(JSON.parse(unseal(key, sealed, CONTEXT)));
      return new Map(entries.map((entry) => [entry.id, entry]));
    } catch {
      throw new VaultProblem('locked', `Orbit can't open ${this.#path}. The file is damaged, or it belongs to another keychain. To start with an empty Vault, move it away. Then restore your backup.`);
    }
  }

  #writeFile(key: Buffer, entries: ReadonlyMap<string, Entry>): void {
    const contents = Contents.parse({ entries: [...entries.values()] });
    const file: z.infer<typeof VaultFile> = { version: 1, sealed: seal(key, JSON.stringify(contents), CONTEXT) };
    const draft = `${this.#path}.new`;
    rmSync(draft, { force: true });
    writeFileSync(draft, `${JSON.stringify(file)}\n`, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(draft, this.#path);
  }

  #show(entries: ReadonlyMap<string, Entry>): void {
    const values = [...entries.values()].flatMap((entry) => valuesOf(entry, currentCode).map((value) => [value.name, { entry, value }] as const));
    this.#secrets.hideAll([...entries.values()].flatMap(hiddenValues));
    this.#entries = entries;
    this.#values = new Map(values);
  }
}

const currentCode = (totp: Parameters<typeof totpCode>[0]) => totpCode(totp).code;
const missing = () => new VaultProblem('missing', 'This entry is no longer in the Vault.');

function known(entry: Entry | undefined): Entry {
  if (!entry) throw missing();
  return entry;
}

function describe(fields: Fields): string {
  switch (fields.category) {
    case 'api_key':
      return fields.name;
    case 'login':
      return `The login ${fields.username || fields.title}`;
    case 'contact':
      return fields.fullName;
    case 'card':
      return `The card ending in ${fields.number.slice(-4)}`;
  }
}

function put(entries: Map<string, Entry>, fields: Fields): Entry {
  const id = randomUUID();
  const entry: Entry = { id, handle: freeHandle(entries, fields, id), updatedAt: new Date().toISOString(), lastUsed: null, fields };
  entries.set(id, entry);
  return entry;
}

function saveInto(entries: Map<string, Entry>, all: Fields[]): Saved {
  const saved = { added: 0, updated: 0, unchanged: 0 };
  const byIdentity = new Map([...entries.values()].map((entry) => [identityOf(entry.fields), entry]));
  for (const fields of all) {
    const before = byIdentity.get(identityOf(fields));
    const merged = before ? mergedInto(before.fields, fields) : fields;
    if (before && isDeepStrictEqual(before.fields, merged)) {
      saved.unchanged++;
      continue;
    }
    const entry = before ? { ...before, fields: merged, updatedAt: new Date().toISOString() } : put(entries, fields);
    entries.set(entry.id, entry);
    byIdentity.set(identityOf(merged), entry);
    saved[before ? 'updated' : 'added']++;
  }
  return saved;
}

/** No two entries can answer to one name. A key keeps its exact name or is refused, because scripts expect that name. */
function freeHandle(entries: ReadonlyMap<string, Entry>, fields: Fields, id: string, wanted = wantedHandle(fields)): string {
  const taken = new Set([...entries.values()].filter((entry) => entry.id !== id).flatMap((entry) => [entry.handle, ...reservedNames(entry.handle, entry.fields)]));
  const isFree = (handle: string) => !taken.has(handle) && reservedNames(handle, fields).every((name) => !taken.has(name));
  if (isFree(wanted)) return wanted;
  if (fields.category === 'api_key') throw new VaultProblem('conflict', `Another entry already uses the name ${wanted}.`);
  for (let count = 2; ; count++) if (isFree(`${wanted}_${count}`)) return `${wanted}_${count}`;
}
