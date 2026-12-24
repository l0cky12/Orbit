import { appendFileSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const [directory, program, ...args] = process.argv.slice(2);
const { signedIn = true, catalogue = true, replies = [], login = '' } = JSON.parse(readFileSync(join(directory, `${program}.json`), 'utf8'));
const print = (value) => process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
const flag = (name) => args[args.indexOf(name) + 1];
const setting = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const stay = () => setInterval(() => {}, 1_000);

function finishTurn(reply, prompt, instructionsFile) {
  const journal = join(directory, `${program}.jsonl`);
  const earlier = prompt.split('\n').filter((line) => line.startsWith('{"role":"tool"')).length;
  const picture = args.find((arg) => arg.startsWith('--image='))?.slice('--image='.length);
  const image = picture && readFileSync(picture, 'base64');
  appendFileSync(journal, `${JSON.stringify({ args, env: process.env, prompt, image, instructions: readFileSync(instructionsFile, 'utf8') })}\n`);
  const next = reply[Math.min(earlier, reply.length - 1)];
  if (next.hang) return stay();
  if (next.crash) return process.kill(process.pid, 'SIGSEGV');
  if (next.stderr) process.stderr.write(next.stderr);
  if (program === 'claude') print({ type: 'result', is_error: Boolean(next.error), result: next.error ?? '', structured_output: next.answer, stop_reason: next.refused ? 'refusal' : 'end_turn', usage: { output_tokens: 7 }, modelUsage: { 'claude-stub-1': {} } });
  else {
    print({ type: 'thread.started', thread_id: 'stub' });
    print({ type: 'item.completed', item: { type: 'error', message: 'a harmless warning' } });
    if (next.reconnects) print({ type: 'error', message: 'Reconnecting... 1/5' });
    if (next.ownTool) print({ type: 'item.started', item: { type: next.ownTool } });
    if (next.answer) print({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(next.answer) } });
    print(next.error ? { type: 'turn.failed', error: { message: next.error } } : { type: 'turn.completed', usage: { output_tokens: 7 } });
  }
  process.exitCode = next.error || next.stderr ? 1 : 0;
}

function signIn() {
  const finish = (code) => process.exit(code);
  if (program === 'claude') {
    print("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?state=stub\nPaste code here if prompted > ");
    process.stdin.once('data', (code) => finish(String(code) === 'good-code#stub\n' ? 0 : 1));
  } else if (args.includes('--device-auth')) print('Open \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\nand enter\n   \u001b[94mABCD-EFGHI\u001b[0m\n');
  else print('Starting local login server on http://localhost:1455.\nhttps://auth.openai.com/oauth/authorize?state=stub\n');
  process.stderr.write('debug: sk-stub-token-1234567890\n');
  if (login === 'completes') setTimeout(finish, 300, 0);
  if (login === 'fails') setTimeout(finish, 300, 1);
  stay();
}

const command = args.slice(0, 2).join(' ');
if (args[0] === '--version') print(program === 'claude' ? '2.1.355 (Claude Code)' : 'codex-cli 0.179.0');
else if (command === 'auth status') {
  print({ loggedIn: signedIn });
  process.exitCode = signedIn ? 0 : 1;
} else if (command === 'login status') process.exitCode = signedIn ? 0 : 1;
else if (command === 'debug models' && !catalogue) process.exitCode = 1;
else if (command === 'debug models') {
  const model = (slug, visibility, efforts) => ({ slug, display_name: slug.toUpperCase(), visibility, default_reasoning_level: 'medium', supported_reasoning_levels: efforts.map((effort) => ({ effort })) });
  print({ models: [model('gpt-full', 'list', ['low', 'medium', 'high', 'xhigh', 'max', 'ultra']), model('gpt-small', 'list', ['low', 'medium']), model('gpt-secret', 'hide', ['low'])] });
} else if (command === 'auth login' || args[0] === 'login') signIn();
else {
  let prompt = '';
  for await (const chunk of process.stdin) prompt += chunk;
  finishTurn(replies, prompt, program === 'claude' ? flag('--system-prompt-file') : JSON.parse(setting('model_instructions_file')));
}
