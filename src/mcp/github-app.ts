import { randomBytes } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { compactDecrypt } from 'jose';
import { z } from 'zod';
import { guarded, withHeader, withTimeLimit } from './fetch.js';
import { SignInNeeded } from './oauth.js';
import { SecretText, type GitHubGrant, type Grant, type OAuth } from './store.js';

type App = Pick<GitHubGrant, 'broker' | 'slug'>;
const Token = z.object({
  access_token: SecretText.startsWith('ghu_'),
  token_type: z.literal('bearer'),
  refresh_token: SecretText.optional(),
  expires_in: z.int().positive().optional(),
});
const Page = z.object({
  total_count: z.int().nonnegative(),
  installations: z.array(z.object({
    id: z.int().positive(),
    app_slug: z.string(),
    account: z.object({ login: z.string().min(1), type: z.string() }).nullable(),
    repository_selection: z.enum(['all', 'selected']),
    suspended_at: z.string().nullable(),
  })),
});
const signInAgain = () => new SignInNeeded('GitHub no longer accepts this sign-in. Sign in again.');

const packaged = new URL('./github-app.json', import.meta.url);
const defaults = existsSync(packaged) ? z.object({ broker: z.string(), slug: z.string() }).parse(JSON.parse(readFileSync(packaged, 'utf8'))) : null;

export function githubApp(): App | null {
  const broker = (process.env['SKYDOCKED_GITHUB_BROKER'] ?? process.env['ORBIT_GITHUB_BROKER'])?.trim().replace(/\/$/, '');
  const slug = (process.env['SKYDOCKED_GITHUB_APP_SLUG'] ?? process.env['ORBIT_GITHUB_APP_SLUG'])?.trim();
  if (!broker && !slug) return defaults;
  const url = broker && URL.parse(broker);
  if (!url || !broker || url.protocol !== 'https:' || url.origin !== broker || !slug || !/^[a-z0-9-]+$/.test(slug)) return null;
  return { broker, slug };
}

export const installUrl = (slug: string) => `https://github.com/apps/${slug}/installations/new`;

const authorized = (token: string): FetchLike => (url, init) => fetch(url, withHeader(init, 'Authorization', 'Bearer ' + token));

async function read(path: string, send: FetchLike, signal: AbortSignal): Promise<unknown> {
  const response = await send('https://api.github.com' + path, withTimeLimit({
    headers: { accept: 'application/vnd.github+json', 'user-agent': 'skydocked-agentd' },
    signal, redirect: 'error',
  }, 15_000));
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 401) throw signInAgain();
    throw new Error(`GitHub could not confirm access (HTTP ${response.status}).`);
  }
  return guarded(response).json();
}

export async function githubAccount(token: string, signal: AbortSignal) {
  const user = z.object({ login: z.string().min(1) }).safeParse(await read('/user', authorized(token), signal));
  if (!user.success) throw new Error('GitHub did not confirm the account.');
  return user.data.login;
}

export async function installations(slug: string, request: string | FetchLike, signal: AbortSignal) {
  const send = typeof request === 'string' ? authorized(request) : request;
  const active: GitHubGrant['installations'] = [];
  for (let page = 1; ; page++) {
    const result = Page.safeParse(await read(`/user/installations?per_page=100&page=${page}`, send, signal));
    if (!result.success) throw new Error('GitHub did not return the installed accounts.');
    for (const item of result.data.installations) {
      if (item.app_slug !== slug || item.suspended_at || !item.account) continue;
      active.push({ id: item.id, owner: item.account.login, organization: item.account.type === 'Organization', selection: item.repository_selection });
    }
    if (page * 100 >= result.data.total_count || result.data.installations.length === 0) return active;
  }
}

function grant(data: unknown) {
  const result = Token.safeParse(data);
  if (!result.success) throw new SignInNeeded('Expected a GitHub App user token. Check the broker configuration and sign in again.');
  const tokens = result.data;
  return { tokens, ...(tokens.expires_in && { expiresAt: Date.now() + tokens.expires_in * 1000 }) };
}

export async function beginGitHub(app: App, redirect: string, signal: AbortSignal) {
  const keys = await crypto.subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits']);
  const point = await crypto.subtle.exportKey('raw', keys.publicKey);
  const state = randomBytes(32).toString('base64url');
  const params = new URLSearchParams({ app_key: Buffer.from(point).toString('base64url'), app_state: state, return_to: redirect });
  return {
    state,
    url: app.broker + '/oauth/github/start?' + params,
    async finish(sealed: string) {
      let payload: unknown;
      try {
        const { plaintext } = await compactDecrypt(sealed, keys.privateKey, { keyManagementAlgorithms: ['ECDH-ES'], contentEncryptionAlgorithms: ['A256GCM'] });
        payload = z.object({ provider: z.literal('github'), token: z.unknown() }).parse(JSON.parse(new TextDecoder().decode(plaintext))).token;
      } catch (error) {
        throw new Error('GitHub sign-in could not be verified. Start again.', { cause: error });
      }
      const session = grant(payload);
      const token = session.tokens.access_token;
      const account = await githubAccount(token, signal);
      return { ...session, account, github: { ...app, installations: await installations(app.slug, token, signal) } };
    },
  };
}

export async function refreshGitHub(auth: OAuth): Promise<Grant> {
  const app = githubApp();
  if (!app || app.broker !== auth.github?.broker || app.slug !== auth.github.slug) throw new Error('Restore the GitHub App and broker settings to refresh this sign-in.');
  if (!auth.tokens?.refresh_token) throw signInAgain();
  const response = await fetch(app.broker + '/oauth/github/refresh', {
    method: 'POST', redirect: 'error', signal: AbortSignal.timeout(15_000),
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ refresh_token: auth.tokens.refresh_token }),
  });
  if (!response.ok) {
    await response.body?.cancel();
    if (response.status === 400) throw signInAgain();
    throw new Error('GitHub could not refresh the sign-in. Try again later.');
  }
  return { ...grant(await guarded(response).json()), account: auth.account, github: auth.github };
}
