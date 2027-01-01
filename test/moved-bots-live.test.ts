import { execFileSync } from 'node:child_process';
import { describe, it, onTestFinished } from 'vitest';
import { EncryptedFileKeychain } from '../src/keychain.js';
import { enlist } from './cast.js';
import { FakeClouds, FLY_TOKEN } from './fake-clouds.js';
import { call, makeHome, runEverything, Session, startInProcess, until } from './helpers.js';

const images = (process.env.SKYDOCKED_BOX_TEST_IMAGES ?? '').split(',').filter(Boolean);
const KEY = 'sk-or-canary-model-key-0123456789';
const docker = (...command: string[]) => execFileSync('docker', command, { encoding: 'utf8' }).trim();
const run = (sh: string) => call('run_command', { program: 'sh', args: ['-c', sh] });

/* Runs in the box, because agentd sends a key only to https or to its own computer. It makes the calls that the last message names. */
const MODEL = `
const { appendFileSync } = require('node:fs');
let count = 0;
require('node:http').createServer(async (request, response) => {
  let body = '';
  for await (const chunk of request) body += chunk;
  if (request.method === 'GET') return void response.end('{"data":[]}');
  appendFileSync('/tmp/wire.jsonl', body + '\\n');
  const { messages, tools } = JSON.parse(body);
  const last = messages.findLastIndex(({ role }) => role === 'user');
  const asked = tools?.length ? [...String(messages[last]?.content).matchAll(/^call (\\S+) (.+)$/gm)][messages.slice(last).filter(({ role }) => role === 'tool').length] : undefined;
  const delta = asked ? { tool_calls: [{ index: 0, id: 'call_' + ++count, function: { name: asked[1], arguments: asked[2] } }] } : { content: 'Done there' };
  const part = (choice) => 'data: ' + JSON.stringify({ model: 'served', choices: [{ index: 0, ...choice }] }) + '\\n\\n';
  response.writeHead(200, { 'content-type': 'text/event-stream' }).end(part({ delta, finish_reason: null }) + part({ delta: {}, finish_reason: asked ? 'tool_calls' : 'stop' }) + 'data: [DONE]\\n\\n');
}).listen(9100, '127.0.0.1');`;

/** A real box in a container, with only the cloud API and the model as stand-ins: `SKYDOCKED_BOX_TEST_IMAGES=orbit-box:debian13 npx vitest run test/moved-bots-live.test.ts`. It stops its containers and leaves them, with the label `skydocked.test`. */
describe.skipIf(images.length === 0)('a Bot on a real box', () => {
  for (const image of images) it(`finishes its work there while this computer is off: ${image}`, { timeout: 150_000 }, async ({ expect }) => {
    const token = 'b'.repeat(64);
    const config = JSON.stringify({ workspace: '/workspace', provider: { kind: 'openrouter', model: 'unused', baseURL: 'http://127.0.0.1:9100/v1' } });
    const id = docker('run', '-d', '--label', 'skydocked.test=moved-bots', '--cap-drop', 'ALL', '--security-opt', 'seccomp=unconfined', '--security-opt', 'apparmor=unconfined', '--security-opt', 'systempaths=unconfined', '--shm-size', '256m', '--memory', '2g',
      '-e', `ORBIT_BOX_TOKEN=${token}`, '-e', 'ORBIT_BOX_PORT=7718', '-e', `CONFIG=${config}`, '-e', `MODEL=${MODEL}`, '-p', '127.0.0.1::7718', '--entrypoint', '/bin/bash', image,
      '-c', 'mkdir -p "$AGENTD_HOME" && printf %s "$CONFIG" > "$AGENTD_HOME/config.json" && { node -e "$MODEL" & } && exec "$0" "$@"', ...(JSON.parse(docker('image', 'inspect', image, '-f', '{{json .Config.Entrypoint}}')) as string[]), ...((JSON.parse(docker('image', 'inspect', image, '-f', '{{json .Config.Cmd}}')) as string[] | null) ?? []));
    onTestFinished(() => void docker('stop', '-t', '3', id));
    const box = `http://${docker('port', id, '7718').split('\n')[0]}`;
    await until('the box', async () => (await fetch(`${box}/healthz`).catch(() => null))?.ok, 25_000);

    const home = makeHome();
    const clouds = new FakeClouds();
    const keychain = new EncryptedFileKeychain(home.path);
    const start = () => startInProcess(home, undefined, { cloudFetch: clouds.fetch, movedBots: { addressOf: () => box, retryMs: 100 } });
    const first = await start();
    await runEverything(first.api);
    await first.api.call('PUT', '/v1/byo-boxes/fly/token', { value: FLY_TOKEN });
    await first.api.call('POST', '/v1/byo-boxes/fly/boxes', { name: 'dev', region: 'iad', size: '2x-2gb' });
    await first.daemon.stop();
    await keychain.set('byo-box:fly:dev', token);

    const { api, daemon } = await start();
    const { Pip } = await enlist(api, 'Pip');
    const asked = (await Pip!.send(call('use_cloud_computer', { bot: 'bot-pip', cloud: 'fly', computer: 'dev', provider: 'openrouter', model: 'some-model' }))).approvals[0];
    const submitted = api.call('POST', `/v1/sessions/${Pip!.id}/vault-forms/${asked?.callId}`, { values: { key: KEY } });
    const takesRules = (await fetch(`${box}/v1/permissions`, { headers: { authorization: `Bearer ${token}` } })).status === 200;
    if (!takesRules) return void (await expect(submitted).rejects.toThrow(/older Skydocked that cannot take the rules/));
    await submitted;
    expect((await Pip!.settled()).lastTurn).toMatchObject({ status: 'completed' });

    await Pip!.post(`${run('hostname > where.txt; sleep 3; echo one >> count.txt')}\n${call('write_file', { path: 'two.txt', content: 'two' })}`);
    const started = async () => (await Pip!.events()).filter(({ kind }) => kind === 'tool_started').length > 1;
    await until('the command there', started);
    await daemon.stop();
    const read = (file: string) => { try { return docker('exec', id, 'cat', `/workspace/${file}`); } catch { return null; } };
    expect(read('count.txt')).toBeNull();
    await until('both steps in the box', () => read('two.txt'), 30_000);

    const again = await start();
    const chat = new Session(again.api, Pip!.id);
    expect((await chat.settled()).lastTurn).toMatchObject({ status: 'completed' });
    expect(read('count.txt')).toBe('one');
    expect(await chat.reply()).toBe('Done there');
    expect(home.read('two.txt')).toBeNull();
    for (const secret of [KEY, token]) expect(JSON.stringify([docker('exec', id, 'cat', '/tmp/wire.jsonl'), await chat.events()])).not.toContain(secret);
  });
});
