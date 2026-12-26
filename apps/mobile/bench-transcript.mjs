// From the repo root after npm ci here and in apps/mobile:
// base=$(mktemp apps/mobile/src/state/baseline-XXXXXX.ts)
// git show 3a2e11e:apps/mobile/src/state/transcript.ts > "$base"
// flock /tmp/orbit-hunt.lock node --import tsx apps/mobile/bench-transcript.mjs "$base" 5000
// rm "$base"
// Measures replay from decoded SSE text, excluding network and rendering.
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
