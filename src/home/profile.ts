import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import type { ApiKeys } from '../api-keys.js';
import type { ChatTasks } from '../chat-tasks.js';
import type { Db } from '../db.js';
import type { Engine } from '../engine.js';
import { addRoutes, HttpError, ok } from '../http.js';
import type { Orchestrator } from '../multi-agent/orchestrator.js';
import type { Agent } from '../multi-agent/roster.js';
import { Refused } from '../multi-agent/schema.js';
import type { BotDesign } from '../multi-agent/tools.js';
import type { Secrets } from '../secrets.js';
import type { Selection } from '../selection.js';

export const Id = z.string().min(1).max(200).refine((id) => !Object.hasOwn(Object.prototype, id));
const Name = z.string().trim().min(1).max(200);
const Instructions = z.string().max(4000);
const MAX_PROFILE_BYTES = 8 * 1024 * 1024;

function botSchema(selection: z.ZodType<Selection>) {
  const preferences = z.object({
    photo: z.string().max(24000).regex(/^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/).optional(),
    shape: z.enum(['pebble', 'clover', 'trefoil', 'petal', 'ripple', 'tile', 'gem', 'drop', 'bean', 'crest', 'nova', 'drift', 'kite']),
    color: z.enum(['white', 'brown', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'purple', 'pink', 'grey']),
    about: z.string(),
    language: z.string(),
    voice: z.object({ name: z.string(), speed: z.number(), source: z.string().optional(), id: z.string().optional() }),
    tasks: z.array(z.object({ title: z.string(), step: z.string(), progress: z.number() })),
    suggestions: z.array(z.object({ icon: z.string(), label: z.string() })),
    instructions: Instructions.optional(),
    templateId: Id.optional(),
    selection: selection.optional(),
    section: z.string().optional(),
    primary: z.boolean().optional(),
    shared: z.boolean().optional(),
    pinned: z.boolean().optional(),
    hidden: z.boolean().optional(),
  });
  return z.strictObject({ id: Id, name: Name, instructions: Instructions, selection: selection.nullable(), profile: preferences.nullable(), sessionId: Id.optional() });
}

type Bot = z.infer<ReturnType<typeof botSchema>>;
type Preferences = Bot['profile'];
type Row = { revision: number; preferences: string };
type Deps = { db: Db; team: Orchestrator; engine: Engine; tasks: ChatTasks; secrets: Secrets; selection: z.ZodType<Selection> };

export class HomeProfile {
  readonly bots;
  readonly #deps: Deps;

  constructor(deps: Deps) {
    this.#deps = deps;
    this.bots = z.array(botSchema(deps.selection)).max(200);
    deps.db.exec(`
      CREATE TABLE IF NOT EXISTS home_profile (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        revision INTEGER NOT NULL,
        preferences TEXT NOT NULL
      ) STRICT;
    `);
  }

  shared(): boolean {
    return !!this.#deps.db.prepare('SELECT 1 FROM home_profile').get();
  }

  // A visible desktop checks this even when nothing changes. Skip loading bot instructions and task lists.
  revision(): number {
    const { db } = this.#deps;
    const row = db.prepare<[], { revision: number }>('SELECT revision FROM home_profile').get();
    return row?.revision ?? Number(!!db.prepare('SELECT 1 FROM agents LIMIT 1').get());
  }

  read() {
    const { db, team, secrets } = this.#deps;
    const row = db.prepare<[], Row>('SELECT revision, preferences FROM home_profile').get();
    const preferences: Record<string, Preferences> = row ? JSON.parse(row.preferences) : {};
    const bots = team.roster.list().map((agent) => {
      const saved = Object.hasOwn(preferences, agent.id) ? preferences[agent.id] : null;
      const profile = saved ? { ...secrets.redactDeep(saved), id: agent.id, name: agent.name, preview: '', routines: [], computer: { state: 'asleep' } } : null;
      return { ...agent, profile };
    });
    const owners = db.prepare<[], { routine_id: string; bot_id: string }>('SELECT routine_id, bot_id FROM routine_owners').all();
    return {
      revision: row?.revision ?? (bots.length ? 1 : 0),
      bots,
      byBot: Object.fromEntries(bots.map(({ id, sessionId }) => [id, sessionId])),
      botByRoutine: Object.fromEntries(owners.map(({ routine_id, bot_id }) => [routine_id, bot_id])),
    };
  }

  createBot(design: BotDesign): string {
    const { db, team, engine, secrets } = this.#deps;
    return db.transaction(() => {
      const { name, about, instructions } = secrets.redactDeep(design);
      const bots = team.roster.list();
      if (bots.length >= 200) throw new Error('The Bot list is full.');
      if (bots.some(bot => bot.name.toLowerCase() === name.toLowerCase())) {
        throw new Error('A Bot with that name already exists. Ask the user before choosing a different name.');
      }
      const id = `bot-${randomUUID()}`;
      const bot = { id, name, instructions, selection: null };
      if (this.shared()) {
        const current = this.read();
        const profile = {
          about, instructions, shape: 'pebble', color: 'blue', language: 'Auto-detect', voice: { name: '', speed: 1 },
          tasks: [], suggestions: [{ icon: 'clock', label: 'Create a routine' }],
        };
        this.save(current.revision, this.bots.parse([...current.bots, { ...bot, profile }]));
      } else {
        team.roster.addLocal({ ...bot, about, sessionId: engine.createSession(name) });
      }
      return id;
    }).immediate();
  }

  save(revision: number, requested: Bot[]) {
    const { db, team, engine, tasks, secrets } = this.#deps;
    return db.transaction(() => {
      const current = this.read();
      const bots = secrets.redactDeep(requested);
      const withSessions = bots.map((bot) => ({ ...bot, sessionId: bot.sessionId ?? current.byBot[bot.id] }));
      if (current.revision > 0 && isDeepStrictEqual(withSessions, this.bots.parse(current.bots))) return current;
      if (revision !== current.revision) throw new HttpError(409, 'The Bot list changed on another device. Reload it before saving.');
      for (const old of current.bots) {
        if (bots.some((bot) => bot.id === old.id)) continue;
        if (Object.values(current.botByRoutine).includes(old.id)) throw new HttpError(409, 'Remove the routines for this Bot first.');
        const root = engine.view(old.sessionId);
        const queued = db.prepare(`SELECT 1 FROM chat_pending WHERE session_id = ?
          OR session_id IN (SELECT session_id FROM chat_tasks WHERE parent = ?) LIMIT 1`).get(old.sessionId, old.sessionId);
        if (!root || tasks.view(root).status !== 'idle' || queued) throw new HttpError(409, 'Stop this Bot’s current work before removing it.');
      }
      const roster: Agent[] = withSessions.map(({ id, name, profile, instructions, selection, sessionId }) => {
        if (current.byBot[id] && current.byBot[id] !== sessionId) throw new HttpError(409, 'This Bot already has a different chat.');
        if (sessionId && !current.byBot[id] && engine.view(sessionId)?.origin.kind !== 'chat') throw new HttpError(400, 'No such chat session.');
        return { id, name, about: profile?.about, instructions, selection, sessionId: sessionId ?? engine.createSession(name) };
      });
      try {
        team.syncRoster(roster);
      } catch (error) {
        // The desktop treats a 409 as a possible revision conflict. Preserve the queue instructions.
        if (error instanceof Refused && error.kind === 'queued') throw new HttpError(422, error.message);
        if (error instanceof Refused) throw new HttpError(error.kind === 'conflict' ? 409 : 400, error.message);
        throw error;
      }
      const preferences = Object.fromEntries(bots.map(({ id, profile }) => [id, profile]));
      db.prepare('INSERT OR REPLACE INTO home_profile (singleton, revision, preferences) VALUES (1, ?, ?)').run(revision + 1, JSON.stringify(preferences));
      return this.read();
    }).immediate();
  }
}

export function addProfileRoutes(server: Server, profile: HomeProfile, keys: ApiKeys) {
  const Update = z.strictObject({ revision: z.int().nonnegative(), bots: profile.bots });
  addRoutes(server, [
    ['POST', '/v1/home/avatar', async (request) => {
      const { prompt } = await request.body(z.strictObject({ prompt: z.string().trim().min(1).max(600) }));
      const key = keys.find({ kind: 'openai', apiKeyName: 'OPENAI_API_KEY' });
      if (!key) throw new HttpError(409, 'Add an OpenAI API key in Settings to generate a picture.');
      const signal = AbortSignal.any([request.signal, AbortSignal.timeout(120_000)]);
      return ok(await generateAvatar(prompt, key.value, signal));
    }],
    ['GET', '/v1/home/revision', () => ok({ revision: profile.revision() })],
    ['GET', '/v1/home/profile', () => ok(profile.read())],
    ['PUT', '/v1/home/profile', async (request) => {
      const { revision, bots } = await request.body(Update, MAX_PROFILE_BYTES);
      await request.canStoreText();
      return ok(profile.save(revision, bots));
    }],
  ]);
}

async function generateAvatar(prompt: string, key: string, signal: AbortSignal) {
  const failed = new HttpError(502, 'OpenAI could not generate a picture. Check your API access or try another description.');
  const response = await fetch('https://api.openai.com/v1/images/generations', {
    method: 'POST', redirect: 'error', signal,
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: 'gpt-image-1.5', size: '1024x1024', quality: 'low', output_format: 'jpeg',
      prompt: `Create a square profile picture. Center the subject for a circular crop. No lettering. ${prompt}`,
    }),
  }).catch(() => { throw failed; });
  if (!response.ok) throw failed;
  const result = z.object({ data: z.tuple([z.object({ b64_json: z.string().max(8_000_000).regex(/^\/9j\/[A-Za-z0-9+/]+=*$/) })]) })
    .safeParse(await response.json().catch(() => null));
  if (!result.success) throw failed;
  return { image: result.data.data[0].b64_json };
}
