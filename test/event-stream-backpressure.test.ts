import { randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { ApiClient } from '../src/client.js';
import { openDatabase } from '../src/db.js';
import { EventLog, type AgentEvent, type EventBody } from '../src/events.js';
import { Secrets } from '../src/secrets.js';
import { makeHome, startInProcess, type Home } from './helpers.js';

// The daemon pings every 15 s. A replay that has to wait for that ping has stalled.
const STALL_LIMIT_MS = 5_000;
const TURNS = 500;
const RESULT_UNITS = 8_192;
const wire = (event: AgentEvent) => `id: ${event.seq}\nevent: ${event.kind}\ndata: ${JSON.stringify(event)}\n\n`;

/** A 500-turn chat with seven events per turn and an 8,192-unit mixed-language tool result in each, as one daemon holds it after a long day. */
function seedLongChat(home: Home): { sessionId: string; events: AgentEvent[] } {
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  try {
    const log = new EventLog(db, new Secrets({}));
    const sessionId = randomUUID();
    const usage = { contextTokens: 1000, outputTokens: 84 };
    const bodies: EventBody[] = [{ kind: 'session_created', title: 'Un très long café 東京', origin: { kind: 'chat' } }];
    for (let turn = 0; turn < TURNS; turn++) {
      const turnId = `turn-${turn}`;
      const callId = `file-${turn}`;
      const input = { path: `folder/item-${turn}.log` };
      const line = `Update café 東京 🌞 ${turn} status bla${turn * 3}\r\n`;
      bodies.push(
        { kind: 'turn_started', turnId, text: `Read item ${turn} and give me the short version.`, context: '' },
        { kind: 'assistant_message', turnId, model: 'fake', stopReason: 'tool_use', usage, content: [{ type: 'tool_use', id: callId, name: 'read_file', input }] },
        { kind: 'tool_call', turnId, callId, tool: 'read_file', input, access: 'safe' },
        { kind: 'tool_started', turnId, callId },
        { kind: 'tool_result', turnId, callId, status: 'ok', output: line.repeat(Math.ceil(RESULT_UNITS / line.length)).slice(0, RESULT_UNITS) },
        { kind: 'assistant_message', turnId, model: 'fake', stopReason: 'end_turn', usage, content: [{ type: 'text', text: `This is report ${turn} for today.` }] },
        { kind: 'turn_ended', turnId, status: 'completed', reason: '' },
      );
    }
    log.append(sessionId, bodies);
    return { sessionId, events: log.read(sessionId) };
  } finally {
    db.close();
  }
}

async function start() {
  const home = makeHome();
  const seeded = seedLongChat(home);
  const { daemon, api } = await startInProcess(home);
  return { ...seeded, api, daemon };
}

async function replay(api: ApiClient, sessionId: string | null, after: number, last: number): Promise<{ events: AgentEvent[]; ms: number }> {
  const stop = new AbortController();
  const events: AgentEvent[] = [];
  const started = performance.now();
  const timer = setTimeout(() => stop.abort(), STALL_LIMIT_MS);
  try {
    for await (const event of api.events(sessionId, after, stop.signal)) {
      events.push(event);
      if (event.seq >= last) break;
    }
  } catch (error) {
    if (!stop.signal.aborted) throw error;
  } finally {
    clearTimeout(timer);
    stop.abort();
  }
  return { events, ms: performance.now() - started };
}

describe('event streams under a large non-ASCII backlog', () => {
  it.each([
    ['the session stream', (id: string) => id],
    ['the all-sessions stream', () => null],
  ])('replays %s without waiting for a heartbeat', async (_name, pick) => {
    const { api, sessionId, events } = await start();
    const last = events.at(-1)!.seq;
    const result = await replay(api, pick(sessionId), 0, last);
    expect(result.events.at(-1)?.seq).toBe(last);
    expect(result.events).toEqual(events);
    expect(result.ms).toBeLessThan(STALL_LIMIT_MS);
  });

  it('sends the same bytes a string frame would, in order, without a ping', async ({ expect }) => {
    const { api, sessionId, events } = await start();
    const last = events.at(-1)!.seq;
    const response = await api.request(`/v1/sessions/${sessionId}/stream`, { signal: AbortSignal.timeout(STALL_LIMIT_MS) });
    const expected = Buffer.from(events.map(wire).join(''));
    const chunks: Buffer[] = [];
    let received = 0;
    try {
      for await (const chunk of response as AsyncIterable<Buffer>) {
        chunks.push(chunk);
        received += chunk.length;
        if (received >= expected.length) break;
      }
    } catch (error) {
      if (received < expected.length) throw error;
    } finally {
      response.destroy();
    }
    expect(events.at(-1)?.seq).toBe(last);
    expect(Buffer.concat(chunks).equals(expected)).toBe(true);
  });

  it('resumes after the last applied cursor, with nothing repeated or skipped', async ({ expect }) => {
    const { api, sessionId, events } = await start();
    const cut = events[Math.floor(events.length * 0.4)]!.seq;
    const last = events.at(-1)!.seq;
    for (const id of [sessionId, null]) {
      const result = await replay(api, id, cut, last);
      expect(result.events.map(({ seq }) => seq)).toEqual(events.filter(({ seq }) => seq > cut).map(({ seq }) => seq));
      expect(result.events[0]?.seq).toBe(cut + 1);
      expect(result.ms).toBeLessThan(STALL_LIMIT_MS);
    }
  });

  it('frees a reader that leaves mid-replay and still serves the next one', async ({ expect }) => {
    const { api, daemon, sessionId, events } = await start();
    const leave = new AbortController();
    let seen = 0;
    await (async () => {
      for await (const event of api.events(sessionId, 0, leave.signal)) {
        seen = event.seq;
        if (seen >= 10) leave.abort();
      }
    })().catch((error: unknown) => {
      if (!leave.signal.aborted) throw error;
    });
    expect(seen).toBeGreaterThanOrEqual(10);
    expect(seen).toBeLessThan(events.at(-1)!.seq);
    const again = await replay(api, sessionId, 0, events.at(-1)!.seq);
    expect(again.events).toEqual(events);
    const stopped = performance.now();
    await daemon.stop();
    expect(performance.now() - stopped).toBeLessThan(STALL_LIMIT_MS);
  });
});
