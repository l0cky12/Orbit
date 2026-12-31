import { setImmediate as nextTurn } from 'node:timers/promises';
import { z } from 'zod';
import type { Db } from '../db.js';
import { ConnectionChanged, GoogleSignInFailed, type GoogleApps } from '../google/apps.js';
import { GrantEnded } from '../google/oauth.js';
import { failedCheck, successfulCheck } from '../routines/health.js';
import { errorMessage, type Logger } from '../logger.js';
import type { EventRoutine, Routines } from '../routines/routines.js';
import type { Secrets } from '../secrets.js';
import { saveCursor, savedCursor } from './cursors.js';
import type { Found, Source } from './event.js';
import { GitHubCursor, pollGitHub, type GitHubApi } from './github.js';
import { GmailCursor, pollGmail } from './gmail.js';
import type { Triggers } from './triggers.js';
import { describeError } from '../log-fields.js';

const POLL_MS = 60_000;
const MAX_WAIT_MS = 15 * POLL_MS;

const NAMES = { github: 'GitHub', gmail: 'Gmail' } as const;
const NetworkError = z.object({ cause: z.object({ code: z.string() }) });

type Polled = Exclude<Source, { kind: 'webhook' }>;
type State = { version: string; nextAt: number; failures: number; problem: string | null };
export type PollState = { checkedAt: string | null; problem: string | null };

function problemWith(kind: Polled['kind'], error: unknown): string {
  const code = NetworkError.safeParse(error).data?.cause.code;
  return code === undefined ? errorMessage(error) : `Skydocked cannot reach ${NAMES[kind]} (${code})`;
}

/** Reads GitHub and Gmail once a minute, so these triggers need no address that the internet can reach. */
export class Pollers {
  readonly #db: Db;
  readonly #routines: Routines;
  readonly #triggers: Triggers;
  readonly #google: Pick<GoogleApps, 'watchedRequestsFor'>;
  readonly #github: () => GitHubApi;
  readonly #secrets: Secrets;
  readonly #logger: Logger;
  readonly #ready: () => Promise<void>;
  readonly #clock: () => Date;
  readonly #states = new Map<string, State>();
  readonly #running = new Map<string, Promise<void>>();
  readonly #closing = new AbortController();

  constructor(deps: { db: Db; routines: Routines; triggers: Triggers; google: Pick<GoogleApps, 'watchedRequestsFor'>; github: () => GitHubApi; secrets: Secrets; logger: Logger; ready: () => Promise<void>; clock?: () => Date }) {
    this.#db = deps.db;
    this.#routines = deps.routines;
    this.#triggers = deps.triggers;
    this.#google = deps.google;
    this.#github = deps.github;
    this.#secrets = deps.secrets;
    this.#logger = deps.logger;
    this.#ready = deps.ready;
    this.#clock = deps.clock ?? (() => new Date());
  }

  state(routineId: string): PollState {
    const state = this.#states.get(routineId);
    const problem = state && state.version === this.#routines.onEvents(routineId)?.updatedAt ? state.problem : null;
    const { checkedAt = null } = this.#db.prepare<[string], { checkedAt: string | null }>('SELECT checked_at AS checkedAt FROM routine_health WHERE routine_id = ?').get(routineId) ?? {};
    return { checkedAt, problem: problem === null ? null : this.#secrets.redact(problem) };
  }

  tick(): void {
    if (this.#closing.signal.aborted) return;
    const now = this.#clock().getTime();
    const active = new Map(this.#routines.allOnEvents().flatMap((routine) => (routine.paused ? [] : [[routine.id, routine]])));
    for (const id of this.#states.keys()) if (!active.has(id)) this.#states.delete(id);
    for (const [id, routine] of active) {
      const { source } = routine.schedule;
      const state = this.#states.get(id);
      const isEarly = state?.version === routine.updatedAt && state.nextAt > now;
      if (source.kind === 'webhook' || this.#running.has(id) || isEarly) continue;
      this.#running.set(id, this.#poll(routine, source).finally(() => this.#running.delete(id)));
    }
  }

  async close(): Promise<void> {
    this.#closing.abort(new Error('the daemon is stopping'));
    await this.settled();
  }

  async settled(): Promise<void> {
    await Promise.all(this.#running.values());
  }

  async #poll(routine: EventRoutine, source: Polled): Promise<void> {
    const { id, updatedAt: version } = routine;
    const routineChanged = () => this.#closing.signal.aborted || this.#routines.onEvents(id)?.updatedAt !== version;
    try {
      await this.#ready();
      if (this.#closing.signal.aborted) return;
      const { found, cursor, current } = await this.#read(routine, source, () => !routineChanged());
      // An edit or a pause can move the place to start from, so the next tick reads again. The dedupe key drops what was already taken.
      const isOutdated = () => routineChanged() || (current && !current());
      const now = this.#clock();
      for (const event of found) {
        if (isOutdated()) return;
        this.#triggers.ingest(id, { ...event, source: source.kind }, now);
        await nextTurn();
      }
      if (isOutdated()) return;
      this.#db.transaction(() => {
        saveCursor(this.#db, id, cursor);
        successfulCheck(this.#db, id, now.toISOString());
      })();
      const failed = this.#states.get(id)?.failures ?? 0;
      if (failed > 0) this.#logger.info('a trigger can read its source again', { routineId: id, kind: source.kind, tries: failed });
      this.#logger.debug?.('a trigger read its source', { routineId: id, kind: source.kind, count: found.length });
      this.#states.set(id, { version, nextAt: now.getTime() + POLL_MS, failures: 0, problem: null });
    } catch (error) {
      if (routineChanged() || error instanceof ConnectionChanged) return;
      failedCheck(this.#db, id, error instanceof GoogleSignInFailed && error.cause instanceof GrantEnded);
      const before = this.#states.get(id);
      const failures = before?.version === version ? before.failures : 0;
      const problem = problemWith(source.kind, error);
      this.#states.set(id, { version, nextAt: this.#clock().getTime() + Math.min(POLL_MS * 2 ** failures, MAX_WAIT_MS), failures: failures + 1, problem });
      if (failures === 0) this.#logger.error('a trigger could not read its source; it tries again', { routineId: id, kind: source.kind, ...describeError(error) });
    }
  }

  /** A trigger starts from when it was made or resumed, so it never fires for what was there before. */
  async #read({ id, updatedAt }: EventRoutine, source: Polled, wanted: () => boolean): Promise<{ found: Found[]; cursor: GitHubCursor | GmailCursor; current?: () => boolean }> {
    const now = this.#clock();
    if (source.kind === 'gmail') {
      const { google, current } = this.#google.watchedRequestsFor('gmail', source.account, this.#closing.signal, wanted);
      return { ...(await pollGmail(google, savedCursor(this.#db, id, GmailCursor) ?? { floor: updatedAt, historyId: null, readAt: updatedAt }, now)), current };
    }
    const cursor = savedCursor(this.#db, id, GitHubCursor) ?? { floor: updatedAt, readAt: updatedAt };
    const github = this.#github();
    return { current: github.current, found: await pollGitHub(source, cursor, github, this.#closing.signal), cursor: { floor: cursor.floor, readAt: now.toISOString() } };
  }
}
