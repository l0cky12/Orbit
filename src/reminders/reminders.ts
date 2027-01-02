import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { z } from 'zod';
import type { Db } from '../db.js';
import { addRoutes, HttpError, ok, param } from '../http.js';
import type { Recordings } from '../meet/recordings.js';
import { isQuiet } from '../notifications/registration.js';
import { digest, localSlot } from '../routines/suggestion-recipes.js';
import type { Secrets } from '../secrets.js';
import { complete, dueTime, finishedEvent, MINUTE, Plan, reevaluate, type State } from './plan.js';
import { Source, type Sources } from './sources.js';

const MAX_CHECKS = 4;
const Revision = z.strictObject({ id: z.uuid(), version: z.int().positive() });
const Action = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('list'), verify: z.boolean().optional() }),
  z.strictObject({ kind: z.literal('choices'), source: Source }),
  z.strictObject({ kind: z.literal('save'), plan: Plan, edit: Revision.optional() }),
  Revision.extend({ kind: z.enum(['done', 'stop', 'delete', 'undo', 'ack', 'check', 'decline']) }),
  Revision.extend({ kind: z.literal('later'), until: z.int().positive().max(253402300799999) }),
]);
type Row = {
  id: string; version: number; bot: string; session: string; data: string; previous: string | null; undo_until: number; pending: number;
};
type Options = {
  db: Db; owner: string; secrets: Secrets; sources: Pick<Sources, 'check' | 'binding' | 'choices'>; meetings: Pick<Recordings, 'read'> | null;
  owns(bot: string, session: string): boolean; active(): boolean; failed(error: unknown): void;
  /** Hears of a source that could not be read and of a reminder that is due. */
  unavailable?(error: unknown): void; due?(kind: Plan['kind']): void;
};
const stale = () => new HttpError(409, 'This reminder or conversation changed. Review it again.');
const habit = (session: string, plan: Plan) => digest('remind', session, plan.timezone, plan.label.toLowerCase());
const decode = (data: string) => JSON.parse(data) as State;
const dateChanged = (plan: Plan, date: string | null) =>
  plan.date !== date && !(plan.kind === 'prepare' && Date.parse(plan.date ?? '') === Date.parse(date ?? ''));

export class Reminders {
  readonly #db: Db;
  readonly #owner: string;
  readonly #abort = new AbortController();
  readonly #running = new Map<string, Promise<void>>();

  constructor(private readonly options: Options) {
    this.#db = options.db;
    this.#owner = options.owner;
    this.#db.exec(`
      CREATE TABLE IF NOT EXISTS reminders (
        id TEXT PRIMARY KEY, owner TEXT NOT NULL, bot TEXT NOT NULL, session TEXT NOT NULL,
        selection TEXT NOT NULL, version INTEGER NOT NULL DEFAULT 1,
        data TEXT NOT NULL, next INTEGER, pending INTEGER NOT NULL DEFAULT 0,
        previous TEXT, undo_until INTEGER NOT NULL DEFAULT 0,
        UNIQUE(owner,session,selection)
      ) STRICT;
      CREATE INDEX IF NOT EXISTS reminder_wake ON reminders(owner,next) WHERE next IS NOT NULL;
      CREATE INDEX IF NOT EXISTS reminder_local ON reminders(owner,next) WHERE next IS NOT NULL AND json_type(data,'$.plan.link') IS NULL;
      CREATE INDEX IF NOT EXISTS reminder_cleanup ON reminders(owner,undo_until) WHERE undo_until>0;
      CREATE INDEX IF NOT EXISTS reminder_notices ON reminders(owner) WHERE pending=1;
      CREATE TRIGGER IF NOT EXISTS forget_reminder_habits AFTER DELETE ON routine_suggestion_settings BEGIN
        UPDATE reminders SET data=json_remove(data,'$.suggestedDays'), previous=NULL, undo_until=0
          WHERE json_type(data,'$.suggestedDays') IS NOT NULL OR json_type(previous,'$.suggestedDays') IS NOT NULL;
      END;
    `);
    if (options.meetings) this.#db.exec(`
      CREATE TRIGGER IF NOT EXISTS forget_note_reminders AFTER DELETE ON meet_notes BEGIN
        DELETE FROM reminders WHERE bot=OLD.bot AND json_extract(data,'$.plan.source.meeting')=OLD.id;
      END;
    `);
  }

  forget(bot: string) {
    this.#db.prepare('DELETE FROM reminders WHERE owner=? AND bot=?').run(this.#owner, bot);
  }

  #quote(bot: string, source: Extract<Plan['source'], { meeting: string }>) {
    try {
      const notes = this.options.meetings?.read(bot, source.meeting);
      return notes?.notes.split('\n').map(line => line.trim()).find(line => digest(line) === source.quote);
    } catch { return undefined; }
  }

  #valid(bot: string, session: string, { source }: Plan): boolean {
    if (!this.options.owns(bot, session)) return false;
    if ('message' in source) {
      return !!this.#db.prepare(`SELECT 1 FROM events WHERE seq=? AND kind IN ('chat_pending','turn_started','assistant_message','call_result')
        AND (session_id=? OR session_id IN (SELECT session_id FROM chat_tasks WHERE parent=?))`).get(source.message, session, session);
    }
    return !!this.#quote(bot, source);
  }

  #suggest(session: string, state: State, now: number) {
    const { plan } = state;
    if (plan.kind !== 'remind' || plan.repeat || !this.#db.prepare('SELECT 1 FROM routine_suggestion_settings').get()) return;
    const recipe = habit(session, plan);
    const { day, minute } = localSlot(plan.at, plan.timezone);
    this.#db.prepare("INSERT OR IGNORE INTO routine_suggestion_reads VALUES (?,?, 'remind', ?,?,?,?)")
      .run(digest(recipe, String(day)), digest(this.#owner), recipe, day, minute, now);
    if (this.#db.prepare('SELECT 1 FROM routine_suggestion_dismissals WHERE key=?').get(recipe)) return;
    const dates = this.#db.prepare<[string,number,number,number],number>(`
      SELECT day FROM routine_suggestion_reads WHERE recipe=? AND at>=? AND minute BETWEEN ? AND ? ORDER BY day DESC LIMIT 3
    `).pluck().all(recipe, now - 21 * 86400000, minute - 45, minute + 45);
    if (dates.length < 3) return;
    const active = this.#db.prepare<[string,string],string>(`
      SELECT data FROM reminders WHERE owner=? AND session=? AND json_extract(data,'$.closed') IS NULL
        AND (json_type(data,'$.plan.repeat') IS NOT NULL OR json_type(data,'$.suggestedDays') IS NOT NULL)
    `).pluck().all(this.#owner, session);
    if (!active.some(data => habit(session, decode(data).plan) === recipe)) state.suggestedDays = [...new Set(dates.map((d) => new Date(d * 86400000).getUTCDay()))].sort();
  }

  #update(row: Row, state: State, now: number, history: 'save' | 'keep' | 'clear', notify = true) {
    const before = decode(row.data);
    const keep = Number(history === 'keep');
    const fresh = state.notice && (before.notice !== state.notice || before.plan.date !== state.plan.date);
    const result = this.#db.prepare(`UPDATE reminders SET data=?, version=version+1, next=?, pending=?,
      previous=CASE WHEN ? THEN previous ELSE ? END, undo_until=CASE WHEN ? THEN undo_until ELSE ? END
      WHERE owner=? AND id=? AND version=?`).run(JSON.stringify(state), state.next, state.notice && notify ? (fresh ? 1 : row.pending) : 0,
      keep, history === 'save' ? row.data : null, keep, history === 'save' ? now + MINUTE : 0,
      this.#owner, row.id, row.version);
    if (!result.changes) throw stale();
  }

  async act(bot: string, session: string, input: unknown, signal: AbortSignal, at?: number) {
    let now = at ?? Date.now();
    const action = Action.parse(input);
    if (!this.options.owns(bot, session)) throw stale();
    if (action.kind === 'choices') return this.options.secrets.redactDeep(await this.options.sources.choices(action.source, signal, now));
    if (action.kind === 'save') {
      const plan = this.options.secrets.redactDeep(action.plan);
      if ('meeting' in plan.source) plan.source.quote = digest(plan.source.quote);
      if (!this.#valid(bot, session, plan)) throw stale();
      if (plan.link) {
        const current = await this.options.sources.check(plan.link, signal);
        now = at ?? Date.now();
        if (current.ended || dateChanged(plan, current.date)) throw new HttpError(409, 'This item changed. Reload the list and select it again.');
      }
      const due = dueTime(plan);
      const state: State = { plan, due, next: due };
      if ((plan.kind === 'prepare' && finishedEvent(state, now)) || (!plan.link && plan.kind !== 'prepare' && plan.at <= now))
        throw new HttpError(400, 'Choose a future time.');
      if (plan.link) state.checked = now;
      reevaluate(state, now);
      signal.throwIfAborted();
      if (!this.#valid(bot, session, plan)) throw stale();
      this.#db.transaction(() => {
        const selection = digest(JSON.stringify(plan.source), plan.kind, plan.link?.binding ?? '', plan.link?.container ?? '', plan.link?.id ?? '');
        const saved = this.#db.prepare<[string,string,string],Row>('SELECT * FROM reminders WHERE owner=? AND session=? AND selection=?').get(this.#owner, session, selection);
        if (action.edit) {
          if (!saved || saved.id !== action.edit.id || saved.version !== action.edit.version) throw stale();
          this.#update(saved, state, now, 'save');
        } else {
          if (saved && !decode(saved.data).closed) throw new HttpError(409, 'Already saved. Edit the reminder in this chat.');
          if (saved) this.#db.prepare('DELETE FROM reminders WHERE id=?').run(saved.id);
          this.#suggest(session, state, now);
          this.#db.prepare('INSERT INTO reminders(id,owner,bot,session,selection,data,next,pending) VALUES(?,?,?,?,?,?,?,?)')
            .run(randomUUID(), this.#owner, bot, session, selection, JSON.stringify(state), state.next, Number(!!state.notice));
        }
      }).immediate();
    } else if (action.kind !== 'list') {
      const row = this.#db.prepare<[string,string,string,string,number],Row>('SELECT * FROM reminders WHERE owner=? AND bot=? AND session=? AND id=? AND version=?')
        .get(this.#owner, bot, session, action.id, action.version);
      if (!row) throw stale();
      const state = decode(row.data);
      if (action.kind === 'delete') this.#db.prepare('DELETE FROM reminders WHERE id=?').run(row.id);
      else if (action.kind === 'undo') {
        if (!row.previous || row.undo_until <= now) throw stale();
        const restored = decode(row.previous);
        if (restored.plan.link && !restored.closed) {
          const current = await this.options.sources.check(restored.plan.link, signal);
          signal.throwIfAborted();
          now = at ?? Date.now();
          if (current.ended || dateChanged(restored.plan, current.date) || row.undo_until <= now || finishedEvent(restored, now)
            || !this.options.active() || !this.#valid(bot, session, restored.plan)) throw stale();
          restored.checked = now;
          if (restored.notice === 'unavailable') delete restored.notice;
          reevaluate(restored, now);
        }
        this.#update(row, restored, now, 'clear', false);
      } else if (action.kind === 'check') {
        if (!state.plan.link || state.closed) throw stale();
        await this.#wake(row, signal, at);
      } else {
        if (state.closed) throw stale();
        if (action.kind === 'done') complete(state, now);
        if (action.kind === 'stop') state.closed = 'stopped';
        if (action.kind === 'later') {
          if (action.until <= now || finishedEvent(state, action.until)) throw new HttpError(400, 'Choose a later time before the event.');
          state.snooze = action.until;
        }
        if (action.kind === 'ack') {
          delete state.previousDate;
          delete state.notice;
          delete state.snooze;
        }
        if (action.kind === 'decline') {
          delete state.suggestedDays;
          this.#db.prepare('INSERT OR IGNORE INTO routine_suggestion_dismissals VALUES (?)').run(habit(session, state.plan));
        }
        reevaluate(state, now);
        this.#update(row, state, now, action.kind === 'decline' ? 'clear' : 'save');
      }
    }
    if (!this.options.owns(bot, session)) throw stale();
    const list = () => this.#db.prepare<[string,string,string],Row>('SELECT * FROM reminders WHERE owner=? AND bot=? AND session=? ORDER BY rowid').all(this.#owner, bot, session);
    let rows = list();
    if (action.kind === 'list' && action.verify) {
      const unverified = rows.filter(row => {
        const state = decode(row.data);
        return state.plan.link && state.notice && state.notice !== 'unavailable' && (state.checked ?? 0) < now - 5 * MINUTE;
      });
      if (unverified.length) {
        for (const row of unverified) await this.#wake(row, signal, at);
        rows = list();
      }
    }
    now = at ?? Date.now();
    return this.options.secrets.redactDeep({ items: rows.flatMap((row) => {
      const state = decode(row.data);
      if ((state.closed && row.undo_until <= now && !state.proof) || finishedEvent(state, now) || !this.#valid(bot, session, state.plan)) return [];
      const { link, source } = state.plan;
      if (link && (state.notice === 'unavailable' || this.options.sources.binding(link)?.key !== link.binding)) {
        state.notice = 'unavailable';
        state.plan.label = 'Reconnect or remove this private reminder.';
        delete state.plan.date;
        delete state.previousDate;
      } else {
        if (link && state.notice && (row.pending || !state.checked) && (state.checked ?? 0) < now - 5 * MINUTE) return [];
        if ('meeting' in source) {
          source.quote = this.#quote(bot, source) ?? '';
          if (!source.quote) return [];
          state.plan.label ||= source.quote;
        }
      }
      return [{ id: row.id, version: row.version, undoUntil: row.undo_until, ...state }];
    }) });
  }

  async #wake(row: Row, signal: AbortSignal, at?: number) {
    let now = at ?? Date.now();
    let moved = false;
    const state = decode(row.data);
    const { plan } = state;
    if (!this.#valid(row.bot, row.session, plan)) {
      this.#db.prepare('UPDATE reminders SET next=NULL, pending=0 WHERE id=? AND version=?').run(row.id, row.version);
      return;
    }
    if (plan.link) {
      if (!this.#db.prepare('SELECT 1 FROM reminders WHERE id=? AND version=?').get(row.id, row.version)) return;
      try {
        const result = await this.options.sources.check(plan.link, signal);
        now = at ?? Date.now();
        state.checked = now;
        if (result.ended) {
          state.closed = plan.kind === 'task' ? 'done' : 'stopped';
          if (plan.kind === 'task') state.proof = plan.link.id;
        } else {
          if (state.notice === 'unavailable') delete state.notice;
          moved = dateChanged(plan, result.date);
          if (moved) {
            if ((state.snooze ?? 0) <= now) delete state.snooze;
            state.previousDate = plan.date ?? null;
            plan.date = result.date;
            state.due = dueTime(plan);
          }
        }
      } catch (error) {
        if (signal.aborted) return;
        this.options.unavailable?.(error);
        now = at ?? Date.now();
        state.notice = 'unavailable';
        state.next = this.options.sources.binding(plan.link)?.key === plan.link.binding ? now + 30 * MINUTE : null;
        if ((state.snooze ?? 0) > now || (plan.quiet && isQuiet(plan.quiet, new Date(now)))) delete state.notice;
        if (this.options.active()) this.#update(row, state, now, 'keep');
        return;
      }
    }
    if (!this.options.active() || signal.aborted || !this.#valid(row.bot, row.session, plan)) return;
    reevaluate(state, now);
    if (state.notice && !state.closed) this.options.due?.(plan.kind);
    if (state.closed === 'stopped') this.#db.prepare('DELETE FROM reminders WHERE id=? AND version=?').run(row.id, row.version);
    else this.#update(row, state, now, moved || state.closed ? 'clear' : 'keep');
  }

  tick(at?: number) {
    const now = at ?? Date.now();
    if (!this.options.active() || this.#abort.signal.aborted) return;
    const expired = this.#db.prepare<[string,number],Row>('SELECT * FROM reminders WHERE owner=? AND undo_until>0 AND undo_until<=? LIMIT 32').all(this.#owner, now);
    for (const row of expired) {
      if (decode(row.data).closed) this.#db.prepare('DELETE FROM reminders WHERE id=?').run(row.id);
      else this.#db.prepare('UPDATE reminders SET previous=NULL,undo_until=0 WHERE id=?').run(row.id);
    }
    // A backlog of Google reads must not hide due local rows behind the batch limit.
    const local = this.#db.prepare<[string,number],Row>(`
      SELECT * FROM reminders WHERE owner=? AND next<=? AND json_type(data,'$.plan.link') IS NULL ORDER BY next LIMIT 32
    `).all(this.#owner, now);
    const remote = this.#running.size < MAX_CHECKS ? this.#db.prepare<[string,number,number],Row>(`
      SELECT * FROM reminders WHERE owner=? AND next<=? AND json_type(data,'$.plan.link') IS NOT NULL ORDER BY next LIMIT ?
    `).all(this.#owner, now, MAX_CHECKS).filter(row => !this.#running.has(row.id)).slice(0, MAX_CHECKS - this.#running.size) : [];
    for (const row of [...local, ...remote]) {
      if (this.#abort.signal.aborted || !this.options.active()) return;
      const work = this.#wake(row, this.#abort.signal, at).catch(error => {
        if (!(error instanceof HttpError)) this.options.failed(error);
      }).finally(() => this.#running.delete(row.id));
      this.#running.set(row.id, work);
    }
  }

  async settled() { await Promise.all(this.#running.values()); }
  close() { this.#abort.abort(); return this.settled(); }

  claim(now = Date.now()) {
    return this.#db.transaction(() => {
      const rows = this.#db.prepare<[string],Row>('SELECT * FROM reminders WHERE owner=? AND pending=1').all(this.#owner);
      const bots = new Set<string>();
      let deferred = false;
      for (const row of rows) {
        const state = decode(row.data);
        const { link, quiet } = state.plan;
        if (quiet && isQuiet(quiet, new Date(now))) { deferred = true; continue; }
        if (state.notice && !state.closed && this.#valid(row.bot, row.session, state.plan)
          && (!link || this.options.sources.binding(link)?.key === link.binding)) {
          if (link && state.notice !== 'unavailable' && (state.checked ?? 0) < now - 5 * MINUTE) {
            this.#db.prepare('UPDATE reminders SET next=? WHERE id=?').run(now, row.id);
            continue;
          }
          if (!finishedEvent(state, now)) bots.add(row.bot);
        }
        this.#db.prepare('UPDATE reminders SET pending=0 WHERE id=?').run(row.id);
      }
      const next = this.#db.prepare<[string],number>('SELECT next FROM reminders WHERE owner=? AND next IS NOT NULL ORDER BY next LIMIT 1').pluck().get(this.#owner);
      const delay = Math.min(deferred ? MINUTE : Infinity, next === undefined ? Infinity : Math.max(2000, next - now + 1000));
      return { bots: [...bots], ...(Number.isFinite(delay) && { delay }) };
    }).immediate();
  }
}

export function addReminderRoutes(server: Server, reminders: Reminders) {
  addRoutes(server, [
    ['POST', '/v1/sessions/:id/reminders', async (request) => {
      const body = await request.body(z.strictObject({ bot: z.string().min(1).max(200), action: Action }));
      await request.canStoreText();
      return ok(await reminders.act(body.bot, param(request, 'id'), body.action, request.signal));
    }],
    ['POST', '/v1/reminders/claim', async (request) => {
      await request.body(z.strictObject({}));
      return ok(reminders.claim());
    }],
  ]);
}
