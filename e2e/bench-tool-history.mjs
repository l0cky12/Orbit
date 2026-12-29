// node e2e/bench-tool-history.mjs <baseline-checkout>/app/src/native/events.ts <turns> <batch> [cpu-rate]
import assert from 'node:assert/strict';
import { createRequire } from 'node:module';
import { resolve } from 'node:path';

const [, , baseline, turns, batch, rate] = process.argv;
const { build } = createRequire(new URL('../app/package.json', import.meta.url))('vite');
async function bundle(path) {
  const [{ output }] = await build({
    configFile: false,
    logLevel: 'error',
    build: { lib: { entry: resolve(path), formats: ['es'] }, write: false, minify: false },
  });
  assert.ok(output.length === 1 && output[0].type === 'chunk', `Expected one module for ${path}`);
  return 'data:text/javascript;base64,' + Buffer.from(output[0].code).toString('base64');
}
const modules = await Promise.all([baseline, 'app/src/native/events.ts'].map(bundle));

async function measure({ modules, turns, batch }) {
  const folds = await Promise.all(modules.map((url) => import(url)));
  const events = [];
  const add = (kind, props) => events.push({ kind, seq: events.length + 1, at: '2026-12-23T00:00:00Z', ...props });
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
  const samples = [[], []];
  const repeats = turns <= 20 ? 50 : 1;
  for (let round = 0; round <= 6; round++) {
    const results = [];
    for (const index of round % 2 ? [0, 1] : [1, 0]) {
      const { addEvents, emptyChat } = folds[index];
      let chat;
      const start = performance.now();
      for (let run = 0; run < repeats; run++) {
        chat = emptyChat;
        for (let i = 0; i < events.length; i += batch) chat = addEvents(chat, events.slice(i, i + batch));
      }
      if (round) samples[index].push((performance.now() - start) / repeats);
      results.push(JSON.stringify(chat));
    }
    if (results[0] !== results[1]) throw new Error('Replay mismatch');
  }
  return samples;
}

const args = { modules, turns: Number(turns), batch: Number(batch) };
assert.ok(args.turns > 0 && args.batch > 0);
if (rate) {
  const { chromium } = await import('@playwright/test');
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage();
    const session = await page.context().newCDPSession(page);
    await session.send('Emulation.setCPUThrottlingRate', { rate: Number(rate) });
    console.log(await page.evaluate(measure, args));
  } finally {
    await browser.close();
  }
} else {
  console.log(await measure(args));
}
