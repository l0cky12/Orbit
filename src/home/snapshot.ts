import type { Server } from 'node:http';
import { z } from 'zod';
import { Draft } from '../cards/draft-send/draft.js';
import { nextAfter } from '../cron.js';
import type { Db } from '../db.js';
import type { EventLog } from '../events.js';
import { fillSources } from '../memories/tables.js';
import { addRoutes, HttpError, ok, RoutineFields } from '../http.js';
import type { Secrets } from '../secrets.js';
import { fold } from '../session.js';
import { Id, type HomeProfile } from './profile.js';

const MAX_BYTES = 128 * 1024 * 1024;
const tooLarge = () => new HttpError(413, 'This workspace exceeds the 128 MiB move limit. Your local data is unchanged.');

// Only these columns travel. The receiver never takes table names, SQL or a SQLite file from a client.
const columns = {
  events: 'seq,session_id,kind,body,created_at',
  memories: 'id,text,session_id,call_id,created_at,category,subject,updated_at,fact_key,scope,applies,share_refused',
  memory_sources: 'id,memory_id,session_id,call_id,saved_by,kind,official,seq,passage,place,said_at,ends_on,recheck_on,created_at',
  memory_relations: 'fact_id,other_id,source_id,kind,until,created_at',
  dictionary_words: 'word_key,word',
  cron_jobs: 'id,expression,timezone,prompt,next_run_at,created_at',
  cron_runs: 'job_id,scheduled_for,fired_at,session_id',
  routines: 'id,title,prompt,schedule,paused,next_run_at,created_at,updated_at',
  routine_runs: 'id,routine_id,trigger,scheduled_for,started_at,session_id',
  trigger_events: 'id,routine_id,source,type,payload,received_at,outcome,reason,session_id',
  trigger_seen: 'routine_id,dedupe_key,seen_at',
  trigger_polls: 'routine_id,cursor',
  agent_chains: 'id,hops,spawns',
  agent_inbox: 'seq,id,dedupe_key,ref,session_id,kind,source,text,wakes,chain_id,state,turn_id,created_at',
  subagents: 'id,parent_session,call_id,session_id,title,chain_id,status,stopping,result,created_at,finished_at',
  rooms: 'id,title,created_at',
  room_members: 'room_id,agent_id,session_id,position,seen_seq',
  room_messages: 'seq,id,room_id,kind,author_id,author_name,text,chain_id,created_at',
  room_lanes: 'session_id,room_id,agent_id,seen_seq',
  room_speakers: 'room_id,agent_id',
  room_gathers: 'request_id,room_id,speaker_id,round,state',
  room_reports: 'seq,id,request_id,kind,author_id,author_name,text,created_at',
  page_revisions: 'page_id,version,title,content,session_id,call_id,created_at',
  draft_cards: 'id,session_id,call_id,draft,state,revision,error,unconfirmed,sent_at,created_at,updated_at',
};
type Table = keyof typeof columns;
const tables = Object.keys(columns) as Table[];
/** A Skydocked from before rooms had replies of every Bot does not send these, and refuses them. */
const roomReplyTables = ['room_lanes', 'room_speakers', 'room_gathers', 'room_reports'] as const satisfies Table[];
export const hasRoomReplies = (db: Db) => roomReplyTables.some((table) => db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get());
/** A Skydocked from before facts had sources sends and takes only these columns of a fact. */
const PLAIN_FACT = 10;
const NO_TRACE = [null, 0];
const traceTables = ['memory_sources', 'memory_relations'] as const satisfies Table[];
/** What such a Skydocked would lose or get wrong, like a fact for this week that would then hold for good. */
export const hasTracedFacts = (db: Db) => db.prepare(`SELECT 1 FROM memories WHERE applies IS NOT NULL OR share_refused = 1
  UNION ALL SELECT 1 FROM memory_sources WHERE (kind IS NOT NULL AND session_id != 'api') OR ends_on IS NOT NULL OR recheck_on IS NOT NULL
  UNION ALL SELECT 1 FROM memory_relations LIMIT 1`).get() !== undefined;
const withTrace = (rows: unknown) => (Array.isArray(rows) ? rows.map((row: unknown) => (Array.isArray(row) && row.length === PLAIN_FACT ? [...(row as unknown[]), ...NO_TRACE] : row)) : rows);
const Row = z.array(z.union([z.string(), z.int(), z.null()])).max(24);
type Row = z.infer<typeof Row>;
const MessageBody = z.looseObject({ content: z.array(z.looseObject({ type: z.enum(['text', 'tool_use', 'thinking', 'redacted_thinking']) })) });
const Rows = z.preprocess(
  (rows) => (typeof rows === 'object' && rows !== null
    ? { ...Object.fromEntries([...roomReplyTables, ...traceTables].map((table) => [table, []])), ...rows, ...('memories' in rows && { memories: withTrace(rows.memories) }) }
    : rows),
  z.record(z.enum(tables), z.array(Row)),
);
const Transfer = z.strictObject({ operationId: z.uuid(), accountId: z.uuid() });
const Links = z.record(Id, Id);
export type Storage = { db: Db; profile: HomeProfile; log: EventLog; secrets: Secrets };
export const localLinks = (profile: HomeProfile) => z.strictObject({
  bots: profile.bots, byBot: Links, botByRoutine: Links,
  forgotten: z.array(Id).default([]), forgottenRoutines: z.array(Id).default([]),
});
type Local = z.infer<ReturnType<typeof localLinks>>;
const snapshot = (profile: HomeProfile) => Transfer.extend({
  version: z.literal(1), bots: profile.bots, botByRoutine: Links, rows: Rows, changeAlerts: z.array(Id).optional(),
  /** Sent by older versions, which could withhold Google data from a provider. Nothing reads it. */
  googleSessions: z.array(Id).optional(),
  restrictedRoutines: z.array(z.strictObject({ id: Id, match: z.string().regex(/^[a-f0-9]{64}$/) })).optional(),
});
type Snapshot = z.infer<ReturnType<typeof snapshot>>;

function assertIdle({ db, log }: Pick<Storage, 'db' | 'log'>) {
  if (db.prepare('SELECT 1 FROM chat_pending LIMIT 1').get() || log.sessionsWithOpenTurn().length
    || db.prepare('SELECT 1 FROM room_routes LIMIT 1').get()
    || db.prepare("SELECT 1 FROM agent_inbox WHERE state = 'running' OR (state = 'waiting' AND wakes = 1)").get()
    || db.prepare("SELECT 1 FROM subagents WHERE status = 'running'").get()
    || db.prepare("SELECT 1 FROM draft_cards WHERE state = 'sending'").get()) {
    throw new HttpError(409, 'Finish or stop current work and answer pending approvals before moving.');
  }
}

function retiredChats(db: Db, kept: Set<string>) {
  const retired = new Set<string>();
  const named = db.prepare<[], { session_id: string }>(`
    SELECT named.session_id FROM (
      SELECT DISTINCT session_id FROM events
      WHERE kind = 'turn_started' AND json_extract(body, '$.persona.id') IS NOT NULL
    ) AS named
    WHERE EXISTS (
      SELECT 1 FROM events c WHERE c.session_id = named.session_id
        AND c.kind = 'session_created' AND json_extract(c.body, '$.origin.kind') = 'chat'
    )
  `);
  for (const { session_id } of named.iterate()) if (!kept.has(session_id)) retired.add(session_id);
  for (const task of db.prepare<[], {session_id: string; parent: string}>('SELECT session_id,parent FROM chat_tasks').iterate()) {
    if (retired.has(task.parent) || (!kept.has(task.parent) &&
      db.prepare('SELECT 1 FROM chat_tasks WHERE session_id=? AND bot IS NOT NULL').get(task.session_id))) {
      retired.add(task.parent);
      retired.add(task.session_id);
    }
  }
  for (const worker of db.prepare<[], { session_id: string; parent_session: string }>('SELECT session_id, parent_session FROM subagents ORDER BY rowid').iterate()) {
    if (retired.has(worker.parent_session)) retired.add(worker.session_id);
  }
  return retired;
}

function cleanRow(secrets: Secrets, table: Table, row: Row): Row {
  if (row.length !== columns[table].split(',').length) throw new HttpError(400, 'A row in this move has the wrong number of fields.');
  if (table === 'events' && row[2] === 'assistant_message') {
    const message = MessageBody.parse(JSON.parse(String(row[3])));
    // Provider-specific reasoning and signatures belong to the original model.
    message.content = message.content.filter(({ type }) => type === 'text' || type === 'tool_use');
    for (const block of message.content) delete block.signature;
    row[3] = JSON.stringify(message);
  }
  return secrets.redactDeep(row);
}

export function pack(storage: Storage, local: Local, transfer: z.infer<typeof Transfer>, supported: { changeAlerts?: boolean | undefined; roomReplies?: boolean | undefined; memorySources?: boolean | undefined }): string {
  const { db, secrets, profile } = storage;
  assertIdle(storage);
  if (local.forgotten.length || local.forgottenRoutines.length) throw new HttpError(409, 'Wait for Skydocked to finish removing old Bots and routines, then try again.');
  const current = profile.read();
  const bots = local.bots.map((bot) => {
    const sessionId = local.byBot[bot.id] ?? current.byBot[bot.id];
    if (bot.sessionId && bot.sessionId !== sessionId) throw new HttpError(409, 'The chat list changed. Reopen Skydocked before moving.');
    return { ...bot, sessionId };
  });
  const botIds = new Set(bots.map(({ id }) => id));
  if (Object.keys(local.byBot).some((id) => !botIds.has(id))) throw new HttpError(409, 'The Bot list changed. Reopen Skydocked before moving.');
  const retired = retiredChats(db, new Set(bots.flatMap(({ sessionId }) => sessionId ?? [])));
  const rows = Rows.parse(Object.fromEntries(tables.map((table) => [table, []])));
  const moved = new Set<string | number | null>();
  const sessionOf = db.prepare<[string | number | null], string>('SELECT session_id FROM events WHERE seq = ?').pluck();
  let bytes = 0;
  for (const table of tables) {
    const fields = columns[table].split(',');
    const session = fields.indexOf('session_id');
    const query = db.prepare(`SELECT ${columns[table]} FROM ${table}`).raw();
    for (const raw of query.iterate() as Iterable<Row>) {
      if (table === 'memories') {
        if (raw[9] != null && !botIds.has(String(raw[9]))) continue;
        moved.add(raw[0] ?? null);
      } else if (table === 'memory_sources') {
        // The source stays with its fact when its chat stays behind. A number without its message could later name another one.
        if (!moved.has(raw[1] ?? null)) continue;
        if (raw[7] != null && retired.has(sessionOf.get(raw[7]) ?? '')) raw[7] = null;
      } else if (table === 'memory_relations') {
        if (!moved.has(raw[0] ?? null) || !moved.has(raw[1] ?? null)) continue;
      } else if (session >= 0 && retired.has(String(raw[session]))) continue;
      const row = cleanRow(secrets, table, raw);
      bytes += Buffer.byteLength(JSON.stringify(row));
      if (bytes > MAX_BYTES) throw tooLarge();
      rows[table].push(row);
    }
  }
  const botByRoutine = { ...current.botByRoutine, ...local.botByRoutine };
  const changeAlerts = supported.changeAlerts ? db.prepare<[], { routine_id: string }>('SELECT routine_id FROM routine_alerts').all().map(({ routine_id }) => routine_id) : [];
  const restrictedRoutines = db.prepare<[], NonNullable<Snapshot['restrictedRoutines']>[number]>(
    'SELECT routine_id AS id, match_key AS match FROM routine_read_bindings',
  ).all();
  const payload: Snapshot = {
    version: 1, ...transfer, bots: secrets.redactDeep(bots), botByRoutine, rows, ...(changeAlerts.length > 0 && { changeAlerts }),
    ...(restrictedRoutines.length > 0 && { restrictedRoutines }),
  };
  const unknown = new Set<string>([...(supported.roomReplies ? [] : roomReplyTables), ...(supported.memorySources ? [] : traceTables)]);
  const sent = {
    ...Object.fromEntries(Object.entries(rows).filter(([table]) => !unknown.has(table))),
    ...(!supported.memorySources && { memories: rows.memories.map((row) => row.slice(0, PLAIN_FACT)) }),
  };
  const text = JSON.stringify({ ...payload, rows: sent });
  if (Buffer.byteLength(text) > MAX_BYTES) throw tooLarge();
  return text;
}

function checkHistory({ db, log }: Storage) {
  assertIdle({ db, log });
  const sessions = db.prepare<[], { session_id: string }>('SELECT DISTINCT session_id FROM events');
  for (const { session_id } of sessions.iterate()) {
    const events = log.read(session_id);
    if (events[0]?.kind !== 'session_created' || events.filter(({ kind }) => kind === 'session_created').length !== 1 || fold(events).turn) {
      throw new HttpError(400, 'A conversation in the move is incomplete.');
    }
  }
  const invalid = db.prepare(`
    SELECT 1 FROM events WHERE seq <= 0 OR json_extract(body, '$.kind') IS NOT kind
      OR kind NOT IN ('chat_pending', 'chat_cancel', 'review_started', 'model_deferred', 'limit_reached', 'session_created', 'segment_started', 'turn_started', 'turn_steered', 'assistant_message', 'tool_call',
        'waiting_approval', 'approval_decided', 'tool_started', 'tool_result', 'request_rejected', 'turn_ended', 'call_ended', 'call_task', 'call_result', 'call_report', 'call_closed')
    UNION ALL SELECT 1 FROM chat_tasks t WHERE NOT EXISTS (
      SELECT 1 FROM events p WHERE p.session_id=t.parent AND p.kind='session_created'
        AND COALESCE(json_extract(p.body,'$.origin.kind'),'chat')='chat')
      OR t.call=0 AND NOT EXISTS (SELECT 1 FROM events e WHERE e.session_id=t.session_id AND e.kind='turn_started'
        AND json_extract(e.body,'$.turnId')=t.original AND json_extract(e.body,'$.persona.id') IS t.bot)
    UNION ALL SELECT 1 FROM routines WHERE paused NOT IN (0, 1) OR (paused = 1 AND next_run_at IS NOT NULL)
    UNION ALL SELECT 1 FROM routine_runs WHERE trigger NOT IN ('manual', 'schedule', 'event')
    UNION ALL SELECT 1 FROM routine_runs WHERE scheduled_for IS NOT NULL GROUP BY routine_id, scheduled_for HAVING count(*) > 1
    UNION ALL SELECT 1 FROM cron_runs c WHERE NOT EXISTS (SELECT 1 FROM events WHERE session_id = c.session_id)
    UNION ALL SELECT 1 FROM routine_runs r WHERE NOT EXISTS (SELECT 1 FROM routines WHERE id = r.routine_id)
    UNION ALL SELECT 1 FROM routine_runs r WHERE NOT EXISTS (SELECT 1 FROM events WHERE session_id = r.session_id)
    UNION ALL SELECT 1 FROM room_messages m WHERE NOT EXISTS (SELECT 1 FROM rooms WHERE id = m.room_id)
    UNION ALL SELECT 1 FROM room_members m WHERE NOT EXISTS (SELECT 1 FROM rooms WHERE id = m.room_id)
    UNION ALL SELECT 1 FROM room_members m WHERE NOT EXISTS (SELECT 1 FROM events WHERE session_id = m.session_id)
    UNION ALL SELECT 1 FROM room_lanes l WHERE NOT EXISTS (SELECT 1 FROM room_members WHERE room_id = l.room_id AND agent_id = l.agent_id)
      OR NOT EXISTS (SELECT 1 FROM events WHERE session_id = l.session_id)
    UNION ALL SELECT 1 FROM room_speakers s WHERE NOT EXISTS (SELECT 1 FROM rooms WHERE id = s.room_id)
      OR (s.agent_id IS NOT NULL AND NOT EXISTS (SELECT 1 FROM room_members WHERE room_id = s.room_id AND agent_id = s.agent_id))
    UNION ALL SELECT 1 FROM room_gathers g WHERE NOT EXISTS (SELECT 1 FROM rooms WHERE id = g.room_id)
    UNION ALL SELECT 1 FROM room_reports r WHERE NOT EXISTS (SELECT 1 FROM room_gathers WHERE request_id = r.request_id)
    LIMIT 1`).get();
  if (invalid) throw new HttpError(400, 'The move contains incomplete work history.');
  for (const { draft } of db.prepare<[], { draft: string }>('SELECT draft FROM draft_cards').iterate()) Draft.parse(JSON.parse(draft));
  for (const job of db.prepare<[], { expression: string; timezone: string }>('SELECT expression, timezone FROM cron_jobs').iterate()) nextAfter(job, new Date());
  const routines = db.prepare<[], { title: string; prompt: string; schedule: string; next_run_at: string | null }>('SELECT title, prompt, schedule, next_run_at FROM routines');
  for (const { title, prompt, schedule, next_run_at } of routines.iterate()) {
    const parsed = RoutineFields.parse({ title, prompt, schedule: JSON.parse(schedule) });
    if (parsed.schedule.kind === 'cron') nextAfter(parsed.schedule, new Date());
    if (next_run_at !== null && (parsed.schedule.kind === 'event' || new Date(next_run_at).toISOString() !== next_run_at)) throw new HttpError(400, 'Invalid routine time.');
  }
}

function install(storage: Storage, incoming: Snapshot) {
  const { db, profile, secrets } = storage;
  if (profile.shared() || profile.read().revision !== 0 || tables.some((table) => db.prepare(`SELECT 1 FROM ${table} LIMIT 1`).get())) {
    throw new HttpError(409, 'Move to an empty Skydocked Home. This account already has saved work.');
  }
  for (const table of tables) {
    const names = columns[table];
    const insert = db.prepare(`INSERT INTO ${table} (${names}) VALUES (${names.split(',').map(() => '?').join(',')})`);
    for (const row of incoming.rows[table]) insert.run(...cleanRow(secrets, table, row));
  }
  fillSources(db);
  checkHistory(storage);
  const enableAlerts = db.prepare('INSERT INTO routine_alerts (routine_id) VALUES (?)');
  for (const id of new Set(incoming.changeAlerts)) enableAlerts.run(id);
  // Event history travels, but the source device keeps the connectors and webhook secrets.
  db.prepare("UPDATE routines SET paused = 1 WHERE json_extract(schedule, '$.kind') = 'event'").run();
  const freezeRead = db.prepare("UPDATE routines SET paused = 1, next_run_at = NULL WHERE id = ? AND json_extract(schedule, '$.kind') != 'event'");
  const keepRestriction = db.prepare('INSERT INTO routine_read_bindings (routine_id, match_key) VALUES (?, ?)');
  for (const { id, match } of incoming.restrictedRoutines ?? []) {
    if (!freezeRead.run(id).changes) throw new HttpError(400, 'A restricted read has no matching timed routine.');
    keepRestriction.run(id, match);
  }
  const ids = new Set(incoming.bots.map(({ id }) => id));
  for (const { agent } of db.prepare<[], { agent: string }>('SELECT DISTINCT agent_id AS agent FROM room_members').iterate()) {
    if (!ids.has(agent)) throw new HttpError(400, 'A room has no matching Bot.');
  }
  const assign = db.prepare('INSERT INTO routine_owners (routine_id, bot_id) VALUES (?, ?)');
  for (const [routine, bot] of Object.entries(incoming.botByRoutine)) {
    if (!db.prepare('SELECT 1 FROM routines WHERE id = ?').get(routine)) continue;
    if (!ids.has(bot)) throw new HttpError(400, 'A routine has no matching Bot.');
    assign.run(routine, bot);
  }
  profile.save(0, incoming.bots);
}

export function addImportRoutes(server: Server, storage: Storage, accountId: string, afterImport: () => void) {
  const { db, profile } = storage;
  const Snapshot = snapshot(profile);
  db.exec(`
    CREATE TABLE IF NOT EXISTS home_receipts (
      operation_id TEXT PRIMARY KEY,
      state TEXT NOT NULL CHECK (state IN ('installed', 'cancelled'))
    ) STRICT;
  `);
  const commit = db.transaction(({ accountId: target, operationId }: z.infer<typeof Transfer>, incoming?: Snapshot) => {
    if (target !== accountId) throw new HttpError(409, 'This move belongs to another account.');
    const found = db.prepare<[string], { state: string }>('SELECT state FROM home_receipts WHERE operation_id = ?').get(operationId);
    if (found) return { receipt: { operationId, state: found.state }, imported: false };
    const state = incoming ? 'installed' : 'cancelled';
    if (incoming) install(storage, incoming);
    db.prepare('INSERT INTO home_receipts (operation_id, state) VALUES (?, ?)').run(operationId, state);
    return { receipt: { operationId, state }, imported: !!incoming };
  });
  addRoutes(server, [
    // An older version refuses to move chats with Google data unless it finds googleSessions here.
    ['GET', '/v1/home/import-capabilities', () => ok({ changeAlerts: true, restrictedRoutines: true, googleSessions: true, roomReplies: true, roomModes: true, memorySources: true })],
    ['POST', '/v1/home/import', async (request) => {
      const incoming = await request.body(Snapshot, MAX_BYTES);
      await request.canStoreText();
      let result;
      try {
        result = commit.immediate(incoming, incoming);
      } catch (error) {
        if (error instanceof HttpError) throw error;
        throw new HttpError(400, 'The move contains invalid or incompatible data. Nothing was imported.');
      }
      if (result.imported) afterImport();
      return ok(result.receipt);
    }],
    ['POST', '/v1/home/cancel', async (request) => ok(commit.immediate(await request.body(Transfer)).receipt)],
  ]);
}
