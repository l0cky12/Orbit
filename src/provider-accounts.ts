import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ApiKeyValue, type FoundKey } from './api-keys.js';
import type { CliTool } from './cli-provider.js';
import { ACCOUNTS_KEY, providerAccountFolder, readSecretsFile } from './config.js';
import { accountKeyName, writeAccounts, type SavedKeys } from './saved-keys.js';
import { AccountId } from './selection.js';

const label = z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u, 'use a single line');
const method = z.enum(['browser', 'device']);
const stored = z.object({ provider: z.string(), id: AccountId, label, isDefault: z.boolean() });
type Account = z.infer<typeof stored>;

export const AccountAction = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('add'), label, value: ApiKeyValue.optional(), method: method.optional() }),
  z.strictObject({ action: z.literal('rename'), id: AccountId, label }),
  z.strictObject({ action: z.literal('replace'), id: z.uuid(), value: ApiKeyValue }),
  z.strictObject({ action: z.literal('default'), id: AccountId }),
  z.strictObject({ action: z.literal('remove'), id: z.uuid() }),
  z.strictObject({ action: z.literal('login'), id: z.uuid(), method }),
  z.strictObject({ action: z.literal('status'), id: z.uuid() }),
  z.strictObject({ action: z.literal('submit'), id: z.uuid(), code: z.string().regex(/^[\x21-\x7e]{1,4000}$/) }),
  z.strictObject({ action: z.literal('cancel'), id: z.uuid() }),
]);
export type AccountAction = z.infer<typeof AccountAction>;
type AccountChange = Extract<AccountAction, { action: 'add' | 'rename' | 'replace' | 'default' | 'remove' }>;

/** The original system login / environment key is always addressable, even after changing defaults. */
export class ProviderAccounts {
  readonly #home: string;
  readonly #keys: SavedKeys;
  #records: Account[];
  #lastChange: Promise<unknown> = Promise.resolve();

  constructor(home: string, keys: SavedKeys) {
    this.#home = home;
    this.#keys = keys;
    this.#records = z.array(stored).parse(readSecretsFile(home)[ACCOUNTS_KEY] ?? []);
  }

  #group(provider: string): Account[] {
    const saved = this.#records.filter((each) => each.provider === provider);
    if (saved.some(({ id }) => id === 'primary')) return saved;
    return [{ provider, id: 'primary', label: 'Main', isDefault: true }, ...saved];
  }

  list(provider: string) {
    return this.#group(provider).map(({ id, label, isDefault }) => ({ provider, id, label, isDefault }));
  }

  #find(provider: string, id?: string) {
    const account = this.#group(provider).find((each) => id === undefined ? each.isDefault : each.id === id);
    if (!account) throw new Error('This provider account is no longer available. Choose another account.');
    return account;
  }

  key(provider: string, id?: string): FoundKey | undefined {
    const account = this.#find(provider, id);
    if (account.id === 'primary') return undefined;
    const name = accountKeyName(account.id);
    const saved = this.#keys.get(name);
    if (!saved) throw new Error('This account needs an API key.');
    return { name, ...saved };
  }

  /** Keep per-call tool isolation. Only the credential location survives the temporary call folder. */
  tool(tool: CliTool, id?: string): CliTool {
    const account = this.#find(tool.kind, id);
    if (account.id === 'primary') return tool;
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

  change(provider: string, input: AccountChange): Promise<string> {
    const done = this.#lastChange.then(() => this.#change(provider, input));
    this.#lastChange = done.catch(() => {});
    return done;
  }

  async #change(provider: string, input: AccountChange): Promise<string> {
    const group = this.#group(provider);
    const id = input.action === 'add' ? randomUUID() : this.#find(provider, input.id).id;
    if ('label' in input && group.some((each) => each.id !== id && each.label.toLowerCase() === input.label.toLowerCase())) {
      throw new Error('Choose a different name for this account.');
    }
    if (input.action === 'add') group.push({ provider, id, label: input.label, isDefault: false });
    if (input.action === 'remove' && this.#find(provider, id).isDefault) throw new Error('Choose another default before removing this account.');
    if ('value' in input && input.value) await this.#keys.set(accountKeyName(id), input.value);
    if (input.action === 'replace') return id;
    if (input.action === 'remove') await this.#keys.delete(accountKeyName(id));
    const next = group.filter((each) => input.action !== 'remove' || each.id !== id).map((each) => {
      if (input.action === 'default') return { ...each, isDefault: each.id === id };
      if (each.id === id && input.action === 'rename') return { ...each, label: input.label };
      return each;
    });
    const records = [...this.#records.filter((each) => each.provider !== provider), ...next];
    writeAccounts(this.#home, records);
    this.#records = records;
    if (input.action === 'remove') rmSync(join(providerAccountFolder(this.#home), id), { recursive: true, force: true });
    return id;
  }
}
