import { z } from 'zod';
import { errorMessage } from '../logger.js';
import { ByoError, type ByoProblem } from './byo-types.js';

const ANSWER_WITHIN_MS = 60_000;
const MAX_ERROR_CHARS = 500;

export type Send = typeof fetch;

/** Fly.io answers `{error, status?}` and Hetzner answers `{error: {code, message}}`. */
const Refusal = z.union([
  z.object({ error: z.object({ code: z.string(), message: z.string() }) }).transform(({ error }) => error),
  z.object({ error: z.string(), status: z.string().optional() }).transform(({ error, status }) => ({ code: status ?? '', message: error })),
]);

const BY_CODE: Record<string, ByoProblem> = {
  insufficient_capacity: 'out_of_stock',
  volume_placement_capacity: 'out_of_stock',
  name_taken: 'exists',
  resource_unavailable: 'out_of_stock',
  placement_error: 'out_of_stock',
  uniqueness_error: 'exists',
  resource_limit_exceeded: 'limit',
  rate_limit_exceeded: 'limit',
  locked: 'busy',
  conflict: 'busy',
};
const BY_STATUS: Record<number, ByoProblem> = { 401: 'token_refused', 403: 'token_refused', 404: 'missing', 429: 'limit' };

type CloudApiOptions = { label: string; baseUrl: string; authorization: string; redact: (text: string) => string; send: Send };

/** One cloud account over HTTPS. No error of it holds a secret, because the message of the cloud is redacted. */
export class CloudApi {
  readonly #options: CloudApiOptions;

  constructor(options: CloudApiOptions) {
    this.#options = options;
  }

  async call<T extends z.ZodType>(method: string, path: string, answer: T, body?: unknown): Promise<z.infer<T>> {
    const { label } = this.#options;
    const response = await this.#send(method, path, body);
    const content: unknown = await response.json().catch(() => null);
    if (!response.ok) throw this.#refused(response.status, content);
    const parsed = answer.safeParse(content);
    if (!parsed.success) throw new ByoError('failed', `${label} gave an answer that Skydocked does not understand (${method} ${path.split('?')[0]})`);
    return parsed.data;
  }

  async #send(method: string, path: string, body: unknown): Promise<Response> {
    const { label, baseUrl, authorization, redact, send } = this.#options;
    try {
      return await send(`${baseUrl}${path}`, {
        method,
        headers: { authorization, accept: 'application/json', ...(body !== undefined && { 'content-type': 'application/json' }) },
        ...(body !== undefined && { body: JSON.stringify(body) }),
        redirect: 'error',
        signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
      });
    } catch (error) {
      throw new ByoError('unreachable', `cannot reach ${label}: ${redact(errorMessage(error))}`);
    }
  }

  #refused(status: number, content: unknown): ByoError {
    const { label, redact } = this.#options;
    const refusal = Refusal.safeParse(content).data;
    const kind = BY_CODE[refusal?.code ?? ''] ?? BY_STATUS[status] ?? 'failed';
    const reason = refusal ? redact(refusal.message).slice(0, MAX_ERROR_CHARS) : `HTTP ${status}`;
    if (kind === 'token_refused') return new ByoError(kind, `${label} refused the token: ${reason}`);
    if (kind === 'out_of_stock') return new ByoError(kind, `${label} has no room for this size in this region. Pick another region or size. (${reason})`);
    return new ByoError(kind, `${label} refused: ${reason}`);
  }
}
