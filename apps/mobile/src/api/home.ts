import { sha256 } from '@noble/hashes/sha2.js';
import { bytesToHex, utf8ToBytes } from '@noble/hashes/utils.js';
import { z } from 'zod';
import { parseHomeAddress } from './address';
import { DaemonError, type DaemonClient, type Fetch } from './client';
import { describeCloudFailure } from './cloud';

export const Account = z.object({ id: z.string().min(1), email: z.string().min(1) });
export type Account = z.infer<typeof Account>;
const Failure = z.object({ error: z.unknown() });
const LOGIN_MS = 30_000;
const Session = z.object({ account: Account, token: z.string().regex(/^[\x21-\x7e]+$/) });

export function accountScope(url: string, account?: Account): string {
  return account ? '.' + bytesToHex(sha256(utf8ToBytes(JSON.stringify([url, account.id])))) : '';
}

/**
 * Signs in to Skydocked Cloud. Cloud may need to start a box for the account first, so it can answer `home_starting`, and then the
 * same sign-in works again a few minutes later. What Cloud writes in its answers is never shown, only fixed lines for its codes.
 */
export async function login(fetch: Fetch, server: string, email: string, password: string) {
  const address = parseHomeAddress(server);
  if (!address.ok) throw new DaemonError('rejected', address.problem);
  if (!email.trim() || !password) throw new DaemonError('rejected', 'Enter your email and password.');
  const controller = new AbortController();
  let isSlow = false;
  const timer = setTimeout(() => {
    isSlow = true;
    controller.abort();
  }, LOGIN_MS);
  try {
    const reply = await fetch(`${address.url}/v1/home/login`, {
      method: 'POST',
      redirect: 'error',
      credentials: 'omit',
      headers: { 'content-type': 'application/json', 'cache-control': 'no-store' },
      body: JSON.stringify({ email: email.trim(), password }),
      signal: controller.signal,
    }).catch(() => {
      throw isSlow
        ? new DaemonError('unreachable', 'Skydocked Cloud is taking a long time to answer. It may be starting your box. Wait a minute, then try again.')
        : new DaemonError('unreachable', 'Cannot reach Skydocked Cloud. Check the address and your internet connection.');
    });
    if (reply.status === 401) throw new DaemonError('refused', 'Check your email and password and try again.', 401);
    if (!reply.ok) {
      const { error } = Failure.safeParse(await reply.json().catch(() => null)).data ?? {};
      const { problem, message, code } = describeCloudFailure(reply.status, error);
      throw new DaemonError(problem, message, reply.status, code);
    }
    const session = Session.safeParse(await reply.json().catch(() => null));
    if (!session.success) throw new DaemonError('malformed', 'This address did not return a Skydocked Cloud session.');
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
    // Only Cloud saying that the session is gone ends it. A dropped connection, a busy or starting box, or a plan that lapsed do not.
    return !(error instanceof DaemonError && error.status === 401);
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
