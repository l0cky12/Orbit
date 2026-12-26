import { setTimeout as sleep } from 'node:timers/promises';

const ANSWER_WITHIN_MS = 75_000;

export class UpstreamError extends Error {
  readonly status: number;

  constructor(message: string, status: number) {
    super(message);
    this.name = 'UpstreamError';
    this.status = status;
  }
}

export type Upstream = (method: string, path: string, body?: unknown) => Promise<unknown>;

export function upstream(host: string, origin: string, token: string): Upstream {
  return async (method, path, body) => {
    const response = await fetch(`${origin}${path}`, {
      method,
      redirect: 'error',
      signal: AbortSignal.timeout(ANSWER_WITHIN_MS),
      headers: { authorization: `Bearer ${token}`, ...(body !== undefined && { 'content-type': 'application/json' }) },
      ...(body !== undefined && { body: JSON.stringify(body) }),
    });
    const text = await response.text();
    if (!response.ok) throw new UpstreamError(`${host} answered ${response.status} to ${method} ${path}: ${text.slice(0, 300)}`, response.status);
    return text ? JSON.parse(text) : null;
  };
}

export async function orIfStatus<T>(statuses: readonly number[], fallback: T, call: Promise<T>): Promise<T> {
  try {
    return await call;
  } catch (error) {
    if (error instanceof UpstreamError && statuses.includes(error.status)) return fallback;
    throw error;
  }
}

export async function eventually(isDone: () => Promise<boolean>, tries: number, pauseMs: number): Promise<boolean> {
  for (let tried = 0; tried < tries; tried++) {
    if (tried > 0) await sleep(pauseMs);
    if (await isDone()) return true;
  }
  return false;
}
