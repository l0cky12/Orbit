import { ASK_QUESTION, AskQuestion } from './cards/question/card.js';
import type { Db } from './db.js';
import type { Secrets } from './secrets.js';

// Use the same transitions for the first replay, live appends and Home imports.
// Keep only call pointers. A call isn't visible until its wait or successful result.
const transitions = [
  ['question', `NEW.kind = 'tool_call' AND json_extract(NEW.body, '$.tool') = '${ASK_QUESTION}'`, `
    INSERT OR IGNORE INTO decision_calls(session_id, call_id, turn_id, kind, call_seq)
    VALUES (NEW.session_id, json_extract(NEW.body, '$.callId'), json_extract(NEW.body, '$.turnId'), 'question', NEW.seq);`],
  ['approval', `NEW.kind = 'tool_call' AND json_extract(NEW.body, '$.access') = 'needs_approval' AND EXISTS (
    SELECT 1 FROM events WHERE session_id = NEW.session_id AND kind = 'turn_started'
      AND json_extract(body, '$.turnId') = json_extract(NEW.body, '$.turnId')
      AND json_extract(body, '$.voiceCall') IS NOT 'offline'
    )`, `
    INSERT OR IGNORE INTO decision_calls(session_id, call_id, turn_id, kind, call_seq)
    VALUES (NEW.session_id, json_extract(NEW.body, '$.callId'), json_extract(NEW.body, '$.turnId'), 'approval', NEW.seq);`],
  ['wait', "NEW.kind = 'waiting_approval'", `
    UPDATE decision_calls SET opened = NEW.seq
    WHERE session_id = NEW.session_id AND call_id = json_extract(NEW.body, '$.callId') AND kind = 'approval';`],
  ['decided', "NEW.kind = 'approval_decided'", `
    DELETE FROM decision_calls WHERE session_id = NEW.session_id AND call_id = json_extract(NEW.body, '$.callId') AND kind = 'approval';`],
  ['result', "NEW.kind = 'tool_result'", `
    DELETE FROM decision_calls WHERE session_id = NEW.session_id AND call_id = json_extract(NEW.body, '$.callId')
      AND (kind = 'approval' OR json_extract(NEW.body, '$.status') IS NOT 'ok');
    UPDATE decision_calls SET opened = NEW.seq
    WHERE session_id = NEW.session_id AND call_id = json_extract(NEW.body, '$.callId') AND kind = 'question';`],
  ['settle', "NEW.kind = 'turn_started' AND json_extract(NEW.body, '$.card.callId') IS NOT NULL", `
    DELETE FROM decision_calls WHERE session_id = NEW.session_id AND kind = 'question'
      AND call_id = json_extract(NEW.body, '$.card.callId');`],
  ['end', "NEW.kind = 'turn_ended'", `
    DELETE FROM decision_calls WHERE session_id = NEW.session_id AND turn_id = json_extract(NEW.body, '$.turnId')
      AND (kind = 'approval' OR opened IS NULL OR json_extract(NEW.body, '$.status') = 'cancelled');`],
];

// A secret may have been added after a question was asked. The client settles
// the redacted ID it received, while the original call still has its stored ID.
const settleRedacted = `
  WHEN NEW.kind = 'turn_started' AND instr(json_extract(NEW.body, '$.card.callId'), '[redacted:')
  BEGIN
    DELETE FROM decision_calls WHERE session_id = NEW.session_id AND kind = 'question'
      AND decision_call_id(call_id) = json_extract(NEW.body, '$.card.callId');
  END;
`;

// Don't copy closed calls or their (potentially large) outputs through the
// replay triggers. Keep unfinished calls so a later wait or result can open them.
function replay(db: Db) {
  // Match the partial one_step_per_call index. Unary + lets SQLite compare its
  // JSON expression to a stored ID without applying the column's TEXT affinity.
  const steps = "('tool_call', 'waiting_approval', 'approval_decided', 'tool_started', 'tool_result')";
  db.exec(`
    CREATE TEMP TABLE answered (session_id TEXT, call_id TEXT, PRIMARY KEY (session_id, call_id)) WITHOUT ROWID;
    INSERT OR IGNORE INTO answered
      SELECT session_id, json_extract(body, '$.card.callId') FROM events
      WHERE kind = 'turn_started' AND json_extract(body, '$.card.callId') IS NOT NULL;
    INSERT INTO replay_decisions SELECT seq, session_id, kind, body FROM events AS call
      WHERE kind = 'tool_call' AND (
        (json_extract(body, '$.tool') = '${ASK_QUESTION}' AND NOT EXISTS (
          SELECT 1 FROM answered WHERE session_id = call.session_id AND call_id = json_extract(call.body, '$.callId')))
        OR (json_extract(body, '$.access') = 'needs_approval' AND NOT EXISTS (
          SELECT 1 FROM events WHERE session_id = call.session_id AND kind IN ${steps}
            AND kind IN ('approval_decided', 'tool_result') AND json_extract(body, '$.callId') = json_extract(call.body, '$.callId')))
      ) ORDER BY seq;
    DROP TABLE answered;

    INSERT INTO replay_decisions SELECT seq, session_id, kind, body FROM events
      WHERE seq IN (
        SELECT step.seq FROM decision_calls AS pending CROSS JOIN events AS step
        WHERE step.session_id = pending.session_id AND json_extract(step.body, '$.callId') = +pending.call_id
          AND step.kind IN ${steps} AND step.kind IN ('waiting_approval', 'approval_decided', 'tool_result')
        UNION ALL
        SELECT seq FROM events AS ending
        WHERE (kind = 'turn_ended' AND EXISTS (
          SELECT 1 FROM decision_calls WHERE session_id = ending.session_id AND turn_id = json_extract(ending.body, '$.turnId')))
          OR (kind = 'turn_started' AND instr(json_extract(body, '$.card.callId'), '[redacted:'))
      ) ORDER BY seq;
  `);
}

function install(db: Db) {
  db.exec(`
    CREATE TABLE decision_calls (
      session_id TEXT NOT NULL, call_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      kind TEXT NOT NULL, call_seq INTEGER NOT NULL, opened INTEGER, valid INTEGER,
      PRIMARY KEY (session_id, call_id, kind)
    ) STRICT, WITHOUT ROWID;
    CREATE INDEX decision_turn ON decision_calls(session_id, turn_id);
    CREATE INDEX decision_persona ON events(session_id, seq)
      WHERE kind = 'turn_started' AND json_extract(body, '$.persona.id') IS NOT NULL;
    CREATE INDEX decision_run ON routine_runs(session_id);
    CREATE TRIGGER decision_forget AFTER DELETE ON events WHEN OLD.kind = 'session_created'
    BEGIN DELETE FROM decision_calls WHERE session_id = OLD.session_id; END;
    CREATE TEMP VIEW replay_decisions AS SELECT seq, session_id, kind, body FROM events;
  `);
  for (const [name, when, sql] of transitions) {
    db.exec(`
      CREATE TRIGGER decision_${name} AFTER INSERT ON events WHEN ${when} BEGIN ${sql} END;
      CREATE TEMP TRIGGER replay_${name} INSTEAD OF INSERT ON replay_decisions WHEN ${when} BEGIN ${sql} END;
    `);
  }
  db.exec(`CREATE TEMP TRIGGER replay_redacted INSTEAD OF INSERT ON replay_decisions ${settleRedacted}`);
  replay(db);
  db.exec('DROP VIEW replay_decisions');
}

type Pending = { sessionId: string; callId: string; kind: 'approval' | 'question'; revision: number; openedAt: string; tool: string };

export function decisionIndex(db: Db, secrets: Secrets) {
  // Only the daemon connection has the live redactor. Keep its function out of
  // persistent triggers so other connections and older daemons can still write.
  db.function('decision_call_id', (id) => secrets.redact(String(id)));
  db.function('valid_question', (body) => {
    const call = secrets.redactDeep(JSON.parse(String(body)) as { tool: string; input: unknown });
    return Number(call.tool === ASK_QUESTION && AskQuestion.safeParse(call.input).success);
  });
  const validate = '(SELECT valid_question(body) FROM events WHERE seq = call_seq)';
  db.transaction(() => {
    if (!db.prepare("SELECT 1 FROM sqlite_schema WHERE name = 'decision_calls'").get()) install(db);
    db.exec(`
      CREATE TEMP TRIGGER settle_redacted AFTER INSERT ON main.events ${settleRedacted}
      UPDATE decision_calls SET valid = ${validate} WHERE kind = 'question';
      CREATE TEMP TRIGGER validate_decision AFTER INSERT ON main.decision_calls WHEN NEW.kind = 'question'
      BEGIN
        UPDATE decision_calls SET valid = ${validate} WHERE session_id = NEW.session_id AND call_id = NEW.call_id AND kind = 'question';
      END;
    `);
  }).immediate();

  // A writer on another connection has no temporary validation trigger.
  const visible = `opened IS NOT NULL AND (kind = 'approval' OR coalesce(valid, ${validate}))`;
  const pending = db.prepare<[], Pending>(`
    SELECT session_id AS sessionId, call_id AS callId, kind, opened AS revision,
      (SELECT created_at FROM events WHERE seq = opened) AS openedAt,
      CASE WHEN kind = 'approval' THEN (SELECT json_extract(body, '$.tool') FROM events WHERE seq = call_seq) END AS tool
    FROM decision_calls WHERE ${visible}
    ORDER BY opened
  `);
  const counts = db.prepare<[], { sessionId: string; count: number }>(`
    SELECT session_id AS sessionId, count(*) AS count FROM decision_calls
    WHERE ${visible} GROUP BY session_id
  `);
  return { pending: () => pending.all(), counts: () => counts.all() };
}
