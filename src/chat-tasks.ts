import { randomUUID } from 'node:crypto';
import type { Db } from './db.js';
import { SHOWN_IN_CHAT, type ChatInput, type EventLog } from './events.js';
import type { Asker, Engine, PostResult, SessionView, StopResult } from './engine.js';
import type { Roster } from './multi-agent/roster.js';
import { personaOf } from './multi-agent/roster.js';
import { FIND_TOPIC, routeChat, topicQuestion, type Clarification, type Route, type Topic } from './chat-routing.js';
import type { Recordings } from './meet/recordings.js';
import type { Secrets } from './secrets.js';
import { describeError } from './log-fields.js';
import type { Logger } from './logger.js';

/** Every session of a chat. `requests` leaves out calls, which are no topics that a message could continue. */
const family = '(SELECT @root UNION ALL SELECT session_id FROM chat_tasks WHERE parent=@root)';
const requests = '(SELECT @root UNION ALL SELECT session_id FROM chat_tasks WHERE parent=@root AND call=0)';
type Pointer = { session: string; turnId: string; kind: string };
type Unclear = Extract<Route, { kind: 'unclear' }>;
type Settled = Extract<Route, { kind: 'new' | 'continue' }>;
/** The desktop waits 10 seconds for an answer to a send. */
const FIND_TOPIC_MS = 6_000;

/** The database belongs to one account. A chat ID also changes on reset, even if the Bot ID survives. */
export class ChatTasks {
  constructor(
    private db: Db,
    private log: EventLog,
    private engine: Engine,
    private roster: Roster,
    private secrets: Secrets,
    private logger: Logger,
    private recordings: Pick<Recordings, 'message'> | null,
  ) {}

  parent(session: string) {
    return this.db.prepare<[string], string>('SELECT parent FROM chat_tasks WHERE session_id=?').pluck().get(session);
  }

  view(view: SessionView): SessionView {
    if (view.origin.kind !== 'chat') return view;
    const root = view.id;
    const latest = this.db
      .prepare<[string], number>(`SELECT max(seq) FROM events WHERE session_id IN (SELECT session_id FROM chat_tasks WHERE parent=?) AND ${SHOWN_IN_CHAT}`)
      .pluck()
      .get(root);
    if (!latest) return view;
    const open = this.db
      .prepare<[string], string>(
        `SELECT session_id FROM chat_tasks t WHERE parent=? AND
      (SELECT kind FROM events e WHERE e.session_id=t.session_id AND kind IN ('turn_started','turn_ended') ORDER BY seq DESC LIMIT 1)='turn_started'`,
      )
      .pluck()
      .all(root);
    const children = open.flatMap((id) => this.engine.view(id) ?? []);
    const states = [view, ...children];
    return {
      ...view,
      lastSeq: Math.max(view.lastSeq, latest),
      approvals: states.flatMap((s) => s.approvals.map((card) => ({ ...card, sessionId: root }))),
      status: states.some((s) => s.status === 'running')
        ? 'running'
        : states.some((s) => s.status === 'waiting_approval')
          ? 'waiting_approval'
          : 'idle',
    };
  }

  call(root: string, callId: string) {
    const matches = this.db
      .prepare<{ root: string; callId: string }, string>(
        `SELECT session_id FROM events
      WHERE session_id IN ${family} AND kind='tool_call' AND json_extract(body,'$.callId')=@callId LIMIT 2`,
      )
      .pluck()
      .all({ root, callId });
    return matches.length > 1 ? '' : (matches[0] ?? root);
  }

  private find(root: string, id: string) {
    return this.db
      .prepare<{ root: string; id: string }, string>(
        `SELECT session_id FROM events WHERE session_id IN ${family}
      AND kind IN ('turn_started','chat_pending') AND json_extract(body,'$.turnId')=@id LIMIT 1`,
      )
      .pluck()
      .get({ root, id });
  }

  async stop(root: string, id?: string): Promise<StopResult> {
    if (!id) {
      if (!this.db.prepare('SELECT 1 FROM chat_tasks WHERE parent=? AND call=0').get(root)) return this.engine.stopTurn(root);
      const active = this.topics(root).filter((t) => t.active);
      if (active.length > 1) return 'not_running';
      return this.engine.stopTurn(active[0]?.session ?? root, active[0]?.turnId);
    }
    const session = this.find(root, id) ?? root;
    if (this.db.prepare('SELECT 1 FROM chat_pending WHERE session_id=? AND turn_id=?').get(session, id)) {
      this.log.append(session, [{ kind: 'chat_cancel', turnId: id }]);
      return 'stopped';
    }
    return this.engine.stopTurn(session, id);
  }

  private topics(root: string): Topic[] {
    // Never hide an older active job from a Stop decision, even in a long chat.
    const rows = this.db
      .prepare<{ root: string }, Omit<Topic, 'at'> & { at: string }>(
        `
      WITH recent AS (
        SELECT seq FROM events WHERE session_id IN ${requests} AND kind='turn_started'
          AND json_extract(body,'$.from') IS NULL ORDER BY seq DESC LIMIT 80
      ), latest AS (
        SELECT max(seq) AS seq FROM events WHERE session_id IN ${requests}
          AND kind IN ('turn_started','turn_ended') GROUP BY session_id
      ), topic AS MATERIALIZED (
      SELECT seq, session_id AS session, json_extract(body,'$.turnId') AS turnId, substr(json_extract(body,'$.text'),1,600) AS request,
      COALESCE((SELECT json_extract(a.body,'$.content[0].text') FROM events a
        WHERE a.session_id=e.session_id AND a.seq>e.seq AND a.kind='assistant_message' AND json_extract(a.body,'$.turnId')=json_extract(e.body,'$.turnId')
        ORDER BY a.seq DESC LIMIT 1),'') AS answer,
      COALESCE((SELECT f.created_at FROM events f WHERE f.session_id=e.session_id AND f.seq>e.seq AND f.kind='turn_ended' ORDER BY f.seq LIMIT 1),e.created_at) AS at,
      NOT EXISTS(SELECT 1 FROM events f WHERE f.session_id=e.session_id AND f.seq>e.seq AND f.kind='turn_ended') AS active
      FROM events e WHERE seq IN (SELECT seq FROM recent UNION SELECT seq FROM latest)
        AND kind='turn_started' AND json_extract(body,'$.from') IS NULL
      )
      SELECT session, turnId, request, at, active, substr(answer,1,600) AS answer, substr(rtrim(answer,' '||char(10)),-1)='?' AS asks FROM topic ORDER BY seq DESC`,
      )
      .all({ root });
    return rows.map((row) => ({
      ...row,
      active: Boolean(row.active),
      request: this.secrets.redact(row.request),
      answer: this.secrets.redact(row.answer),
      asks: Boolean(row.asks),
      at: Date.parse(row.at),
    }));
  }

  private previousPersona(root: string) {
    const latest = this.db
      .prepare<{ root: string }, { session: string; seq: number }>(
        `SELECT session_id AS session,seq
      FROM events WHERE session_id IN ${family} AND kind='turn_started' AND json_extract(body,'$.persona.id') IS NOT NULL
      ORDER BY seq DESC LIMIT 1`,
      )
      .get({ root });
    if (!latest) return;
    const event = this.log.read(latest.session, latest.seq - 1, 1)[0];
    return event?.kind === 'turn_started' ? event.persona : undefined;
  }

  /**
   * Asks for something that Skydocked does itself, such as recording a call. Only the route for messages that the user
   * typed calls this. Null leaves the message to the Bot.
   */
  command(root: string, { text, turnId = randomUUID(), persona }: { text: string; turnId?: string | undefined; persona?: ChatInput['persona'] }) {
    const agent = this.roster.ofSession(root);
    if (!this.recordings || agent?.sessionId !== root || this.engine.view(root)?.origin.kind !== 'chat') return null;
    if (persona && persona.id !== agent.id) return null;
    if (this.find(root, turnId)) return 'duplicate';
    const notice = this.recordings.message(agent, text);
    if (notice === null) return null;
    this.log.append(root, [{ kind: 'chat_pending', turnId, text, notice }]);
    return 'started';
  }

  async submit(root: string, input: ChatInput, reply: string | null): Promise<PostResult> {
    for (let settled: Settled | undefined; ; ) {
      const placed = this.place(root, input, reply, settled);
      if (typeof placed === 'string') return placed;
      // No transaction is open here. The second look sees what happened in the meantime, such as a retry of this message.
      settled = await this.findTopic(placed.unclear, placed.asker);
    }
  }

  /** A new request when no topic fits, or the model does not name one in time. */
  private async findTopic(route: Unclear, asker: Asker): Promise<Settled> {
    const { input, read } = topicQuestion(route, Date.now(), (session) => this.engine.canLoseWords(session));
    const answer = await this.engine.askSmallModel(asker, FIND_TOPIC, input, AbortSignal.timeout(FIND_TOPIC_MS)).catch((error: unknown) => {
      this.logger.error('could not look for the topic of a message, so it starts a new request', { sessionId: asker.sessionId, ...describeError(error) });
      return null;
    });
    const target = answer === null ? undefined : read(answer);
    return target ? { kind: 'continue', target } : { kind: 'new' };
  }

  /** Puts the message where it belongs, or says that this takes a model. `settled` is the outcome of asking one. */
  private place(root: string, input: ChatInput, reply: string | null, settled?: Settled) {
    return this.log.transaction((): PostResult | { unclear: Unclear; asker: Asker } => {
      const view = this.engine.view(root);
      if (view?.origin.kind !== 'chat') return 'restricted_run';
      const agent = this.roster.ofSession(root);
      const selection = input.selection ?? agent?.selection ?? view.selection;
      const previous = agent ? undefined : this.previousPersona(root);
      const persona = agent ? personaOf(agent) : (previous ?? input.persona);
      if (input.persona && persona?.id !== input.persona.id) return 'other_bot';
      if (this.db.prepare('SELECT 1 FROM retired_chat_queues WHERE session_id=?').get(root)) return 'other_bot';
      if (this.find(root, input.turnId)) return 'duplicate';
      let explicit: Pointer | undefined;
      let aboutCall = false;
      if (reply) {
        if (!/^[te]?[0-9]+$/.test(reply)) return 'unknown_session';
        const target = this.db
          .prepare<{ root: string; seq: number }, Pointer>(
            `SELECT session_id AS session,json_extract(body,'$.turnId') AS turnId,kind
          FROM events WHERE session_id IN ${family} AND seq=@seq AND json_extract(body,'$.notice') IS NULL AND kind IN ('turn_started','assistant_message','chat_pending','call_result')`,
          )
          .get({ root, seq: Number(reply.replace(/^[te]/, '')) });
        if (!target) return 'unknown_session';
        // The words of a call are gone, so no session can go on with its result. Every request of the chat knows the result.
        if (target.kind === 'call_result') aboutCall = true;
        else explicit = target;
      }
      const text = input.text.replace(/^> [^\n]+\n\n/, '').trim();
      const latest = this.db
        .prepare<{ root: string }, number>(
          `SELECT seq FROM events WHERE session_id IN ${family}
        AND kind IN ('turn_started','chat_pending') ORDER BY seq DESC LIMIT 1`,
        )
        .pluck()
        .get({ root });
      const previousInput = latest ? this.log.read(root, latest - 1, 1)[0] : undefined;
      const question: Clarification | undefined = previousInput?.seq === latest && previousInput?.kind === 'chat_pending' ? previousInput.clarify : undefined;
      let topics: Topic[] | undefined;
      const getTopics = () => (topics ??= this.topics(root));
      const route = settled ?? (aboutCall ? { kind: 'new' } : routeChat(text, { getTopics, explicit, question, now: Date.now() }));
      if (route.kind === 'unclear') return { unclear: route, asker: { sessionId: root, selection, bot: persona?.id } };
      if (route.kind === 'notice') {
        const { notice, clarify } = route;
        this.log.append(root, [{ ...input, kind: 'chat_pending', notice, ...(clarify && { clarify }) }]);
        return 'started';
      }
      if (route.kind === 'stop') {
        const { target } = route;
        const live =
          this.db.prepare('SELECT 1 FROM chat_pending WHERE session_id=? AND turn_id=?').get(target.session, target.turnId) ||
          getTopics().some((t) => t.turnId === target.turnId && t.active);
        this.log.append(root, [{ ...input, kind: 'chat_pending', notice: live ? 'Stop requested.' : 'That request has already ended.' }]);
        if (live) void this.stop(root, target.turnId);
        return 'started';
      }
      const session =
        route.kind === 'continue'
          ? route.target.session
          : this.engine.createSession(
              view.title,
              {
                kind: 'task',
                parentSessionId: root,
                original: input.turnId,
                ...(persona && { botId: persona.id }),
              },
              selection ?? undefined,
            );
      const request = {
        ...input,
        ...(!reply && { seesUntil: this.log.next() }),
        ...(route.kind === 'continue' && route.instruction && { instruction: route.instruction }),
        persona: input.persona ?? persona,
        selection: input.selection ?? agent?.selection ?? undefined,
      };
      if (this.engine.view(session)?.status !== 'idle' || this.db.prepare('SELECT 1 FROM chat_pending WHERE session_id=?').get(session)) {
        this.log.append(session, [{ ...request, kind: 'chat_pending' }]);
        return 'started';
      }
      return this.post(session, request);
    });
  }

  private post(session: string, request: ChatInput) {
    return this.engine.post(
      session,
      request.text,
      request.turnId,
      request.selection,
      request.persona,
      undefined,
      undefined,
      request.skill,
      'user',
      request.instruction,
      undefined,
      request.seesUntil,
    );
  }

  connect(active: () => boolean) {
    let closed = false;
    const kick = (session: string) => {
      if (closed || !active()) return;
      const seq = this.db.prepare<[string], number>('SELECT seq FROM chat_pending WHERE session_id=? ORDER BY seq LIMIT 1').pluck().get(session);
      if (!seq || this.engine.view(session)?.status !== 'idle') return;
      const event = this.log.read(session, seq - 1, 1)[0];
      if (event?.kind === 'chat_pending') {
        const agent = this.roster.ofSession(session);
        this.post(session, agent ? { ...event, persona: personaOf(agent) } : event);
      }
    };
    const unsubscribe = this.log.subscribe(kick);
    for (const id of this.db.prepare<[], string>('SELECT DISTINCT session_id FROM chat_pending').pluck().all()) kick(id);
    return () => {
      closed = true;
      unsubscribe();
    };
  }
}
