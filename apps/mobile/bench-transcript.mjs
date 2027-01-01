// From the repo root after npm ci here and in apps/mobile:
// base=$(mktemp apps/mobile/src/state/baseline-XXXXXX.ts)
// git show 3a2e11e:apps/mobile/src/state/transcript.ts > "$base"
// flock /tmp/skydocked-hunt.lock node --import tsx apps/mobile/bench-transcript.mjs "$base" 5000
// rm "$base"
// For the full client path, use a baseline of state/chat.ts instead and append --chat.
// Both modes exclude network and rendering. The default starts with decoded SSE text.
import assert from 'node:assert/strict';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { AgentEvent } from './src/api/schema.ts';
import { sseReader } from './src/api/sse.ts';
import * as candidate from './src/state/transcript.ts';

const baseline = await import(pathToFileURL(resolve(process.argv[2])));
const turns = Number(process.argv[3]);
if (!Number.isSafeInteger(turns) || turns < 1) throw new Error('Expected a positive turn count');

const events = [];
function add(kind, body) {
  events.push({ kind, seq: events.length + 1, at: '2026-12-23T00:00:00Z', ...body });
}
add('session_created', { title: 'Review' });
for (let i = 0; i < turns; i++) {
  const turn = { turnId: 'turn-' + i };
  const call = { ...turn, callId: 'call-' + i };
  const approval = i % 2 === 0;
  add('turn_started', { ...turn, text: 'Review report ' + i });
  add('assistant_message', { ...turn, model: 'fake', content: [{ type: 'tool_use' }] });
  add('tool_call', { ...call, tool: 'read_file', input: { path: 'report.md' }, access: approval ? 'needs_approval' : 'safe' });
  if (approval) {
    add('waiting_approval', { ...call, reason: 'Manual approval' });
    add('approval_decided', { ...call, decision: 'approve' });
  }
  add('tool_started', call);
  add('tool_result', { ...call, status: 'ok', output: 'Read report ' + i });
  add('assistant_message', { ...turn, model: 'fake', content: [{ type: 'text', text: 'Done ' + i }] });
  add('turn_ended', { ...turn, status: 'completed', reason: '' });
}

const frames = events.map(e => 'id: ' + e.seq + '\nevent: ' + e.kind + '\ndata: ' + JSON.stringify(e) + '\n\n').join('');
if (process.argv[4] === '--chat') {
  await benchChat();
} else {
  const chunks = frames.match(/[\s\S]{1,16384}/g);
  const parse = data => AgentEvent.parse(JSON.parse(data));
  const batches = chunks.map(sseReader()).map(batch => batch.map(parse));
  const repeats = turns <= 20 ? 50 : 1;
  console.log({ turns, events: events.length, chunks: chunks.length, repeats });
  let expected;
  for (const phase of ['fold', 'sse']) {
    const times = [[], []];
    for (let round = 0; round < 9; round++) {
      for (const index of round % 2 ? [1, 0] : [0, 1]) {
        const { emptyTranscript, addEvents } = [baseline, candidate][index];
        let state;
        const start = performance.now();
        for (let run = 0; run < repeats; run++) {
          const read = sseReader();
          state = emptyTranscript;
          for (const batch of phase === 'fold' ? batches : chunks) {
            state = addEvents(state, phase === 'fold' ? batch : read(batch).map(parse));
          }
        }
        const elapsed = (performance.now() - start) / repeats;
        if (round >= 2) times[index].push(elapsed);
        const output = JSON.stringify(state);
        expected ??= output;
        if (state.entries.length !== turns * 3 || state.lastSeq !== events.length || output !== expected) {
          throw new Error('Transcript mismatch');
        }
      }
    }
    for (const [index, samples] of times.entries()) {
      samples.sort((a, b) => a - b);
      console.log(phase, index ? 'candidate' : 'baseline', 'ms (min, median, max)', [samples[0], samples[3], samples[6]]);
    }
  }
}

async function benchChat() {
  const { DaemonClient } = await import('./src/api/client.ts');
  const { createUnsent } = await import('./src/state/connection.ts');
  const { eventStream, fakeFetch, json, memoryVault, randomBytes } = await import('./test/helpers.ts');
  const current = await import('./src/state/chat.ts');
  const bytes = new TextEncoder().encode(frames);
  const session = { id: 's', title: 'Review', origin: { kind: 'chat' }, status: 'idle', lastSeq: events.length };
  let expected;

  async function run({ createChat }, chunks) {
    const response = eventStream(chunks);
    const { fetch } = fakeFetch(req => req.url.endsWith('/stream') ? response : json(session));
    const client = new DaemonClient({ url: 'https://bench.test', token: 'test', fetch, randomBytes });
    const chat = createChat({ client, sessionId: session.id, unsent: createUnsent(memoryVault()) });
    let notifications = 0;
    const ready = new Promise((resolve, reject) => {
      chat.store.subscribe(() => {
        notifications++;
        const state = chat.store.get();
        if (state.problem || state.link !== 'live') reject(new Error(state.problem ?? 'Unexpected reconnect'));
        if (state.phase === 'ready') resolve(state);
      });
    });
    const start = performance.now();
    try {
      chat.resume();
      const state = await ready;
      const ms = performance.now() - start;
      assert.equal(state.transcript.entries.length, turns * 3);
      assert.equal(state.transcript.lastSeq, events.length);
      expected ??= state;
      assert.deepStrictEqual(state, expected);
      return { ms, notifications };
    } finally {
      chat.pause();
    }
  }

  for (const size of [4096, 16384]) {
    const chunks = [];
    for (let i = 0; i < bytes.length; i += size) chunks.push(bytes.subarray(i, i + size));
    console.log({ turns, events: events.length, bytes: bytes.length, size, chunks: chunks.length });
    const samples = [[], []];
    for (let round = 0; round < 9; round++) {
      for (const [index, side] of [baseline, current].entries()) {
        const sample = await run(side, chunks);
        if (round >= 2) samples[index].push(sample);
      }
    }
    for (const [index, runs] of samples.entries()) {
      const summary = key => {
        const sorted = runs.map(run => run[key]).sort((a, b) => a - b);
        return [sorted[0], sorted[3], sorted[6]];
      };
      console.log(index ? 'candidate' : 'baseline', '7 runs (min, median, max)', {
        ms: summary('ms'), notifications: summary('notifications'),
      });
    }
  }
}
