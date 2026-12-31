import { z } from 'zod';
import { AccessRefused, type ApiKey } from './provider.js';
import type { SavedKey, SavedKeys } from './saved-keys.js';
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

export const noKey = (provider: string, name: string) => new AccessRefused('no_account', `${provider} has no API key: set ${name} in the daemon environment or in secrets.json`);

export type KeyOwner = { kind: string; apiKeyName?: string | undefined };

export function savedKeyName(config: KeyOwner): string | undefined {
  if (config.kind === 'anthropic') return ANTHROPIC_KEY_NAME;
  return config.apiKeyName;
}

function environmentKeys(config: KeyOwner): ApiKey[] {
  const name = savedKeyName(config);
  if (name === undefined) return [];
  const { ANTHROPIC_CUSTOM_HEADERS, ANTHROPIC_AUTH_TOKEN, [name]: value } = process.env;
  const variables = config.kind === 'anthropic' ? { ANTHROPIC_CUSTOM_HEADERS: ANTHROPIC_CUSTOM_HEADERS?.match(KEY_HEADER)?.[1], [name]: value, ANTHROPIC_AUTH_TOKEN } : { [name]: value };
  return Object.entries(variables).flatMap(([variable, text]) => (text?.trim() ? [{ name: variable, value: text.trim() }] : []));
}

export type FoundKey = ApiKey & { source: 'environment' | SavedKey['source'] };
export type KeyStatus = { name: string; configured: boolean; source: FoundKey['source'] | null; shadowedBy: string | null };

export class ApiKeys {
  readonly #saved: SavedKeys;

  constructor(saved: SavedKeys, secrets: Secrets, configs: KeyOwner[]) {
    this.#saved = saved;
    for (const { name, value } of configs.flatMap(environmentKeys)) {
      if (value.length >= MIN_SECRET_LENGTH) secrets.hide({ [name]: value });
    }
  }

  ready = (): Promise<void> => this.#saved.ready();

  find(config: KeyOwner): FoundKey | undefined {
    const found = this.#locate(config);
    const problem = found && ApiKeyValue.safeParse(found.value).error?.issues[0]?.message;
    if (problem) throw new Error(`the API key of ${config.kind} in ${found.name} ${problem}`);
    return found;
  }

  status(config: KeyOwner): KeyStatus | null {
    const name = savedKeyName(config);
    if (name === undefined) return null;
    const found = this.#locate(config);
    const shadowedBy = found?.source === 'environment' && this.#saved.get(name) ? found.name : null;
    return { name, configured: found !== undefined, source: found?.source ?? null, shadowedBy };
  }

  save = (name: string, value: string): Promise<void> => this.#saved.set(name, value);

  remove = (name: string): Promise<void> => this.#saved.delete(name);

  #locate(config: KeyOwner): FoundKey | undefined {
    const [fromEnvironment] = environmentKeys(config);
    if (fromEnvironment) return { ...fromEnvironment, source: 'environment' };
    const name = savedKeyName(config);
    const saved = name === undefined ? undefined : this.#saved.get(name);
    return name && saved ? { name, ...saved } : undefined;
  }
}
