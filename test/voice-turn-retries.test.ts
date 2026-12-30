import { join } from 'node:path';
import { it, vi } from 'vitest';
import { openDatabase } from '../src/db.js';
import { Engine } from '../src/engine.js';
import { VoiceCalls } from '../src/voice-calls/calls.js';
import { Cast, gate } from './cast.js';
import { closeLater, makeHome, Session, startInProcess, until } from './helpers.js';

async function voice() {
  const home = makeHome();
  const gates = new Map<string, ReturnType<typeof gate>>();
  const cast = new Cast(async ({ heard, request }) => {
    if (request.system.startsWith('You write the report')) return 'Report';
    const text = [...gates.keys()].find(key => heard.endsWith(key));
    if (text) await gates.get(text)!.opened;
    return 'Answered.';
  });
  const { api } = await startInProcess(home, cast);
  const chat = await Session.create(api);
  const { callId } = await api.call<{ callId: string }>('POST', `/v1/sessions/${chat.id}/voice-calls`, { voiceCall: 'standard' });
  const path = `/v1/voice-calls/${callId}`;
  const db = closeLater(openDatabase(join(home.path, 'agentd.sqlite')));
  const events = db.prepare<[string], { kind: string; status: string | null }>(
    "SELECT kind, json_extract(body,'$.status') AS status FROM events WHERE json_extract(body,'$.turnId')=? AND kind IN ('turn_started','turn_ended') ORDER BY seq");
  const post = (turnId: string, aside = false) => api.call('POST', path + '/turns', { turnId, text: turnId, aside });
  return {
    post, chat, end: () => api.call('POST', path + '/end', {}),
    events: (id: string) => events.all(id),
    async hold(id: string, aside = false) {
      const held = gate();
      gates.set(id, held);
      await post(id, aside);
      const scene = await until('the answer to start', () => cast.scenes.find(s => s.heard.endsWith(id)));
      return { release: held.open, signal: scene.signal };
    },
  };
}

it.for([false, true])('acknowledges current and delayed retries without stopping the answer (aside=%s)', async (aside, { expect }) => {
  const call = await voice();
  if (aside) await call.hold('main');
  for (const id of ['first', 'second']) {
    const reply = await call.hold(id, aside);
    try {
      expect(await call.post('first', aside)).toEqual({ result: 'started' });
      expect(reply.signal.aborted).toBe(false);
    } finally {
      reply.release();
    }
    await until('the answer to finish', () => call.events(id).length >= 2);
    expect(call.events(id)).toEqual([{ kind: 'turn_started', status: null }, { kind: 'turn_ended', status: 'completed' }]);
  }
  await call.end();
});

it.for([false, true])('answers what was said before a hangup and refuses what comes after it, also while an answer stops (aside=%s)', async (aside, { expect }) => {
  const call = await voice();
  const main = aside ? await call.hold('main') : undefined;
  await call.hold('answer', aside);
  // Hold cancellation after the engine records the stop but before its promise settles.
  const stopped = gate();
  const resume = gate();
  const stop = Engine.prototype.stopTurn;
  const pending = vi.spyOn(Engine.prototype, 'stopTurn').mockImplementationOnce(async function (this: Engine, ...args) {
    const result = await stop.apply(this, args);
    stopped.open();
    await resume.opened;
    return result;
  });
  const end = vi.spyOn(VoiceCalls.prototype, 'end');
  try {
    const interrupt = call.post('replacement', aside).catch((e: unknown) => String(e));
    await stopped.opened;
    const hangup = call.end();
    await until('hangup to begin', () => end.mock.calls.length);
    await expect(call.post('late')).rejects.toThrow(/404.*ended/);
    const before = await call.chat.events();
    resume.open();
    await hangup;
    expect(before.some(e => e.kind === 'call_ended')).toBe(false);
    expect(await interrupt).toEqual({ result: 'started' });
    main?.release();
    const events = await until('one report', async () => {
      const all = await call.chat.events();
      return all.some(e => e.kind === 'call_report') && all;
    });
    expect(call.events('replacement')).toEqual([{ kind: 'turn_started', status: null }, { kind: 'turn_ended', status: 'completed' }]);
    expect(call.events('late')).toEqual([]);
    const kinds = events.map(e => e.kind);
    expect(kinds.slice(0, 2)).toEqual(['session_created', 'call_ended']);
    expect(kinds.at(-1)).toBe('call_report');
    expect(events.flatMap(e => e.kind === 'call_result' ? [`${e.turnId} ${e.status}`] : []).sort()).toEqual([...(aside ? ['main completed'] : []), 'replacement completed']);
  } finally {
    resume.open();
    pending.mockRestore();
    end.mockRestore();
  }
});
