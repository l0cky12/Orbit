// An agent that speaks ACP. `script.json` beside it says how it behaves.
import { spawnSync } from 'node:child_process';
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
  initialize: () => ({ protocolVersion: script.protocol ?? 1, authMethods: script.needs === 'sign-in' ? [{ id: 'web', name: 'Web' }] : [] }),
  authenticate() {
    spawnSync(process.env.BROWSER, ['https://login.example.com/device?code=1']);
    if (script.forgets) return {};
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
  'session/prompt'({ prompt }) {
    if (process.env.STUB_KEY === 'dummy-wrong-key-0123') return { error: { code: -32603, message: 'Internal error', data: { details: `401 bad key ${process.env.STUB_KEY}` } } };
    if (script.tool === 'announced') update({ sessionUpdate: 'tool_call', toolCallId: '1', title: 'rm', kind: 'execute', status: 'pending' });
    if (script.tool === 'asks') send({ id: 'p', method: 'session/request_permission', params: { sessionId: 's', options: [] } });
    if (script.tool) return undefined;
    if (script.tells) {
      const list = (folder) => { try { return readdirSync(folder); } catch { return null; } };
      const seen = { model, env: process.env, args: readFileSync('/proc/self/cmdline', 'utf8'), folders: Object.fromEntries(script.tells.map((folder) => [folder, list(folder)])) };
      say(JSON.stringify({ text: JSON.stringify(seen), tool_calls: [] }));
    } else say(script.says ?? JSON.stringify({ text: `heard ${prompt[0].text.includes('hello') ? 'hello' : 'nothing'} on ${model}`, tool_calls: [] }));
    return { stopReason: 'end_turn' };
  },
};

createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params } = JSON.parse(line);
  const answer = answers[method]?.(params);
  if (answer === undefined) return;
  send({ id, ...(answer.error ? { error: answer.error } : { result: answer }) });
});
