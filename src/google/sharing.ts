import { existsSync, readFileSync } from 'node:fs';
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
  constructor({ label }: Recipient) {
    super(
      `Not sent: this conversation holds data from your Google apps, and Orbit does not share Google data with ${label}. ` +
        `To go on, allow ${label} under Google data sharing in Connect apps, choose a model provider that is allowed, or start a new chat.`,
    );
  }
}

export const hiddenGoogleNote = ({ label }: Recipient) =>
  `The user's Google apps in Orbit (Gmail, Calendar, Drive and the others) are not shared with ${label}, which runs this conversation, so their tools are left out. ` +
  `If the user asks for something from them, say that they can allow ${label} under Google data sharing in Connect apps, or choose a model provider that is allowed.`;

const Saved = z.object({ decisions: z.record(z.string(), z.boolean()) });
export const SharingChange = z.strictObject({ recipient: z.string().min(1).max(200), allowed: z.boolean() });

const GOOGLE_CALL = googleToolPrefixes.map((prefix) => `json_extract(body, '$.tool') GLOB '${prefix}*'`).join(' OR ');

/**
 * Decides which AI providers may receive data from Orbit's built-in Google services, and which sessions hold such data.
 * A decision names a provider kind and the server it sends to, so a changed server needs a new decision.
 */
export class GoogleSharing implements GoogleGate {
  readonly #path: string;
  readonly #recipients: Recipients;
  readonly #decisions: Map<string, boolean>;
  readonly #own;
  readonly #links;

  constructor(deps: { home: string; db: Db; recipients: Recipients }) {
    this.#path = join(deps.home, 'google-sharing.json');
    this.#recipients = deps.recipients;
    const current = new Set(deps.recipients.recipients().list.map(({ id }) => id));
    const saved = Object.entries(this.#read());
    this.#decisions = new Map(saved.filter(([id]) => current.has(id)));
    if (this.#decisions.size !== saved.length) this.#write();
    const { db } = deps;
    createTables(db);
    this.#own = db.prepare<{ id: string }, number>(`
      SELECT 1 FROM events WHERE session_id = @id AND (
        (kind = 'session_created' AND (json_extract(body, '$.origin.restrictedRead') = 1
          OR (json_extract(body, '$.origin.kind') = 'trigger' AND json_extract(body, '$.origin.source') = 'gmail')))
        OR (kind = 'tool_call' AND json_extract(body, '$.access') != 'rejected' AND (${GOOGLE_CALL}))
        OR (kind IN ('segment_started', 'turn_started', 'assistant_message', 'tool_result') AND json_extract(body, '$.google') = 1)
      ) LIMIT 1`).pluck();
    this.#links = db.prepare<{ id: string }, string>(`
      SELECT json_extract(body, '$.origin.parentSessionId') FROM events WHERE session_id = @id AND kind = 'session_created'
      UNION SELECT parent_session FROM subagents WHERE session_id = @id
      UNION SELECT session_id FROM subagents WHERE parent_session = @id
      UNION SELECT session_id FROM room_members WHERE room_id IN (
        SELECT room_id FROM room_members WHERE session_id = @id
        UNION SELECT json_extract(body, '$.origin.roomId') FROM events WHERE session_id = @id AND kind = 'session_created')
      UNION SELECT session_id FROM agents WHERE EXISTS (SELECT 1 FROM agent_inbox WHERE session_id = @id AND kind = 'teammate')
        OR EXISTS (SELECT 1 FROM events WHERE session_id = @id AND kind = 'tool_call' AND json_extract(body, '$.tool') = 'read_transcript')`).pluck();
  }

  overview() {
    const { list, defaultId } = this.#recipients.recipients();
    return { recipients: list.map(({ id, label }) => ({ id, label, allowed: this.#decisions.get(id) === true })), defaultId };
  }

  change({ recipient, allowed }: z.infer<typeof SharingChange>) {
    if (!this.#recipients.recipients().list.some(({ id }) => id === recipient)) throw new HttpError(404, 'There is no such AI provider on this computer.');
    this.#decisions.set(recipient, allowed);
    this.#write();
    return this.overview();
  }

  refused(selection: Selection | null, voiceCall?: VoiceCall): Recipient | null {
    const recipient = this.#recipients.recipient(selection, voiceCall);
    return recipient === null || this.#decisions.get(recipient.id) === true ? null : recipient;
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

  #read(): Record<string, boolean> {
    if (!existsSync(this.#path)) return {};
    try {
      return Saved.parse(JSON.parse(readFileSync(this.#path, 'utf8'))).decisions;
    } catch {
      return {};
    }
  }

  #write(): void {
    writePrivateJson(this.#path, { decisions: Object.fromEntries(this.#decisions) });
  }
}

export function addGoogleSharingRoutes(server: Server, sharing: GoogleSharing) {
  addRoutes(server, [
    ['GET', '/v1/google/sharing', () => ok(sharing.overview())],
    ['PUT', '/v1/google/sharing', async (request) => ok(sharing.change(await request.body(SharingChange)))],
  ]);
}
