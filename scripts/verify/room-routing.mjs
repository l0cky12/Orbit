// Opt-in live evaluation. Run after npm run build with a signed-in Codex CLI.
// Only the selector sees the model. Scripted Bot replies keep the history reproducible.
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { ApiClient } from '../../dist/client.js';
import { CliProvider } from '../../dist/cli-provider.js';
import { CliRunner } from '../../dist/cli-runner.js';
import { startDaemon } from '../../dist/daemon.js';
import { openKeychain } from '../../dist/keychain.js';
import { ROUTING_SYSTEM } from '../../dist/multi-agent/room-routing.js';
import { findCliTool } from '../../dist/providers.js';

const home = mkdtempSync(join(tmpdir(), 'skydocked-routing-'));
const model = new CliProvider(findCliTool('codex-cli'), new CliRunner(home), { effort: 'low' });
const roles = {
  Tara: 'Write and revise articles, announcements and press releases.',
  Sal: 'Develop software, write Python and debug automations.',
  Rin: 'Gather sources, research claims and check forecasts.',
  Lou: 'Review technical white papers, edit them for clarity and check grammar.',
};
const replies = { Tara: 'Our new reporting system launches next week.', Rin: 'Two studies found a 12% gain.' };
let calls = 0;
const provider = {
  async complete(request, signal) {
    if (request.system === ROUTING_SYSTEM) {
      assert.equal(request.allowTools, false);
      assert.deepEqual(request.tools, []);
      calls++;
      return model.complete(request, signal);
    }
    const name = /You are (\w+)\./.exec(request.system)?.[1];
    const text = request.allowTools ? replies[name] ?? 'Done.' : '{}';
    return { content: [{ type: 'text', text }], stopReason: 'end_turn', stopDetail: 'end_turn', model: 'scripted', usage: { contextTokens: 0, outputTokens: 0 } };
  },
};

async function evaluate(api) {
  const names = Object.keys(roles);
  const agents = await Promise.all(names.map(async (name) => ({
    id: name, name, about: roles[name], instructions: `You are ${name}.`, sessionId: (await api.call('POST', '/v1/sessions', {})).id,
  })));
  await api.call('PUT', '/v1/agents', { agents });
  let room;
  async function check(text, expected, mentions = false) {
    const before = calls;
    const base = '/v1/rooms/' + room.id;
    const id = crypto.randomUUID();
    const start = Date.now();
    await api.call('POST', base + '/messages', { text, id });
    do {
      assert.ok(Date.now() - start < 25_000, 'room did not settle');
      await sleep(50);
      room = (await api.call('GET', base)).room;
    } while (room.routing || room.members.some(({ status }) => status !== 'idle'));
    const actual = room.messages.filter((m) => m.kind === 'agent' && m.requestId === id).map((m) => m.authorName).sort();
    console.log(JSON.stringify({ text, actual, ms: Date.now() - start, calls: calls - before }));
    assert.equal(calls - before, mentions ? 0 : 1);
    if (expected) assert.deepEqual(actual, expected);
    else assert.equal(actual.length, 1);
  }
  for (const members of [names, names.toReversed(), [...names.slice(2), ...names.slice(0, 2)]]) {
    room = (await api.call('POST', '/v1/rooms', { title: 'Launch', members })).room;
    await check('Will it rain in Austin tomorrow?', ['Rin']);
  }
  await check('Write me a Python script to count visits.', ['Sal']);
  await check('Research the effect of the new reporting system.', ['Rin']);
  await check('Turn those findings into an article.', ['Tara']);
  await check('Make that shorter.', ['Tara']);
  await check('Proofread my technical white paper.', ['Lou']);
  await check('I need a Python script and a separate press release.', ['Sal', 'Tara']);
  await check('Can you help?', null);
  await check('@Tara Will it rain in Austin tomorrow?', ['Tara'], true);
  await check('@Sal @Rin @Sal check the results', ['Rin', 'Sal'], true);
}

let daemon;
try {
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  daemon = await startDaemon(home, { provider, openVault: () => openKeychain({ home, backend: 'encrypted-file' }) });
  await evaluate(new ApiClient(daemon.url, daemon.token));
} finally {
  await daemon?.stop();
  rmSync(home, { recursive: true, force: true });
}
