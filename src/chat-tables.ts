import type { Db } from './db.js';

/** A call belongs to a chat as a task does. The column keeps it out of what looks for requests. */
export function addCallsToChats(db: Db) {
  db.exec(`
    ALTER TABLE chat_tasks ADD COLUMN call INTEGER NOT NULL DEFAULT 0;
    DROP TRIGGER IF EXISTS call_created;
    CREATE TRIGGER call_created AFTER INSERT ON events
      WHEN NEW.kind='session_created' AND json_extract(NEW.body,'$.origin.kind')='call'
      BEGIN
        INSERT INTO chat_tasks (session_id,parent,bot,original,created_at,call) VALUES (NEW.session_id,json_extract(NEW.body,'$.origin.parentSessionId'),
          json_extract(NEW.body,'$.origin.botId'),NEW.session_id,NEW.created_at,1);
      END;
    DROP TRIGGER IF EXISTS chat_task_created;
    CREATE TRIGGER chat_task_created AFTER INSERT ON events
      WHEN NEW.kind='session_created' AND json_extract(NEW.body,'$.origin.kind')='task'
      BEGIN
        INSERT INTO chat_tasks (session_id,parent,bot,original,created_at) VALUES (NEW.session_id,json_extract(NEW.body,'$.origin.parentSessionId'),
          json_extract(NEW.body,'$.origin.botId'),json_extract(NEW.body,'$.origin.original'),NEW.created_at);
      END;
  `);
}

/** Derived from the append-only log so a Home import rebuilds the same ownership and queue. */
export function addChatTasks(db: Db) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS chat_tasks (
      session_id TEXT PRIMARY KEY, parent TEXT NOT NULL, bot TEXT, original TEXT NOT NULL,
      created_at TEXT NOT NULL, UNIQUE(parent,original)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS tasks_of_chat ON chat_tasks(parent,session_id);
    CREATE TABLE IF NOT EXISTS chat_pending (
      seq INTEGER PRIMARY KEY, session_id TEXT NOT NULL, turn_id TEXT NOT NULL,
      UNIQUE(session_id,turn_id)
    ) STRICT;
    CREATE INDEX IF NOT EXISTS chat_by_turn ON events (session_id,json_extract(body,'$.turnId'))
      WHERE kind IN ('turn_started','chat_pending');
    CREATE TRIGGER IF NOT EXISTS chat_task_created AFTER INSERT ON events
      WHEN NEW.kind='session_created' AND json_extract(NEW.body,'$.origin.kind')='task'
      BEGIN
        INSERT INTO chat_tasks VALUES (NEW.session_id,json_extract(NEW.body,'$.origin.parentSessionId'),
          json_extract(NEW.body,'$.origin.botId'),json_extract(NEW.body,'$.origin.original'),NEW.created_at);
      END;
    CREATE TRIGGER IF NOT EXISTS chat_waiting AFTER INSERT ON events
      WHEN NEW.kind='chat_pending' AND json_extract(NEW.body,'$.notice') IS NULL
      BEGIN
        INSERT INTO chat_pending VALUES (NEW.seq,NEW.session_id,json_extract(NEW.body,'$.turnId'));
      END;
    CREATE TRIGGER IF NOT EXISTS chat_consumed AFTER INSERT ON events WHEN NEW.kind IN ('turn_started','chat_cancel')
      BEGIN
        DELETE FROM chat_pending WHERE session_id=NEW.session_id AND turn_id=json_extract(NEW.body,'$.turnId');
      END;
  `);
}
