import { readFileSync } from 'node:fs';
import type { Server } from 'node:http';
import { join } from 'node:path';
import { z } from 'zod';
import { writePrivateJson } from '../config.js';
import type { Db } from '../db.js';
import { addRoutes, HttpError, ok } from '../http.js';
import { createTables } from '../multi-agent/schema.js';
import type { Recipient } from '../providers.js';
import type { Selection } from '../selection.js';
import type { VoiceCall } from '../voice/call-mode.js';
import { googleToolPrefixes } from './services.js';

type Recipients = {
  recipient(selection: Selection | null, voiceCall?: VoiceCall): Recipient | null;
  recipients(): { list: Recipient[]; defaultId: string | null };
};

/** What the engine asks before a model call. */
export type GoogleGate = {
  /** The recipient of this choice when it may not receive Google data, and null when it may. */
  refused(selection: Selection | null, voiceCall?: VoiceCall): Recipient | null;
  /** Whether the session, or a session that passed text to it, holds data from a built-in Google service. */
  holdsGoogleData(sessionId: string): boolean;
};

/** A model call that was not sent, because it carries Google data that its recipient may not receive. */
export class GoogleDataWithheld extends Error {
  constructor(recipient: Recipient) {
    super(
      `Skydocked stopped this request because it may contain Google data and you haven’t allowed sharing with ${recipient.label}. ` +
        `${sharingGuidance(recipient)} You can also start a new chat without Google data.`,
    );
  }
}

function sharingGuidance({ label, unavailable }: Recipient) {
  return unavailable
    ? 'Choose a provider already allowed under Google data and AI in Apps. For OpenCode, only the configured service can be approved. Choose a model from that service.'
    : `Allow ${label} under Google data and AI in Apps or choose a provider you already allowed.`;
}

export const hiddenGoogleNote = (recipient: Recipient) =>
  `The user's Google apps in Skydocked (Gmail, Calendar, Drive and the others) are not shared with ${recipient.label}, which runs this conversation, so their tools are left out. ` +
  `If the user asks for something from them, explain the following options: ${sharingGuidance(recipient)}`;

export const googleToolRefusal = (recipient: Recipient) =>
  `Not run: Skydocked does not share Google data with ${recipient.label}. Tell the user: ${sharingGuidance(recipient)}`;

type SharingChoices = Map<string, boolean | 'default'>;
const Saved = z.object({
  decisions: z.record(z.string(), z.boolean()),
  defaults: z.array(z.string()).default([]),
});
export const SharingChange = z.strictObject({ recipient: z.string().min(1).max(200), allowed: z.boolean() });

const GOOGLE_CALL = googleToolPrefixes.map((prefix) => `json_extract(body, '$.tool') GLOB '${prefix}*'`).join(' OR ');

// Before this upgrade even the tool list could supply an address for the model to repeat.
const LEGACY_TOOLS = googleToolPrefixes.map((prefix) => `instr(body, '"${prefix}') > 0`).join(' OR ');

const GOOGLE_SOURCE = `
  (kind = 'session_created' AND (json_extract(body, '$.origin.restrictedRead') = 1
    OR (json_extract(body, '$.origin.kind') = 'trigger' AND json_extract(body, '$.origin.source') = 'gmail')))
  OR (kind = 'tool_call' AND json_extract(body, '$.access') != 'rejected' AND (${GOOGLE_CALL}))`;

const GOOGLE_EVENT = `${GOOGLE_SOURCE}
  OR (kind IN ('segment_started', 'turn_started', 'assistant_message', 'tool_result', 'call_ended', 'call_report') AND json_extract(body, '$.google') = 1)`;

export function hasGoogleHistory(db: Db): boolean {
  return !!db.prepare(`SELECT 1 FROM google_legacy_sessions UNION ALL SELECT 1 FROM events WHERE ${GOOGLE_EVENT} LIMIT 1`).get();
}

// Older moves can omit a retired sender's history. A surviving reference cannot
// establish that the sender was free of Google data. 'api' means a user-entered fact.
const TEAMMATE_ID = "substr(dedupe_key, length('teammate:') + 1, 36)";
const LEGACY_SESSIONS = `
  SELECT DISTINCT session_id FROM events WHERE seq >= (
    SELECT min(seq) FROM events WHERE ${GOOGLE_SOURCE} OR (kind = 'segment_started' AND (${LEGACY_TOOLS}))
  ) AND (
    (kind = 'segment_started' AND (${LEGACY_TOOLS}))
    OR (kind IN ('segment_started','turn_started') AND (
      length(json_extract(body, '$.memory')) > 0 OR body LIKE '%Facts you saved in earlier sessions:%'
      OR body LIKE '%Facts saved since this conversation started:%'))
    OR (kind = 'tool_call' AND json_extract(body, '$.tool') IN ('memory_recall', 'read_transcript'))
  )
  UNION
  SELECT source FROM (
    SELECT session_id AS source FROM memories WHERE session_id != 'api'
    UNION SELECT ${TEAMMATE_ID} AS source FROM agent_inbox WHERE kind = 'teammate'
  ) WHERE NOT EXISTS (SELECT 1 FROM events WHERE session_id = source)`;

/** The destination may already be running. Older senders did not include protection markers. */
export function restoreGoogleHistory(db: Db, ids?: string[]) {
  if (!ids) {
    db.exec(`INSERT OR IGNORE INTO google_legacy_sessions (session_id) ${LEGACY_SESSIONS}`);
    return;
  }
  const mark = db.prepare('INSERT OR IGNORE INTO google_legacy_sessions (session_id) VALUES (?)');
  for (const id of ids) mark.run(id);
}

/**
 * Decides which AI providers may receive data from Skydocked's built-in Google services, and which sessions hold such data.
 * A decision names a provider kind and the server it sends to, so a changed server needs a new decision.
 */
export class GoogleSharing implements GoogleGate {
  readonly #path: string;
  readonly #recipients: Recipients;
  readonly #choices: SharingChoices | null;
  readonly #own;
  readonly #links;

  constructor(deps: { home: string; db: Db; recipients: Recipients }) {
    this.#path = join(deps.home, 'google-sharing.json');
    this.#recipients = deps.recipients;
    this.#choices = this.#load();
    const { db } = deps;
    createTables(db);
    // Older chats did not mark facts and transcripts. Once Google data was available, even a
    // later reply without a Google call could quote it. Snapshot only pre-upgrade history.
    db.exec(`
      CREATE TABLE IF NOT EXISTS google_legacy_sessions AS
        ${LEGACY_SESSIONS};
      CREATE UNIQUE INDEX IF NOT EXISTS google_legacy_id ON google_legacy_sessions(session_id);
      CREATE INDEX IF NOT EXISTS google_room_history ON events(json_extract(body, '$.origin.roomId')) WHERE kind = 'session_created';
      CREATE INDEX IF NOT EXISTS google_teammates ON agent_inbox(session_id) WHERE kind = 'teammate';
    `);
    this.#own = db.prepare<{ id: string }, number>(`
      SELECT 1 FROM google_legacy_sessions WHERE session_id = @id
      UNION ALL SELECT 1 FROM events WHERE session_id = @id AND (${GOOGLE_EVENT}) LIMIT 1`).pluck();
    // Room seats and the roster can change. Follow the original sessions in the append-only log
    // and the sender UUID saved in each inbox key (teammate:<session UUID>:<call ID>).
    this.#links = db.prepare<{ id: string }, string>(`
      SELECT json_extract(body, '$.origin.parentSessionId') FROM events WHERE session_id = @id AND kind = 'session_created'
      UNION SELECT json_extract(body, '$.origin.during') FROM events WHERE session_id = @id AND kind = 'session_created'
      UNION SELECT parent_session FROM subagents WHERE session_id = @id
      UNION SELECT session_id FROM subagents WHERE parent_session = @id
      UNION SELECT session_id FROM events WHERE kind = 'session_created' AND json_extract(body, '$.origin.roomId') = (
        SELECT json_extract(body, '$.origin.roomId') FROM events WHERE session_id = @id AND kind = 'session_created')
      UNION SELECT ${TEAMMATE_ID} FROM agent_inbox WHERE session_id = @id AND kind = 'teammate'`).pluck();
  }

  #allowed(id: string): boolean {
    const choice = this.#choices?.get(id);
    return choice === true || choice === 'default';
  }

  overview() {
    const { list, defaultId } = this.#recipients.recipients();
    return { recipients: list.map(({ id, label }) => ({ id, label, allowed: this.#allowed(id) })), defaultId };
  }

  change({ recipient, allowed }: z.infer<typeof SharingChange>) {
    if (!this.#recipients.recipients().list.some(({ id }) => id === recipient)) throw new HttpError(404, 'There is no such AI provider on this computer.');
    if (!this.#choices) throw new HttpError(503, 'Google sharing is off. Check that Skydocked can read and save google-sharing.json, then restart Skydocked.');
    const next = new Map(this.#choices).set(recipient, allowed);
    try {
      this.#write(next);
    } catch {
      throw new HttpError(500, 'Skydocked could not save your choice. Google sharing has not changed. Check that Skydocked can write to its folder and try again.');
    }
    this.#choices.set(recipient, allowed);
    return this.overview();
  }

  refused(selection: Selection | null, voiceCall?: VoiceCall): Recipient | null {
    const recipient = this.#recipients.recipient(selection, voiceCall);
    if (!recipient || this.#allowed(recipient.id)) return null;
    if (recipient.id.startsWith('opencode-cli:') && !this.#recipients.recipients().list.some(({ id }) => id === recipient.id)) {
      return { ...recipient, unavailable: true };
    }
    return recipient;
  }

  holdsGoogleData(sessionId: string): boolean {
    const seen = new Set([sessionId]);
    const waiting = [sessionId];
    for (let id = waiting.pop(); id !== undefined; id = waiting.pop()) {
      if (this.#own.get({ id }) !== undefined) return true;
      for (const next of this.#links.all({ id })) {
        if (next === null || seen.has(next)) continue;
        seen.add(next);
        waiting.push(next);
      }
    }
    return false;
  }

  #load(): SharingChoices | null {
    const choices: SharingChoices = new Map();
    try {
      const saved = Saved.parse(JSON.parse(readFileSync(this.#path, 'utf8')));
      for (const id of saved.defaults) choices.set(id, 'default');
      for (const [id, allowed] of Object.entries(saved.decisions)) choices.set(id, allowed);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'ENOENT')) return null;
    }

    const current = new Set(this.#recipients.recipients().list.map(({ id }) => id));
    const knownKinds = new Set([...choices.keys()].map(id => id.split(':')[0]));
    let changed = false;
    for (const [id, choice] of choices) {
      if (choice !== false && !current.has(id)) {
        choices.set(id, false);
        changed = true;
      }
    }
    for (const id of current) {
      if (!knownKinds.has(id.split(':')[0])) {
        choices.set(id, 'default');
        changed = true;
      }
    }
    if (changed) {
      try {
        this.#write(choices);
      } catch {
        return null;
      }
    }
    return choices;
  }

  #write(choices: SharingChoices): void {
    const decisions: Record<string, boolean> = {};
    const defaults: string[] = [];
    for (const [id, choice] of choices) {
      if (choice === 'default') defaults.push(id);
      else decisions[id] = choice;
    }
    writePrivateJson(this.#path, { decisions, defaults });
  }
}

export function addGoogleSharingRoutes(server: Server, sharing: GoogleSharing) {
  addRoutes(server, [
    ['GET', '/v1/google/sharing', () => ok(sharing.overview())],
    ['PUT', '/v1/google/sharing', async (request) => ok(sharing.change(await request.body(SharingChange)))],
  ]);
}
