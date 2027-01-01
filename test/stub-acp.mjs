// An agent that speaks ACP. `script.json` beside it says how it behaves.
import { execSync, spawnSync } from 'node:child_process';
import { existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';

const script = JSON.parse(readFileSync(join(dirname(fileURLToPath(import.meta.url)), 'script.json'), 'utf8'));
const send = (message) => process.stdout.write(`${JSON.stringify({ jsonrpc: '2.0', ...message })}\n`);
const token = join(process.env.HOME, 'token');
const isIn = () => !script.needs || (script.needs === 'key' ? process.env.STUB_KEY !== undefined : existsSync(token));
const update = (change) => send({ method: 'session/update', params: { sessionId: 's', update: change } });
const say = (text) => update({ sessionUpdate: 'agent_message_chunk', content: { type: 'text', text } });
let model = 'small';

const answers = {
  initialize: () => script.hangs ? undefined : ({ protocolVersion: script.protocol ?? 1, authMethods: script.needs === 'sign-in' ? [{ id: 'web', name: 'Web' }] : [] }),
  authenticate() {
    spawnSync(process.env.BROWSER, ['https://login.example.com/device?code=1']);
    if (script.forgets) return {};
    if (script.litters) {
      execSync(`mkdir "$(printf 'bad\\377')"`, { cwd: process.env.HOME, shell: '/bin/sh' });
      process.chdir(process.env.HOME);
      for (let depth = 0; depth < 30; depth++) {
        mkdirSync('d'.repeat(200));
        process.chdir('d'.repeat(200));
      }
    }
    if (script.floods) process.stderr.write('\n'.repeat(60_000));
    if (script.waits) return undefined;
    mkdirSync(join(process.env.HOME, 'locked', 'deep'), { recursive: true });
    writeFileSync(join(process.env.HOME, 'locked', 'deep', 'file'), '');
    spawnSync('chmod', ['-R', 'a-w', join(process.env.HOME, 'locked')]);
    writeFileSync(token, 'yes');
    return {};
  },
  'session/new': () => isIn() ? {
    sessionId: 's',
    configOptions: [{ id: 'model', category: 'model', options: [{ value: 'small', name: 'Small' }, { name: 'More', options: [{ value: 'large', name: 'Large' }] }] }],
  } : { error: { code: -32000, message: 'Authentication required' } },
  'session/set_config_option': ({ value }) => { model = value; return {}; },
  'session/prompt'({ prompt }, id) {
    if (process.env.STUB_KEY === 'dummy-wrong-key-0123') return { error: { code: -32603, message: 'Internal error', data: { details: `401 bad key ${process.env.STUB_KEY}` } } };
    if (script.dies) {
      process.stderr.write(`config: key=${process.env.STUB_KEY}\n`, () => process.exit(3));
      return undefined;
    }
    if (script.scribbles) {
      let count = 0;
      const scribble = () => {
        const folder = join(process.env.HOME, `s${count++ % 50}`);
        try {
          mkdirSync(folder, { recursive: true });
          writeFileSync(join(folder, `token${count}`), 'credential');
        } catch {
          // The folder can go while this runs.
        }
        setImmediate(scribble);
      };
      scribble();
      return undefined;
    }
    if (script.babbles) {
      const babble = () => { say('x'.repeat(100_000)); setImmediate(babble); };
      babble();
      return undefined;
    }
    if (script.splits) {
      const line = Buffer.from(`${JSON.stringify({ jsonrpc: '2.0', method: 'session/update', params: { sessionId: 's', update: { sessionUpdate: 'agent_message_chunk', content: { type: 'text', text: 'Zürich' } } } })}\n`);
      const middle = line.indexOf('ü') + 1;
      process.stdout.write(line.subarray(0, middle));
      setTimeout(() => {
        process.stdout.write(line.subarray(middle));
        send({ id, result: { stopReason: 'end_turn' } });
      }, 200);
      return undefined;
    }
    if (script.tool === 'announced') update({ sessionUpdate: 'tool_call', toolCallId: '1', title: 'rm', kind: 'execute', status: 'pending' });
    if (script.tool === 'asks') send({ id: 'p', method: 'session/request_permission', params: { sessionId: 's', options: [] } });
    if (script.tool) return undefined;
    if (script.tells) {
      const list = (folder) => { try { return readdirSync(folder); } catch { return null; } };
      const seen = { model, cwd: process.cwd(), env: process.env, args: readFileSync('/proc/self/cmdline', 'utf8'), folders: Object.fromEntries(script.tells.map((folder) => [folder, list(folder)])) };
      say(JSON.stringify({ text: JSON.stringify(seen), tool_calls: [] }));
    } else say(script.says ?? JSON.stringify({ text: `heard ${prompt[0].text.includes('hello') ? 'hello' : 'nothing'} on ${model}`, tool_calls: [] }));
    return { stopReason: 'end_turn' };
  },
};

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  const answer = answers[method]?.(params, id);
  if (answer === undefined) return;
  send({ id, ...(answer.error ? { error: answer.error } : { result: answer }) });
});
