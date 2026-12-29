import { randomUUID } from 'node:crypto';
import { mkdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { ApiKeyValue, type FoundKey } from './api-keys.js';
import type { CliTool } from './cli-provider.js';
import { ACCOUNTS_KEY, providerAccountFolder, readSecretsFile, writeSecretsFile } from './config.js';
import type { Secrets } from './secrets.js';
import { AccountId } from './selection.js';

const label = z.string().trim().min(1).max(60).regex(/^[^\p{Cc}]+$/u, 'use a single line');
const method = z.enum(['browser', 'device']);
const stored = z.object({
  provider: z.string(), id: AccountId, label, isDefault: z.boolean(), value: ApiKeyValue.optional(),
});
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

const secretName = (id: string) => 'PROVIDER_' + id.replaceAll('-', '_');

/** The original system login / environment key is always addressable, even after changing defaults. */
export class ProviderAccounts {
  readonly #home: string;
  readonly #secrets: Secrets;
  #records: Account[];

  constructor(home: string, secrets: Secrets) {
    this.#home = home;
    this.#secrets = secrets;
    this.#records = z.array(stored).parse(readSecretsFile(home)[ACCOUNTS_KEY] ?? []);
    secrets.hide(Object.fromEntries(this.#records.flatMap(({ id, value }) => value ? [[secretName(id), value]] : [])));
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
    if (!account.value) throw new Error('This account needs an API key.');
    return { name: secretName(account.id), value: account.value, source: 'secrets.json' };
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

  change(provider: string, input: Extract<AccountAction, { action: 'add' | 'rename' | 'replace' | 'default' | 'remove' }>): string {
    const group = this.#group(provider);
    const id = input.action === 'add' ? randomUUID() : this.#find(provider, input.id).id;
    if ('label' in input && group.some((each) => each.id !== id && each.label.toLowerCase() === input.label.toLowerCase())) {
      throw new Error('Choose a different name for this account.');
    }
    if ('value' in input && input.value) this.#secrets.hide({ [secretName(id)]: input.value });
    if (input.action === 'add') group.push({ provider, id, label: input.label, isDefault: false, value: input.value });
    if (input.action === 'remove' && this.#find(provider, id).isDefault) throw new Error('Choose another default before removing this account.');
    const next = group.filter((each) => input.action !== 'remove' || each.id !== id).map((each) => {
      if (input.action === 'default') return { ...each, isDefault: each.id === id };
      if (each.id === id && input.action === 'rename') return { ...each, label: input.label };
      if (each.id === id && input.action === 'replace') return { ...each, value: input.value };
      return each;
    });
    const records = [...this.#records.filter((each) => each.provider !== provider), ...next];
    writeSecretsFile(this.#home, { ...readSecretsFile(this.#home), [ACCOUNTS_KEY]: records });
    this.#records = records;
    if (input.action === 'remove') rmSync(join(providerAccountFolder(this.#home), id), { recursive: true, force: true });
    return id;
  }
}
