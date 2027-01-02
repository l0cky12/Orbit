import { z } from 'zod';
import { hasReportId } from './issue';

export interface GitHubApp {
  appId: string;
  installationId: string;
  privateKey: string;
}

/** Keeps the function alive until `work` ends, also after the answer. */
export type WaitUntil = (work: Promise<unknown>) => void;

export type Outcome = { number: number } | 'notCreated' | 'maybeCreated';

const API = 'https://api.github.com';
const REPOSITORY = { owner: 'l0cky12', name: 'Skydocked-reports' };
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
        'user-agent': 'skydocked-report-service',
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

const ListReply = z.array(IssueReply.extend({ body: z.string().nullable() }));

/**
 * Lists the issues since `since` with the token of the app. A list has no search index, so it has no indexing delay.
 * `unknown` means that GitHub did not show the whole list, so the issue can still exist.
 */
export async function findIssue(app: GitHubApp, id: string, since: number, waitUntil: WaitUntil): Promise<number | 'absent' | 'unknown'> {
  const token = await mintToken(app);
  if (!token) return 'unknown';
  try {
    for (let page = 1; page <= 3; page++) {
      const query = `state=all&since=${new Date(since).toISOString()}&per_page=100&page=${page}`;
      const reply = await github('GET', `/repos/${REPOSITORY.owner}/${REPOSITORY.name}/issues?${query}`, token);
      const list = reply?.status === 200 ? ListReply.safeParse(await reply.json().catch(() => null)) : null;
      if (!list?.success) {
        console.error({ event: 'github_list_failed', status: reply?.status ?? 0 });
        return 'unknown';
      }
      const found = list.data.find(({ body }) => body && hasReportId(body, id));
      if (found) return found.number;
      if (list.data.length < 100) return 'absent';
    }
    return 'unknown';
  } finally {
    waitUntil(github('DELETE', '/installation/token', token));
  }
}

export type Progress = 'received' | 'accepted' | 'fixed' | 'closed';
const StateReply = z.object({ state: z.enum(['open', 'closed']), state_reason: z.string().nullish(), labels: z.array(z.object({ name: z.string() })) });

export async function readProgress(app: GitHubApp, number: number, waitUntil: WaitUntil): Promise<Progress | null> {
  const token = await mintToken(app);
  if (!token) return null;
  try {
    const reply = await github('GET', `/repos/${REPOSITORY.owner}/${REPOSITORY.name}/issues/${number}`, token);
    const issue = reply?.status === 200 ? StateReply.safeParse(await reply.json().catch(() => null)) : null;
    if (!issue?.success) return null;
    const { state, state_reason, labels } = issue.data;
    if (state === 'closed') return state_reason === 'completed' ? 'fixed' : 'closed';
    return labels.some(({ name }) => name === 'accepted') ? 'accepted' : 'received';
  } finally {
    waitUntil(github('DELETE', '/installation/token', token));
  }
}

export async function createIssue(app: GitHubApp, issue: { title: string; body: string }, waitUntil: WaitUntil): Promise<Outcome> {
  const token = await mintToken(app);
  if (!token) return 'notCreated';
  try {
    const reply = await github('POST', `/repos/${REPOSITORY.owner}/${REPOSITORY.name}/issues`, token, { ...issue, labels: ['needs-triage'] });
    if (!reply) return 'maybeCreated';
    if (reply.status === 201) {
      const parsed = IssueReply.safeParse(await reply.json().catch(() => null));
      return parsed.success ? { number: parsed.data.number } : 'maybeCreated';
    }
    console.error({ event: 'github_issue_failed', status: reply.status });
    return reply.status >= 400 && reply.status < 500 ? 'notCreated' : 'maybeCreated';
  } finally {
    waitUntil(github('DELETE', '/installation/token', token));
  }
}
