import { randomUUID } from 'node:crypto';
import type { MeetChat } from './meet/chat.js';
import { invitation, rundown } from './meet/invitation.js';
import type { Db } from './db.js';
import { SHOWN_IN_CHAT, type ChatInput, type EventLog } from './events.js';
import type { Engine, SessionView, StopResult } from './engine.js';
import type { Roster } from './multi-agent/roster.js';
import { personaOf } from './multi-agent/roster.js';
import { routeChat, type Route, type Topic } from './chat-routing.js';
import type { Secrets } from './secrets.js';

/** Every session of a chat. `requests` leaves out calls, which are no topics that a message could continue. */
const family = '(SELECT @root UNION ALL SELECT session_id FROM chat_tasks WHERE parent=@root)';
const requests = '(SELECT @root UNION ALL SELECT session_id FROM chat_tasks WHERE parent=@root AND call=0)';
type Pointer = { session: string; turnId: string; kind: string };

/** The database belongs to one account. A chat ID also changes on reset, even if the Bot ID survives. */
export class ChatTasks {
  constructor(
    private db: Db,
    private log: EventLog,
    private engine: Engine,
    private roster: Roster,
    private secrets: Secrets,
    private meet?: MeetChat,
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
      .prepare<{ root: string }, Topic>(
        `
      WITH recent AS (
        SELECT seq FROM events WHERE session_id IN ${requests} AND kind='turn_started'
          AND json_extract(body,'$.from') IS NULL ORDER BY seq DESC LIMIT 80
      ), latest AS (
        SELECT max(seq) AS seq FROM events WHERE session_id IN ${requests}
          AND kind IN ('turn_started','turn_ended') GROUP BY session_id
      )
      SELECT session_id AS session, json_extract(body,'$.turnId') AS turnId, substr(json_extract(body,'$.text'),1,600) AS request,
      COALESCE((SELECT substr(json_extract(a.body,'$.content[0].text'),1,600) FROM events a
        WHERE a.session_id=e.session_id AND a.seq>e.seq AND a.kind='assistant_message' AND json_extract(a.body,'$.turnId')=json_extract(e.body,'$.turnId')
        ORDER BY a.seq DESC LIMIT 1),'') AS answer,
      NOT EXISTS(SELECT 1 FROM events f WHERE f.session_id=e.session_id AND f.seq>e.seq AND f.kind='turn_ended') AS active
      FROM events e WHERE seq IN (SELECT seq FROM recent UNION SELECT seq FROM latest)
        AND kind='turn_started' AND json_extract(body,'$.from') IS NULL ORDER BY seq DESC`,
      )
      .all({ root });
    return rows.map((row) => ({
      ...row,
      active: Boolean(row.active),
      request: this.secrets.redact(row.request),
      answer: this.secrets.redact(row.answer),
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

  meeting(root: string, { text, persona, turnId }: { text: string; persona?: ChatInput['persona']; turnId?: string | undefined }) {
    if (!this.meet) return;
    const codes = invitation(text);
    const command = rundown(text);
    if (!codes.length && !command) return;
    const agent = this.roster.ofSession(root);
    if (!agent || agent.sessionId !== root || this.engine.view(root)?.origin.kind !== 'chat') return;
    if ((persona && persona.id !== agent.id) || this.db.prepare('SELECT 1 FROM retired_chat_queues WHERE session_id=?').get(root)) return 'other_bot';
    turnId ??= randomUUID();
    if (this.find(root, turnId)) return 'duplicate';
    const result = this.meet.message(agent, codes, command);
    if (!result) return;
    this.log.append(root, [{ kind: 'chat_pending', turnId, text, meetingText: true, ...result }]);
    return 'started';
  }

  submit(root: string, input: ChatInput, reply: string | null) {
    return this.log.transaction(() => {
      const view = this.engine.view(root);
      if (view?.origin.kind !== 'chat') return 'restricted_run';
      const agent = this.roster.ofSession(root);
      const previous = agent ? undefined : this.previousPersona(root);
      const persona = agent ? personaOf(agent) : (previous ?? input.persona);
      if (input.persona && persona?.id !== input.persona.id) return 'other_bot';
      if (this.db.prepare('SELECT 1 FROM retired_chat_queues WHERE session_id=?').get(root)) return 'other_bot';
      if (this.find(root, input.turnId)) return 'duplicate';
      let explicit: Topic | undefined;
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
        else explicit = { ...target, request: '', answer: '', active: false };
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
      const question = previousInput?.seq === latest && previousInput?.kind === 'chat_pending' ? previousInput.clarify : undefined;
      let topics: Topic[] | undefined;
      const getTopics = () => (topics ??= this.topics(root));
      const route: Route = aboutCall ? { stop: false } : routeChat(text, getTopics, explicit, question);
      if (route.notice || route.stop) {
        const target = route.target;
        const live =
          target &&
          (this.db.prepare('SELECT 1 FROM chat_pending WHERE session_id=? AND turn_id=?').get(target.session, target.turnId) ||
            getTopics().some((t) => t.turnId === target.turnId && t.active));
        const notice = route.notice ?? (live ? 'Stop requested.' : 'That request has already ended.');
        this.log.append(root, [{ ...input, kind: 'chat_pending', notice, ...(route.clarify && { clarify: route.clarify }) }]);
        if (route.stop && target && live) void this.stop(root, target.turnId);
        return 'started';
      }
      const session =
        route.target?.session ??
        this.engine.createSession(
          view.title,
          {
            kind: 'task',
            parentSessionId: root,
            original: input.turnId,
            ...(persona && { botId: persona.id }),
          },
          input.selection ?? agent?.selection ?? view.selection ?? undefined,
        );
      const request = {
        ...input,
        ...(route.instruction && { instruction: route.instruction }),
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
