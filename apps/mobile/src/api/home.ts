import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { parseHomeAddress } from './address';
import { DaemonError, type DaemonClient, type Fetch } from './client';

export const Account = z.object({ id: z.string().min(1), email: z.string().min(1) });
export type Account = z.infer<typeof Account>;
const Session = z.object({ account: Account, token: z.string().regex(/^[\x21-\x7e]+$/) });

export function accountScope(url: string, account?: Account): string {
  return account ? '.' + bytesToHex(sha256(utf8ToBytes(JSON.stringify([url, account.id])))) : '';
}

export async function login(fetch: Fetch, server: string, email: string, password: string) {
  const address = parseHomeAddress(server);
  if (!address.ok) throw new DaemonError('rejected', address.problem);
  if (!email.trim() || !password) throw new DaemonError('rejected', 'Enter your email and password.');
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 15_000);
  try {
    const reply = await fetch(`${address.url}/v1/home/login`, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: JSON.stringify({ email: email.trim(), password }),
      signal: controller.signal,
    }).catch(() => {
      throw new DaemonError('unreachable', 'Cannot reach Orbit Home. Check the address and your internet connection.');
    });
    if (reply.status === 401) throw new DaemonError('refused', 'Check your email and password and try again.', 401);
    if (!reply.ok) throw new DaemonError('rejected', `Orbit Home could not sign you in (error ${reply.status}).`, reply.status);
    const session = Session.safeParse(await reply.json().catch(() => null));
    if (!session.success) throw new DaemonError('malformed', 'This address did not return an Orbit Home session.');
    return { url: address.url, ...session.data };
  } finally {
    clearTimeout(timer);
  }
}

export async function canRestoreSession(client: DaemonClient): Promise<boolean> {
  try {
    const { account } = await client.request('/v1/home/account', z.object({ account: Account }), { timeoutMs: 8_000 });
    return account.id === client.account?.id;
  } catch (error) {
    // A dropped connection does not revoke the saved session.
    return error instanceof DaemonError && (error.problem === 'unreachable' || error.status === 429 || (error.status ?? 0) >= 500);
  }
}

export async function revoke(client: DaemonClient): Promise<boolean> {
  try {
    await client.request('/v1/home/session', z.object({ ok: z.literal(true) }), { method: 'DELETE', timeoutMs: 8_000 });
    return true;
  } catch (error) {
    return error instanceof DaemonError && error.status === 401;
  }
}
