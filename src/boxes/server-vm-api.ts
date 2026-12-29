import { isIPv4 } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { BoxError, type BoxState } from './types.js';

export type Machine = {
  state: BoxState;
  start(): Promise<void>;
  /** Asks the guest to shut down and cuts the power after a minute. `now` cuts it at once, for a VM that is about to be deleted. */
  stop(now: boolean): Promise<void>;
  remove(): Promise<void>;
  guest(): Promise<{ hostname: string; port: number }>;
};

export type Management = {
  check(): Promise<void>;
  create(id: string, userData: string): Promise<void>;
  find(id: string): Promise<Machine | undefined>;
  close?(): Promise<void>;
};

export const VCPUS = 2;
export const MEMORY_MIB = 4096;
export const DISK_BYTES = 32 * 1024 ** 3;

/** Written into each VM and dataset, so that nothing else is ever changed or deleted. */
export const markerOf = (id: string) => `Managed by Skydocked: ${id}`;

/** A setting that is safe to put in a URL path and in the comma-separated values of these APIs. */
export function setting(settings: Record<string, string>, name: string, pattern: RegExp, wanted: string): string {
  const value = settings[name] ?? '';
  if (!pattern.test(value)) throw new BoxError(name === 'image' || name === 'template' ? 'image_missing' : 'engine_failed', `Check the ${name} setting of this host. ${wanted}`);
  return value;
}

export function conflict(): never {
  throw new BoxError('exists', 'The server has a conflicting VM or disk. Check its ownership before retrying.');
}

export function pending(): never {
  throw new BoxError('not_running', 'The VM has not reported a usable guest address yet.');
}

/** What is left of a create that broke off before the server had a VM. Each driver adds its own `remove`. */
export const unfinished = {
  state: 'unhealthy',
  start: async () => { throw new BoxError('missing', 'The setup of this VM did not finish. Delete it and create it again.'); },
  stop: async () => {},
  guest: async () => pending(),
} satisfies Omit<Machine, 'remove'>;

export function guestIPv4(address: string): boolean {
  return isIPv4(address) && !/^(?:0\.|127\.|169\.254\.)/.test(address) && Number(address.split('.')[0]) < 224;
}

export async function request(url: string, method: string, headers: Record<string, string>, body?: FormData | object): Promise<unknown> {
  const multipart = body instanceof FormData;
  const response = await fetch(url, {
    method, redirect: 'error', signal: AbortSignal.timeout(300_000),
    headers: { ...headers, ...(body && !multipart && { 'content-type': 'application/json' }) },
    ...(body && { body: multipart ? body : JSON.stringify(body) }),
  }).catch(() => { throw new BoxError('host_unreachable', 'Cannot reach the VM server over HTTPS. Check the address and TLS certificate.'); });
  if (!response.ok) {
    await response.body?.cancel().catch(() => {});
    const denied = response.status === 401 || response.status === 403;
    throw new BoxError(denied ? 'host_denied' : 'engine_failed', denied
      ? `The VM server refused these credentials, or they lack a permission (HTTP ${response.status}).`
      : `The VM server could not do this (HTTP ${response.status}). Check the host settings and the log of the server.`);
  }
  const text = await response.text().catch(() => { throw new BoxError('host_unreachable', 'The connection to the VM server broke.'); });
  return text ? JSON.parse(text) : null;
}

export async function waitForJob(done: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 600_000;
  while (!await done()) {
    if (Date.now() > deadline) throw new BoxError('engine_failed', 'The VM server job is still pending. Check its status before retrying.');
    await sleep(1000);
  }
}
