import { z } from 'zod';
import { renderIssue } from './issue';
import type { Report } from './report';

export interface GitHubApp {
  appId: string;
  installationId: string;
  privateKey: string;
}

export type Outcome = { number: number } | 'notCreated' | 'maybeCreated';

const API = 'https://api.github.com';
const REPOSITORY = { owner: 'l0cky12', name: 'Skydocked' };
const TIMEOUT_MS = 10_000;

const base64url = (data: string | Uint8Array): string =>
  btoa(typeof data === 'string' ? data : String.fromCharCode(...data))
    .replaceAll('+', '-')
    .replaceAll('/', '_')
    .replaceAll('=', '');

async function appJwt({ appId, privateKey }: GitHubApp): Promise<string> {
  const der = Uint8Array.from(atob(privateKey.replace(/\\n/g, '').replace(/-----[^-]+-----|\s/g, '')), (char) => char.charCodeAt(0));
  const key = await crypto.subtle.importKey('pkcs8', der, { name: 'RSASSA-PKCS1-v1_5', hash: 'SHA-256' }, false, ['sign']);
  const now = Math.floor(Date.now() / 1000);
  const unsigned = `${base64url(JSON.stringify({ alg: 'RS256', typ: 'JWT' }))}.${base64url(JSON.stringify({ iss: appId, iat: now - 60, exp: now + 540 }))}`;
  const signature = await crypto.subtle.sign('RSASSA-PKCS1-v1_5', key, new TextEncoder().encode(unsigned));
  return `${unsigned}.${base64url(new Uint8Array(signature))}`;
}

async function github(method: string, path: string, credential?: string, body?: unknown): Promise<Response | null> {
  try {
    return await fetch(`${API}${path}`, {
      method,
      headers: {
        ...(credential && { authorization: `Bearer ${credential}` }),
        accept: 'application/vnd.github+json',
        'x-github-api-version': '2022-11-28',
        'user-agent': 'orbit-report-worker',
        ...(body === undefined ? {} : { 'content-type': 'application/json' }),
      },
      body: body === undefined ? null : JSON.stringify(body),
      redirect: 'manual',
      signal: AbortSignal.timeout(TIMEOUT_MS),
    });
  } catch {
    return null;
  }
}

const TokenReply = z.object({ token: z.string().min(1) });
const IssueReply = z.object({ number: z.int().positive() });

async function mintToken(app: GitHubApp): Promise<string | null> {
  let reply: Response | null;
  try {
    reply = await github('POST', `/app/installations/${app.installationId}/access_tokens`, await appJwt(app), {
      repositories: [REPOSITORY.name],
      permissions: { issues: 'write' },
    });
  } catch {
    console.error({ event: 'github_app_key_unusable' });
    return null;
  }
  const parsed = reply?.status === 201 ? TokenReply.safeParse(await reply.json().catch(() => null)) : null;
  if (!parsed?.success) console.error({ event: 'github_token_refused', status: reply?.status ?? 0 });
  return parsed?.success ? parsed.data.token : null;
}

export async function findIssue(report: Report): Promise<number | undefined> {
  const query = `repo:${REPOSITORY.owner}/${REPOSITORY.name} is:issue in:body "${report.id}"`;
  const reply = await github('GET', `/search/issues?q=${encodeURIComponent(query)}&per_page=5`);
  if (reply?.status !== 200) {
    console.error({ event: 'github_search_failed', status: reply?.status ?? 0 });
    return;
  }
  const schema = z.object({ items: z.array(IssueReply.extend({ body: z.string().nullable() })) });
  const result = schema.safeParse(await reply.json().catch(() => null));
  if (!result.success) {
    console.error({ event: 'github_search_invalid' });
    return;
  }
  const expected = renderIssue(report).body;
  return result.data.items.find((item) => item.body?.replaceAll('\r\n', '\n') === expected)?.number;
}

export async function createIssue(app: GitHubApp, report: Report, ctx: ExecutionContext): Promise<Outcome> {
  const token = await mintToken(app);
  if (!token) return 'notCreated';
  try {
    const reply = await github('POST', `/repos/${REPOSITORY.owner}/${REPOSITORY.name}/issues`, token, renderIssue(report));
    if (!reply) return 'maybeCreated';
    if (reply.status === 201) {
      const parsed = IssueReply.safeParse(await reply.json().catch(() => null));
      return parsed.success ? { number: parsed.data.number } : 'maybeCreated';
    }
    console.error({ event: 'github_issue_failed', status: reply.status });
    return reply.status >= 400 && reply.status < 500 ? 'notCreated' : 'maybeCreated';
  } finally {
    ctx.waitUntil(github('DELETE', '/installation/token', token));
  }
}
