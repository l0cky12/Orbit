import { appendFileSync, chmodSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

const [directory, program, ...args] = process.argv.slice(2);
const { signedIn = true, catalogue = true, version, replies = [], review, rejects = [], login = '', install = {}, plan, apiKey = false } = JSON.parse(readFileSync(join(directory, `${program}.json`), 'utf8'));
const print = (value) => process.stdout.write(`${typeof value === 'string' ? value : JSON.stringify(value)}\n`);
const flag = (name) => args[args.indexOf(name) + 1];
const record = (call) => appendFileSync(join(directory, `${program}.jsonl`), `${JSON.stringify({ pid: process.pid, args, env: process.env, ...call })}\n`);
const setting = (name) => args.find((arg) => arg.startsWith(`${name}=`))?.slice(name.length + 1);
const stay = () => setInterval(() => {}, 1_000);

if (process.platform === 'win32') appendFileSync(join(directory, 'pids'), `${process.pid} ${performance.timeOrigin}\n`);

function finishTurn(reply, prompt, instructionsFile) {
  const earlier = prompt.split('\n').filter((line) => line.startsWith('{"role":"tool"')).length;
  const picture = args.includes('--file') ? flag('--file') : args.find((arg) => arg.startsWith('--image='))?.slice('--image='.length);
  const image = picture && readFileSync(picture, 'base64');
  const instructions = readFileSync(instructionsFile, 'utf8');
  record({ prompt, image, instructions });
  if (program === 'claude' && rejects.includes(flag('--model'))) {
    const result = `There's an issue with the selected model (${flag('--model')}). It may not exist or you may not have access to it.`;
    print({ type: 'result', is_error: true, api_error_status: 404, api_error_type: 'not_found_error', result, usage: { output_tokens: 0 }, modelUsage: {} });
    return void (process.exitCode = 1);
  }
  // A review has no tool results, just like the first turn.
  const reviewing = review && instructions.includes('Review one Skydocked action.');
  const next = reviewing ? review : reply[Math.min(earlier, reply.length - 1)];
  if (next.hang) return stay();
  if (next.crash) return process.kill(process.pid, process.platform === 'win32' ? 'SIGKILL' : 'SIGSEGV');
  if (next.stderr) process.stderr.write(next.stderr);
  if (next.noise) process.stderr.write(next.noise);
  // Claude Code gives a structured answer in pieces of the JSON that it writes.
  if (args.includes('--include-partial-messages') && next.answer) {
    print({ type: 'stream_event', event: { type: 'content_block_start', index: 0, content_block: { type: 'tool_use', name: 'StructuredOutput' } } });
    for (const part of JSON.stringify(next.answer).match(/[^]{1,5}/g)) print({ type: 'stream_event', event: { type: 'content_block_delta', index: 0, delta: { type: 'input_json_delta', partial_json: part } } });
  }
  if (next.stalls) return stay();
  if (program === 'claude') print({ type: 'result', is_error: Boolean(next.error), result: next.error ?? next.answer?.text ?? '', structured_output: args.includes('--json-schema') ? next.answer : undefined, stop_reason: next.refused ? 'refusal' : 'end_turn', usage: { output_tokens: 7 }, modelUsage: { [flag('--model') === 'sonnet' ? 'claude-sonnet-5-5' : 'claude-stub-1']: {} } });
  else if (program === 'grok') {
    if (next.ownTool) process.stderr.write(`Warning: "${next.ownTool}" names no tool\n`);
    print(next.error ? { type: 'error', message: next.error } : { text: JSON.stringify(next.answer), structuredOutput: next.answer, stopReason: 'end_turn', usage: { output_tokens: 7 }, modelUsage: { 'grok-stub': {} } });
  } else if (program === 'opencode') {
    if (next.ownTool) print({ type: 'tool_use', part: { tool: next.ownTool } });
    if (next.answer) print({ type: 'text', part: { text: `\`\`\`json\n${JSON.stringify(next.answer)}\n\`\`\`` } });
    print(next.error ? { type: 'error', error: { message: next.error } } : { type: 'step_finish', part: { tokens: { output: 7 } } });
  } else {
    print({ type: 'thread.started', thread_id: 'stub' });
    print({ type: 'item.completed', item: { type: 'error', message: 'a harmless warning' } });
    if (next.reconnects) print({ type: 'error', message: 'Reconnecting... 1/5' });
    if (next.ownTool) print({ type: 'item.started', item: { type: next.ownTool } });
    if (next.answer) print({ type: 'item.completed', item: { type: 'agent_message', text: JSON.stringify(next.answer) } });
    print(next.error ? { type: 'turn.failed', error: { message: next.error } } : { type: 'turn.completed', usage: { output_tokens: 7 } });
  }
  process.exitCode = next.error || next.stderr ? 1 : 0;
  if (next.lingers) stay();
}

function signIn() {
  const variable = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', grok: 'GROK_AUTH_PATH', opencode: 'XDG_DATA_HOME' }[program];
  if (process.env.HOME?.startsWith(join(directory, '..', 'provider-accounts'))) {
    appendFileSync(join(directory, 'login-paths.jsonl'), JSON.stringify(process.env[variable]) + '\n');
  }
  const finish = (code) => process.exit(code);
  if (program === 'claude') {
    print("Opening browser to sign in…\nIf the browser didn't open, visit:\nhttps://claude.ai/oauth/authorize?state=stub\nPaste code here if prompted > ");
    process.stdin.once('data', (code) => finish(String(code) === 'good-code#stub\n' ? 0 : 1));
  } else if (program === 'grok') print('To sign in, open this URL in your browser:\n\n  https://accounts.x.ai/oauth2/device?user_code=ABCD-EFGH\n\nConfirm this code in your browser:\n\n  ABCD-EFGH\n\n\u001b[90mOnly continue with a code you requested.\u001b[0m\n');
  else if (program === 'opencode') print('\u001b[999D\u001b[J◇  Authorization started\n│\n●  Enter code: WXYZ-1234\n│\n●  https://opencode.ai/console/device?user_code=WXYZ-1234&client_id=opencode-cli\n│\n');
  else if (args.includes('--device-auth')) print('Open \u001b[94mhttps://auth.openai.com/codex/device\u001b[0m\nand enter\n   \u001b[94mABCD-EFGHI\u001b[0m\n');
  else print('Starting local login server on http://localhost:1455.\nhttps://auth.openai.com/oauth/authorize?state=stub\n');
  process.stderr.write('debug: sk-stub-token-1234567890\n');
  if (login === 'completes') setTimeout(finish, 300, 0);
  if (login === 'fails') setTimeout(finish, 300, 1);
  stay();
}

function listClaudeModels() {
  const all = ['low', 'medium', 'high', 'xhigh', 'max'];
  const model = (value, resolvedModel, displayName, supportedEffortLevels) => ({ value, resolvedModel, displayName, supportedEffortLevels });
  const models = [
    model('default', 'claude-opus-5-6', 'Default (recommended)', all),
    model('opus', 'claude-opus-5-6', 'Opus', all),
    model('claude-fable-5-1[1m]', 'claude-fable-5-1', 'Fable', all),
    model('sonnet', 'claude-sonnet-5-6', 'Sonnet', ['low', 'high', 'later']),
    model('haiku', 'claude-haiku-4-5-20251001', 'Haiku'),
    model('preview', 'internal-preview', 'Preview'),
  ];
  print({ type: 'system', subtype: 'status' });
  print({ type: 'control_response', response: { subtype: 'success', request_id: 'models', response: { models, account: { email: 'person@example.com', apiKeySource: apiKey ? 'ANTHROPIC_API_KEY' : 'none', ...(plan && { subscriptionType: plan }) } } } });
}

function listGrokModels() {
  const model = (name, efforts, more) => ({ info: { name, reasoning_effort: efforts[0], reasoning_efforts: efforts.map((value) => ({ value })), ...more } });
  if (catalogue) {
    const models = { 'grok-4.7': model('Grok 4.7', ['high', 'low', 'xhigh']), 'grok-secret': model('Secret', [], { hidden: true }) };
    writeFileSync(join(process.env.GROK_HOME, 'models_cache.json'), JSON.stringify({ models }));
  }
  print(`${signedIn ? 'You are logged in with grok.com.' : 'You are not authenticated.'}\n\nDefault model: grok-4.7\n\nAvailable models:\n  * grok-4.7 (default)\n  - grok-4.5\n  - grok-secret`);
}

/** Answers each line of a conversation in JSON, and leaves at the end of the input, as Codex does. */
async function talk(answers) {
  let input = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    input += chunk;
    const lines = input.split('\n');
    input = lines.pop();
    for (const line of lines) {
      const { id, method } = JSON.parse(line);
      if (id) print({ id, ...(answers[method] ? { result: answers[method] } : { error: { code: -32601, message: 'Method not found' } }) });
    }
  }
}

function installPackage() {
  record({});
  if (install.stdout) print(install.stdout);
  if (install.stderr) process.stderr.write(install.stderr);
  if (install.hang) return stay();
  process.exitCode = install.code ?? 0;
  if (process.exitCode !== 0 || !args.at(-1).startsWith('@opencode/')) return;
  if (process.platform === 'win32') {
    const target = join(flag('--prefix'), 'node_modules', '@opencode', 'cli');
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, 'package.json'), JSON.stringify({ bin: { opencode: './cli.mjs' } }));
    writeFileSync(join(target, 'cli.mjs'), `process.argv.splice(2, 0, ${JSON.stringify(directory)}, 'opencode');\nawait import(${JSON.stringify(import.meta.url)});`);
    return;
  }
  const folder = join(flag('--prefix'), 'bin');
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'opencode'), `#!/bin/sh\nexec '${process.execPath}' '${process.argv[1]}' '${directory}' opencode "$@"\n`);
  chmodSync(join(folder, 'opencode'), 0o755);
}

const VERSIONS = { claude: '2.1.355 (Claude Code)', codex: 'codex-cli 0.179.0', grok: 'grok 1.0.112 (stub)', opencode: '2.6.7' };
const command = args.filter((arg) => arg !== '--standalone').slice(0, 2).join(' ');
if (program === 'npm') installPackage();
else if (args[0] === '--version') print(version ?? VERSIONS[program]);
else if (program === 'claude' && args.includes('--input-format') && !args.includes('--system-prompt-file')) {
  if (catalogue) listClaudeModels();
  else process.exitCode = 1;
} else if (program === 'grok' && command === 'models') listGrokModels();
else if (program === 'codex' && command === 'app-server') {
  const account = apiKey ? { type: 'apiKey' } : signedIn ? { type: 'chatgpt', email: 'person@example.com', planType: plan ?? 'unknown' } : null;
  await talk({ initialize: {}, 'account/read': { account, requiresOpenaiAuth: true } });
} else if (program === 'grok' && command === 'agent stdio') await talk({ initialize: {}, ...(plan && { '_x.ai/billing': { config: {}, subscription_tier: plan } }) });
else if (command === 'auth list') print(signedIn ? [{ id: 'opencode', type: 'oauth' }] : []);
else if (command === 'models') print('ollama/qwen2.5:0.5b\nopencode/big-pickle\n');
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
  appendFileSync(join(directory, `${program}.started`), '.');
  let prompt = '';
  for await (const chunk of process.stdin.setEncoding('utf8')) {
    appendFileSync(join(directory, `${program}.heard`), chunk);
    prompt += chunk;
  }
  const files = { codex: () => JSON.parse(setting('model_instructions_file')), opencode: () => join(process.env.OPENCODE_CONFIG_DIR, 'opencode.json') };
  finishTurn(replies, prompt, files[program]?.() ?? flag('--system-prompt-file'));
}
