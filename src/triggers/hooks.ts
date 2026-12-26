import type { IncomingHttpHeaders } from 'node:http';
import { z } from 'zod';
import type { Keychain } from '../keychain.js';
import { errorMessage, type Logger } from '../logger.js';
import type { Routine, Routines } from '../routines/routines.js';
import type { Secrets } from '../secrets.js';
import type { Triggers } from './triggers.js';
import { newSecret, verify } from './webhook.js';

export const MAX_HOOK_BYTES = 262_144;
export type HookAnswer = 'accepted' | 'refused' | 'not_json';

const MAX_DEPTH = 100;

/** Goes down one level at a time, because a function that calls itself runs out of stack on such a payload. */
function isDeeperThan(levels: number, payload: unknown): boolean {
  let level = [payload];
  for (let depth = 0; depth <= levels; depth++) level = level.flatMap((value) => (typeof value === 'object' && value !== null ? Object.values(value) : []));
  return level.length > 0;
}

const Typed = z.object({ type: z.string().min(1).max(100) });
const isWebhook = ({ schedule }: Routine) => schedule.kind === 'event' && schedule.source.kind === 'webhook';
const secretName = (routineId: string) => `trigger-secret:${routineId}`;

/** The only part of agentd that answers requests from outside this computer. The signature is the only thing it trusts. */
export class Hooks {
  readonly #routines: Routines;
  readonly #triggers: Triggers;
  readonly #secrets: Secrets;
  readonly #openVault: () => Promise<Keychain>;
  readonly #logger: Logger;
  readonly #known = new Map<string, string | null>();
  readonly #loading = new Map<string, Promise<string | null>>();

  constructor(deps: { routines: Routines; triggers: Triggers; secrets: Secrets; openVault: () => Promise<Keychain>; logger: Logger }) {
    this.#routines = deps.routines;
    this.#triggers = deps.triggers;
    this.#secrets = deps.secrets;
    this.#openVault = deps.openVault;
    this.#logger = deps.logger;
  }

  /** An unknown address, a wrong signature and a locked vault get the same answer, so nobody can find out which addresses exist. */
  async receive(routineId: string, headers: IncomingHttpHeaders, body: Buffer, now = new Date()): Promise<HookAnswer> {
    const signing = this.#signingOf(routineId);
    const secret = signing && (await this.#secretOf(routineId).catch((error: unknown) => {
      this.#logger.error('a webhook was refused, because the keychain did not open', { routineId, error: errorMessage(error) });
      return null;
    }));
    const signed = signing && secret && verify(signing, { headers, body, secret, now });
    if (!signed) return 'refused';
    if (signed.type === 'ping') return 'accepted';
    let payload: unknown;
    try {
      payload = JSON.parse(body.toString('utf8'));
    } catch {
      return 'not_json';
    }
    if (isDeeperThan(MAX_DEPTH, payload)) return 'not_json';
    const type = signed.type ?? Typed.safeParse(payload).data?.type ?? 'webhook';
    this.#triggers.ingest(routineId, { source: 'webhook', type, dedupeKey: signed.dedupeKey, payload }, now);
    return 'accepted';
  }

  /** Null while the keychain does not open. */
  async hasSecret(routineId: string): Promise<boolean | null> {
    return this.#secretOf(routineId).then((secret) => secret !== null, () => null);
  }

  /** The old secret stops working at once. This answer is the only time anybody sees the new one. */
  async rotate(routineId: string): Promise<string | null> {
    if (this.#signingOf(routineId) === null) return null;
    const secret = newSecret();
    this.#hide(routineId, secret);
    await (await this.#openVault()).set(secretName(routineId), secret);
    this.#known.set(routineId, secret);
    if (this.#signingOf(routineId) !== null) return secret;
    await this.#forget(routineId);
    return null;
  }

  /** Call this after every change to a routine, with null once it is deleted. A routine that stops being a webhook loses its secret. */
  async settle(before: Routine, after: Routine | null): Promise<void> {
    if (isWebhook(before) && !(after && isWebhook(after))) await this.#forget(before.id);
  }

  async #forget(routineId: string): Promise<void> {
    // Not a delete, so that a read of the keychain that is still on its way cannot bring the secret back.
    this.#known.set(routineId, null);
    try {
      await (await this.#openVault()).delete(secretName(routineId));
    } catch (error) {
      this.#logger.error('the secret of a removed webhook is still in the keychain', { routineId, error: errorMessage(error) });
    }
  }

  #signingOf(routineId: string) {
    const source = this.#routines.onEvents(routineId)?.schedule.source;
    return source?.kind === 'webhook' ? source.signing : null;
  }

  /** Anybody can ask for this before they prove anything, so requests at the same time open the vault once. */
  async #secretOf(routineId: string): Promise<string | null> {
    const known = this.#known.get(routineId);
    if (known !== undefined) return known;
    const loading = this.#loading.get(routineId) ?? this.#load(routineId).finally(() => this.#loading.delete(routineId));
    this.#loading.set(routineId, loading);
    return loading;
  }

  async #load(routineId: string): Promise<string | null> {
    const saved = await (await this.#openVault()).get(secretName(routineId));
    const newer = this.#known.get(routineId);
    if (newer !== undefined) return newer;
    if (saved !== null) this.#hide(routineId, saved);
    this.#known.set(routineId, saved);
    return saved;
  }

  #hide(routineId: string, secret: string): void {
    this.#secrets.hideRotating(secretName(routineId), [secret, secret.slice('whsec_'.length)]);
  }
}
