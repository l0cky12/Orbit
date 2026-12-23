import { z } from 'zod';
import { loadSecrets, saveSecrets, type ProviderConfig } from './config.js';
import type { ApiKey } from './provider.js';
import { MIN_SECRET_LENGTH, type Secrets } from './secrets.js';

export const ANTHROPIC_KEY_NAME = 'ANTHROPIC_API_KEY';
const MAX_KEY_LENGTH = 4_000;
const KEY_HEADER = /^[ \t]*x-api-key[ \t]*:[ \t]*(\S+)/im;

export const ApiKeyValue = z
  .string()
  .trim()
  .min(MIN_SECRET_LENGTH, `must have at least ${MIN_SECRET_LENGTH} characters`)
  .max(MAX_KEY_LENGTH, `must have at most ${MAX_KEY_LENGTH} characters`)
  .regex(/^[\x21-\x7e]*$/, 'must have only characters that an HTTP header can carry');

export const noKey = (provider: string, name: string) => `${provider} has no API key: set ${name} in the daemon environment or in secrets.json`;

export function savedKeyName(config: ProviderConfig): string | undefined {
  if (config.kind === 'anthropic') return ANTHROPIC_KEY_NAME;
  return 'apiKeyName' in config ? config.apiKeyName : undefined;
}

function environmentKeys(config: ProviderConfig): ApiKey[] {
  const name = savedKeyName(config);
  if (name === undefined) return [];
  const { ANTHROPIC_CUSTOM_HEADERS, ANTHROPIC_AUTH_TOKEN, [name]: value } = process.env;
  const variables = config.kind === 'anthropic' ? { ANTHROPIC_CUSTOM_HEADERS: ANTHROPIC_CUSTOM_HEADERS?.match(KEY_HEADER)?.[1], [name]: value, ANTHROPIC_AUTH_TOKEN } : { [name]: value };
  return Object.entries(variables).flatMap(([variable, text]) => (text?.trim() ? [{ name: variable, value: text.trim() }] : []));
}

export type FoundKey = ApiKey & { source: 'environment' | 'secrets.json' };
export type KeyStatus = { name: string; configured: boolean; source: FoundKey['source'] | null; shadowedBy: string | null };

export class ApiKeys {
  readonly #home: string;
  readonly #secrets: Secrets;
  readonly #saved: Map<string, string>;

  constructor(home: string, stored: Record<string, string>, secrets: Secrets, configs: ProviderConfig[]) {
    this.#home = home;
    this.#secrets = secrets;
    const names = configs.map(savedKeyName);
    this.#saved = new Map(Object.entries(stored).flatMap(([name, value]) => (names.includes(name) ? [[name, value.trim()]] : [])));
    secrets.hide(Object.fromEntries(this.#saved));
    for (const { name, value } of configs.flatMap(environmentKeys)) {
      if (value.length >= MIN_SECRET_LENGTH) secrets.hide({ [name]: value });
    }
  }

  find(config: ProviderConfig): FoundKey | undefined {
    const found = this.#locate(config);
    const problem = found && ApiKeyValue.safeParse(found.value).error?.issues[0]?.message;
    if (problem) throw new Error(`the API key of ${config.kind} in ${found.name} ${problem}`);
    return found;
  }

  status(config: ProviderConfig): KeyStatus | null {
    const name = savedKeyName(config);
    if (name === undefined) return null;
    const found = this.#locate(config);
    const shadowedBy = found?.source === 'environment' && this.#saved.has(name) ? found.name : null;
    return { name, configured: found !== undefined, source: found?.source ?? null, shadowedBy };
  }

  save(name: string, value: string): void {
    this.#secrets.hide({ [name]: value });
    saveSecrets(this.#home, { ...loadSecrets(this.#home), [name]: value });
    this.#saved.set(name, value);
  }

  remove(name: string): void {
    const { [name]: removed, ...others } = loadSecrets(this.#home);
    if (removed !== undefined) saveSecrets(this.#home, others);
    this.#saved.delete(name);
  }

  #locate(config: ProviderConfig): FoundKey | undefined {
    const [fromEnvironment] = environmentKeys(config);
    if (fromEnvironment) return { ...fromEnvironment, source: 'environment' };
    const name = savedKeyName(config);
    const value = name && this.#saved.get(name);
    return name && value ? { name, value, source: 'secrets.json' } : undefined;
  }
}
