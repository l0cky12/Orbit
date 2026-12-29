import { isIPv4 } from 'node:net';
import { setTimeout as sleep } from 'node:timers/promises';
import { BoxError, type BoxState } from './types.js';

export type Machine = {
  state: BoxState;
  start(): Promise<void>;
  stop(): Promise<void>;
  remove(): Promise<void>;
  guest(): Promise<{ hostname: string; port: number }>;
};

export type Management = {
  check(): Promise<void>;
  create(id: string, userData: string): Promise<void>;
  find(id: string): Promise<Machine | undefined>;
  close?(): Promise<void>;
};

export function conflict(): never {
  throw new BoxError('exists', 'The server has a conflicting VM or disk. Check its ownership before retrying.');
}

export function pending(): never {
  throw new BoxError('not_running', 'The VM has not reported a usable guest address yet.');
}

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
    throw new BoxError(denied ? 'host_denied' : 'engine_failed', `The VM server rejected the request (HTTP ${response.status}).`);
  }
  const text = await response.text();
  return text ? JSON.parse(text) : null;
}

export async function waitForJob(done: () => Promise<boolean>): Promise<void> {
  const deadline = Date.now() + 600_000;
  while (!await done()) {
    if (Date.now() > deadline) throw new BoxError('engine_failed', 'The VM server job is still pending. Check its status before retrying.');
    await sleep(1000);
  }
}
