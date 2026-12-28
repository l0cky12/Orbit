import { join } from 'node:path';
import { expect, it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { initHome } from '../src/home/account.js';
import { createTables } from '../src/multi-agent/schema.js';
import { makeHome, startInProcess, type Home } from './helpers.js';

const email = 'owner@example.com';
const password = 'an isolated test account';
const bot = { id: 'kip', name: 'Kip', instructions: 'Keep notes.', selection: null, profile: null };
const keptChat = 'chat-kept';

type Spec = { id: string; origin?: { kind: string } | null; turns: { persona?: unknown }[]; personaFirst?: boolean };
type Worker = { id: string; parent: string; session: string };

// Writes the chat history straight into the source database, one marker sentence per session.
function seed(home: Home, sessions: Spec[], workers: Worker[] = []) {
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  try {
    const write = db.prepare('INSERT INTO events(session_id,kind,body,created_at) VALUES (?,?,?,?)');
    const save = (session: string, body: Record<string, unknown>) => write.run(session, body.kind, JSON.stringify(body), '2026-01-01T00:00:00.000Z');
    const created = (id: string, origin: Spec['origin']) => origin !== null && save(id, { kind: 'session_created', title: id, origin });
    const turns = ({ id, turns }: Spec) => turns.forEach(({ persona }, i) => {
      const turnId = `${id}-turn-${i}`;
      save(id, { kind: 'turn_started', turnId, text: `Question from ${id}`, context: '', ...(persona !== undefined && { persona }) });
      save(id, { kind: 'assistant_message', turnId, content: [{ type: 'text', text: `Marker answer from ${id}` }], model: 'fake', stopReason: 'end_turn', usage: { contextTokens: 5, outputTokens: 5 } });
      save(id, { kind: 'turn_ended', turnId, status: 'completed', reason: '' });
    });
    for (const spec of sessions) {
      const origin = spec.origin === undefined ? { kind: 'chat' } : spec.origin;
      if (spec.personaFirst) turns(spec);
      created(spec.id, origin);
      if (!spec.personaFirst) turns(spec);
    }
    createTables(db);
    const insert = db.prepare("INSERT INTO subagents(id,parent_session,call_id,session_id,title,chain_id,status,created_at) VALUES (?,?,?,?,?,'chain','completed','2026-01-01T00:00:00.000Z')");
    for (const worker of workers) {
      created(worker.session, { kind: 'subagent' });
      turns({ id: worker.session, turns: [{}] });
      insert.run(worker.id, worker.parent, 'call-' + worker.id, worker.session, worker.id);
    }
  } finally {
    db.close();
  }
}

const named = (id = 'kip') => ({ persona: { id, instructions: 'Keep notes.' } });

async function runMove(sessions: Spec[], workers: Worker[] = [], options: { dropFirstReply?: boolean } = {}) {
  const local = makeHome();
  seed(local, sessions, workers);
  const remote = makeHome();
  const { account } = await initHome(remote.path, email, password, 0);
  const source = await startInProcess(local);
  const destination = await startInProcess(remote);
  const server = destination.daemon.homeUrl!;
  const login = await fetch(server + '/v1/home/login', { method: 'POST', body: JSON.stringify({ email, password }) });
  const { token } = (await login.json()) as { token: string };
  const request = { server, token, accountId: account.id, bots: [bot], byBot: { [bot.id]: keptChat }, botByRoutine: {} };
  const real = globalThis.fetch;
  const uploads: string[] = [];
  const spy = vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
    if (options.dropFirstReply && String(url).endsWith('/cancel')) throw new Error('offline');
    const reply = await real(url, init);
    if (!String(url).endsWith('/import')) return reply;
    uploads.push(String(init?.body));
    if (options.dropFirstReply && uploads.length === 1) {
      await reply.text();
      throw new Error('offline after commit');
    }
    return reply;
  });
  try {
    if (options.dropFirstReply) await expect(source.api.call('POST', '/v1/home/move', request)).rejects.toThrow(/retry|try again/i);
    expect(await source.api.call('POST', '/v1/home/move', request)).toEqual({ ok: true });
  } finally {
    spy.mockRestore();
  }
  const db = openDatabase(join(remote.path, 'agentd.sqlite'));
  try {
    const arrived = db.prepare<[], { session_id: string }>('SELECT DISTINCT session_id FROM events ORDER BY session_id').all().map((row) => row.session_id);
    const workersArrived = db.prepare<[], { session_id: string }>('SELECT session_id FROM subagents ORDER BY rowid').all().map((row) => row.session_id);
    const text = db.prepare<[], { body: string }>('SELECT body FROM events').all().map((row) => row.body).join('\n');
    return { arrived, workersArrived, text, uploads: uploads.join('\n') };
  } finally {
    db.close();
  }
}

const kept: Spec = { id: keptChat, turns: [named()] };

it('moves a Bot chat and unnamed history but leaves out other named chats and their helpers', async () => {
  const result = await runMove(
    [
      kept,
      { id: 'retired', turns: [named('old-bot')] },
      { id: 'retired-late-persona', turns: [{}, {}, named('old-bot')] },
      { id: 'retired-out-of-order', turns: [named('old-bot')], personaFirst: true },
      { id: 'unnamed', turns: [{}, {}] },
      { id: 'null-persona', turns: [{ persona: null }] },
      { id: 'persona-without-id', turns: [{ persona: {} }] },
      { id: 'named-non-chat', origin: { kind: 'cron' }, turns: [named('old-bot')] },
      { id: 'named-origin-without-kind', origin: {} as { kind: string }, turns: [named('old-bot')] },
    ],
    [
      { id: 'w1', parent: 'retired', session: 'helper-of-retired' },
      { id: 'w2', parent: 'helper-of-retired', session: 'helper-of-helper' },
      { id: 'w3', parent: keptChat, session: 'helper-of-kept' },
      { id: 'w4', parent: 'unnamed', session: 'helper-of-unnamed' },
      { id: 'w5', parent: 'retired-late-persona', session: 'helper-of-late' },
      { id: 'w6', parent: 'named-non-chat', session: 'helper-of-non-chat' },
    ],
  );
  expect(result.arrived).toEqual([
    keptChat, 'helper-of-kept', 'helper-of-non-chat', 'helper-of-unnamed', 'named-non-chat', 'named-origin-without-kind',
    'null-persona', 'persona-without-id', 'unnamed',
  ]);
  expect(result.workersArrived).toEqual(['helper-of-kept', 'helper-of-unnamed', 'helper-of-non-chat']);
  for (const left of ['retired', 'retired-late-persona', 'retired-out-of-order', 'helper-of-retired', 'helper-of-helper', 'helper-of-late']) {
    expect(result.uploads).not.toContain(left);
    expect(result.text).not.toContain(left);
  }
});

it('does not treat a named history without a creation event as left out', async () => {
  await expect(runMove([kept, { id: 'headless', origin: null, turns: [named('old-bot')] }])).rejects.toThrow(/cancelled/);
});

it('moves everything for a small history with nothing to leave out', async () => {
  const result = await runMove([kept, { id: 'unnamed', turns: [{}] }]);
  expect(result.arrived).toEqual([keptChat, 'unnamed']);
  expect(result.workersArrived).toEqual([]);
});

it('moves just the Bot chat when it is the only history', async () => {
  const result = await runMove([kept]);
  expect(result.arrived).toEqual([keptChat]);
});

it('keeps a left-out chat out of the retried upload after a lost reply', async () => {
  const result = await runMove([kept, { id: 'retired', turns: [named('old-bot')] }, { id: 'unnamed', turns: [{}] }], [{ id: 'w1', parent: 'retired', session: 'helper-of-retired' }], { dropFirstReply: true });
  expect(result.arrived).toEqual([keptChat, 'unnamed']);
  expect(result.uploads).not.toMatch(/retired/);
});
