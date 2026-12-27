import { setTimeout as sleep } from 'node:timers/promises';
import { z } from 'zod';
import { guarded, withTimeLimit } from './fetch.js';
import { SecretText, type Grant } from './store.js';

const Device = z.object({
  device_code: SecretText,
  user_code: z.string().regex(/^[A-Z0-9-]{4,32}$/),
  expires_in: z.int().positive(),
  interval: z.int().positive().default(5),
});

async function request(url: string, init: RequestInit): Promise<unknown> {
  const response = await fetch(url, withTimeLimit({ ...init, redirect: 'error' }, 15_000));
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`GitHub sign-in failed (HTTP ${response.status})`);
  }
  return guarded(response).json();
}

export const githubClientId = () => process.env['ORBIT_GITHUB_CLIENT_ID']?.trim();

export async function githubLogin(signal: AbortSignal) {
  const clientId = githubClientId();
  if (!clientId) throw new Error('Set ORBIT_GITHUB_CLIENT_ID on the Orbit daemon and enable device flow for the GitHub OAuth app.');
  const post = (path: string, fields: Record<string, string>, signal: AbortSignal) =>
    request(`https://github.com/login/${path}`, {
      method: 'POST',
      headers: { accept: 'application/json' },
      body: new URLSearchParams({ client_id: clientId, ...fields }),
      signal,
    });
  const device = Device.safeParse(await post('device/code', { scope: 'repo read:org' }, signal));
  if (!device.success) throw new Error('GitHub did not issue a code. Check the OAuth app client ID and enable device flow.');
  const { device_code, user_code, expires_in, interval } = device.data;
  return {
    userCode: user_code,
    expiresIn: expires_in,
    async poll(signal: AbortSignal): Promise<Grant> {
      let delay = interval;
      for (;;) {
        await sleep(delay * 1000, undefined, { signal, ref: false });
        const result = await post('oauth/access_token', { device_code, grant_type: 'urn:ietf:params:oauth:grant-type:device_code' }, signal);
        const error = z.object({ error: z.string() }).safeParse(result);
        if (error.success) {
          switch (error.data.error) {
            case 'authorization_pending': continue;
            case 'slow_down':
              delay += 5;
              continue;
            case 'access_denied': throw new Error('GitHub sign-in was denied.');
            case 'expired_token': throw new Error('The GitHub code expired. Sign in again.');
            default: throw new Error('GitHub refused the sign-in. Sign in again.');
          }
        }
        const token = z.object({ access_token: SecretText }).safeParse(result);
        if (!token.success) throw new Error('GitHub did not return a valid token.');
        const { access_token } = token.data;
        const profile = await request('https://api.github.com/user', {
          headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${access_token}` },
          signal,
        });
        const user = z.object({ login: z.string().min(1) }).safeParse(profile);
        if (!user.success) throw new Error('GitHub did not confirm the account.');
        return { account: user.data.login, tokens: { access_token, token_type: 'bearer' } };
      }
    },
  };
}
