import type { FetchLike } from '@modelcontextprotocol/sdk/shared/transport.js';
import { z } from 'zod';
import { guarded, sendWithoutRedirect, withTimeLimit } from '../mcp/fetch.js';
import { canFollow, type Found, type SourceOf } from './event.js';

export const GITHUB_API = 'https://api.github.com';
const TIMEOUT_MS = 30_000;
const PAGE = 50;
const MAX_BODY_CHARS = 4_000;
/** GitHub lists an item a little after the time it gives it. Reading some minutes twice is free, because the dedupe key drops repeats. */
const OVERLAP_MS = 10 * 60_000;
/** GitHub lets a run be started again for 30 days after it was made, and then stops it after 35 days. */
const LAST_FAILURE_MS = (30 + 35) * 24 * 60 * 60_000;

const Login = z.object({ login: z.string() });
const Text = z.string().nullish().transform((text) => text ?? '');
const Pull = z.object({ number: z.number(), title: z.string(), html_url: z.string(), user: Login.nullable(), body: Text, created_at: z.string(), updated_at: z.string(), closed_at: z.string().nullable(), merged_at: z.string().nullable(), head: z.object({ ref: z.string() }) });
const Issue = z.object({ number: z.number(), title: z.string(), html_url: z.string(), user: Login.nullable(), body: Text, created_at: z.string(), updated_at: z.string(), pull_request: z.unknown().optional() });
const Comment = z.object({ id: z.number(), html_url: z.string(), user: Login.nullable(), body: Text, created_at: z.string(), updated_at: z.string() });
const Run = z.object({ id: z.number(), run_attempt: z.number().default(1), run_number: z.number(), name: z.string().nullish(), html_url: z.string(), head_branch: z.string().nullable(), conclusion: z.string().nullable(), actor: Login.nullish(), created_at: z.string(), updated_at: z.string() });
const Refusal = z.object({ message: z.string() });

type Source = SourceOf<'github'>;
type Topic = Source['topics'][number];
export const GitHubCursor = z.object({ floor: z.string(), readAt: z.string() });
export type GitHubCursor = z.infer<typeof GitHubCursor>;
type Item = { repository: string; sender: string; url: string };
type Titled = Item & { status: string; number: number; title: string };
export type GitHubPayloads = {
  pull_request: Titled & { branch: string; body: string };
  ci_failure: Titled & { branch: string };
  issue: Titled & { body: string };
  mention: Item & { body: string };
};

const after = (time: string | null, since: string) => time !== null && canFollow(Date.parse(time), Date.parse(since));
const nameOf = (user: z.infer<typeof Login> | null | undefined) => user?.login ?? '';

/** Asks with the ETag of the last answer. GitHub does not count an unchanged answer against the hourly limit. */
export class GitHubApi {
  readonly #url: string;
  readonly #send: FetchLike;
  readonly current: () => boolean;
  readonly #answers = new Map<string, { etag: string; value: unknown }>();

  constructor(deps: { url: string; send: FetchLike; current: () => boolean }) {
    this.#url = deps.url;
    this.#send = deps.send;
    this.current = deps.current;
  }

  async get<T>(path: string, schema: z.ZodType<T>, signal: AbortSignal, { cache = true } = {}): Promise<T> {
    const known = cache && this.#answers.get(path);
    const headers = {
      accept: 'application/vnd.github+json',
      'user-agent': 'skydocked-agentd',
      'x-github-api-version': '2022-11-28',
      ...(known && { 'if-none-match': known.etag }),
    };
    const response = guarded(await sendWithoutRedirect(this.#send, `${this.#url}${path}`, withTimeLimit({ headers, signal }, TIMEOUT_MS)));
    if (known && response.status === 304) {
      await response.body?.cancel();
      return known.value as T;
    }
    const answer: unknown = await response.json().catch(() => null);
    if (!response.ok) throw new Error(`GitHub answered ${response.status}: ${(Refusal.safeParse(answer).data?.message ?? 'it gave no reason').slice(0, 200)}`);
    const parsed = schema.safeParse(answer);
    if (!parsed.success) throw new Error('GitHub answered in a form that Skydocked does not know');
    const etag = response.headers.get('etag');
    if (cache && etag !== null) this.#answers.set(path, { etag, value: parsed.data });
    return parsed.data;
  }
}

export async function pollGitHub({ repository, topics }: Source, cursor: GitHubCursor, api: GitHubApi, signal: AbortSignal): Promise<Found[]> {
  const at = `/repos/${repository}`;
  const since = new Date(Math.max(Date.parse(cursor.floor), Date.parse(cursor.readAt) - OVERLAP_MS)).toISOString();

  /** The first address never changes, which keeps its ETag useful. */
  async function pages<T>(path: string, read: (path: string) => Promise<T[]>, reachesKnown: (page: T[]) => boolean): Promise<T[]> {
    const items: T[] = [];
    for (let page = 1; ; page++) {
      const found = await read(`${at}${path}&per_page=${PAGE}${page > 1 ? `&page=${page}` : ''}`);
      items.push(...found);
      if (found.length < PAGE || reachesKnown(found)) return items;
    }
  }
  /** These lists are sorted by their last change, so the first old item ends them. */
  const changed = <T extends { updated_at: string }>(path: string, item: z.ZodType<T>) =>
    pages(`${path}sort=updated&direction=desc`, (address) => api.get(address, z.array(item), signal), (page) => !after(page.at(-1)?.updated_at ?? null, since));
  const issues = topics.includes('issue') || topics.includes('mention') ? await changed('/issues?state=all&', Issue) : [];

  const read: Record<Topic, () => Promise<Found[]>> = {
    async pull_request() {
      return (await changed('/pulls?state=all&', Pull)).flatMap((pull) => {
        const about = { repository, sender: nameOf(pull.user), branch: pull.head.ref, number: pull.number, title: pull.title, url: pull.html_url, body: pull.body.slice(0, MAX_BODY_CHARS) };
        const end = pull.merged_at === null ? 'closed' : 'merged';
        return [
          ...(after(pull.created_at, since) ? [{ type: 'pull_request.opened', dedupeKey: `${repository}#${pull.number}:opened`, payload: { ...about, status: 'open' } satisfies GitHubPayloads['pull_request'] }] : []),
          ...(after(pull.closed_at, since) ? [{ type: `pull_request.${end}`, dedupeKey: `${repository}#${pull.number}:closed:${pull.closed_at}`, payload: { ...about, status: end } satisfies GitHubPayloads['pull_request'] }] : []),
        ];
      });
    },
    async ci_failure() {
      const failures = async (address: string) => (await api.get(address, z.object({ workflow_runs: z.array(Run) }), signal)).workflow_runs;
      // Sorted by when a run was made, so a new failure of an old run can follow any number of older failures. GitHub ends the list at 1,000 runs.
      const oldest = new Date(Date.parse(since) - LAST_FAILURE_MS).toISOString();
      const runs = await pages('/actions/runs?status=failure', failures, (page) => !after(page.at(-1)?.created_at ?? null, oldest));
      return runs
        .filter((run) => after(run.updated_at, since))
        .map((run) => ({
          type: 'ci_failure',
          dedupeKey: `${repository}:run:${run.id}:${run.run_attempt}`,
          payload: { repository, sender: nameOf(run.actor), branch: run.head_branch ?? '', status: run.conclusion ?? 'failure', number: run.run_number, title: run.name ?? '', url: run.html_url } satisfies GitHubPayloads['ci_failure'],
        }));
    },
    async issue() {
      return issues
        .filter((issue) => issue.pull_request === undefined && after(issue.created_at, since))
        .map((issue) => ({
          type: 'issue.opened',
          dedupeKey: `${repository}#${issue.number}:opened`,
          payload: { repository, sender: nameOf(issue.user), status: 'open', number: issue.number, title: issue.title, url: issue.html_url, body: issue.body.slice(0, MAX_BODY_CHARS) } satisfies GitHubPayloads['issue'],
        }));
    },
    async mention() {
      const { login } = await api.get('/user', Login, signal);
      const named = new RegExp(`(?<![\\w@/-])@${login}(?![\\w-])`, 'i');
      const comments = [...(await changed('/issues/comments?', Comment)), ...(await changed('/pulls/comments?', Comment))];
      return [...issues, ...comments].flatMap((said) => {
        // What Skydocked itself writes as this user must not start it again.
        const sender = nameOf(said.user);
        if (!after(said.created_at, since) || sender.toLowerCase() === login.toLowerCase()) return [];
        const match = named.exec(said.body);
        if (!match) return [];
        // Keep the usual prefix when possible, otherwise show context around the mention.
        const start = match.index + match[0].length <= MAX_BODY_CHARS ? 0 : Math.min(match.index - MAX_BODY_CHARS / 2, said.body.length - MAX_BODY_CHARS);
        const body = said.body.slice(start, start + MAX_BODY_CHARS);
        return [{ type: 'mention', dedupeKey: `mention:${said.html_url}`, payload: { repository, sender, url: said.html_url, body } satisfies GitHubPayloads['mention'] }];
      });
    },
  };
  const found: Found[] = [];
  for (const topic of topics) found.push(...(await read[topic]()));
  return found;
}
