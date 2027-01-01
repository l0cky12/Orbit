import { once } from 'node:events';
import { appendFileSync, existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { delimiter, join } from 'node:path';
import { PassThrough } from 'node:stream';
import { text } from 'node:stream/consumers';
import { describe, it, onTestFinished, vi } from 'vitest';
import { AnthropicProvider } from '../src/anthropic.js';
import { claudeCli } from '../src/claude-cli.js';
import { prepareEditor, startEditor, takeEditor } from '../src/claude-editor.js';
import { CliLogins, type LoginView } from '../src/cli-login.js';
import { CliProvider, readStatus, type CliStatus, type CliTool } from '../src/cli-provider.js';
import { CliRunner } from '../src/cli-runner.js';
import type { ApiClient } from '../src/client.js';
import { codexCli } from '../src/codex-cli.js';
import { loadConfig } from '../src/config.js';
import type { SessionView } from '../src/engine.js';
import type { AgentEvent } from '../src/events.js';
import { grokCli } from '../src/grok-cli.js';
import { openCodeCli } from '../src/opencode-cli.js';
import { RequestRejected, type AssistantBlock, type ModelRequest } from '../src/provider.js';
import type { Selection } from '../src/selection.js';
import { buildConversation } from '../src/session.js';
import { makeHome, Session, spawnDaemon, until } from './helpers.js';
import { installStubs, stubPath, type Program, type RecordedCall, type Reply, type Script } from './stubs.js';

type Overview = { configured: Selection; cli: (CliStatus & { login: LoginView | null })[] };

const TOKEN = 'sk-stub-token-1234567890';
const says = (text: string): Reply => ({ answer: { text, tool_calls: [] } });
const calls = (name: string, input: unknown): Reply => ({ answer: { text: '', tool_calls: [{ name, input: JSON.stringify(input) }] } });
const each = [
  ['claude-cli', 'claude'],
  ['codex-cli', 'codex'],
  ['grok-cli', 'grok'],
  ['opencode-cli', 'opencode'],
] as const;

async function start(provider: Record<string, unknown>, scripts: Partial<Record<Program, Script>>) {
  const home = makeHome({ provider });
  const stubs = installStubs(home, scripts);
  const env = { PATH: stubs.path, ANTHROPIC_API_KEY: 'sk-ant-not-for-the-cli', OPENAI_API_KEY: 'sk-not-for-the-cli' };
  return { home, stubs, daemon: await spawnDaemon(home, { env }) };
}

const createSession = async (api: ApiClient, selection?: Partial<Record<keyof Selection, string>>) =>
  new Session(api, (await api.call<SessionView>('POST', '/v1/sessions', { selection })).id);
const effortOf = ({ args }: RecordedCall) =>
  args.includes('--effort') ? args[args.indexOf('--effort') + 1] : args.find((arg) => arg.startsWith('model_reasoning_effort='))?.split('"')[1];
const modelOf = ({ args }: RecordedCall) => args[args.findIndex((arg) => arg === '--model' || arg === '-m') + 1];
const loginEnds = (api: ApiClient, kind: string) =>
  until('the sign-in to end', async () => {
    const { login } = await api.call<{ login: LoginView }>('GET', `/v1/providers/${kind}/login`);
    return login.state !== 'pending' && login;
  });
const loginShows = (api: ApiClient, kind: string) =>
  until('the sign-in link', async () => {
    const { login } = await api.call<{ login: LoginView }>('GET', `/v1/providers/${kind}/login`);
    return login.url !== null && login;
  });
const request: ModelRequest = { system: '', tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], allowTools: true };

it('reads only complete lines while the stub CLI writes its journal', ({ expect }) => {
  const stubs = installStubs(makeHome());
  const journal = join(stubs.directory, 'codex.jsonl');
  writeFileSync(journal, '');
  expect(stubs.recorded('codex')).toEqual([]);

  appendFileSync(journal, '{"prompt":"first"}\n{"prompt":');
  expect(stubs.recorded('codex')).toEqual([{ prompt: 'first' }]);
  appendFileSync(journal, '"second"}\n');
  expect(stubs.recorded('codex')).toEqual([{ prompt: 'first' }, { prompt: 'second' }]);
});

describe('Claude Code in a call', () => {
  const choice = { model: 'claude-opus-5-6', effort: 'low' } as const;
  const spoken: ModelRequest = { ...request, system: 'Be brief.', spoken: true };
  const setUp = (reply: Reply) => {
    const stubs = installStubs(makeHome(), { claude: { replies: [reply] } });
    const runner = new CliRunner(makeHome().path, [stubs.directory]);
    onTestFinished(() => runner.close());
    const models = vi.fn(claudeCli.models);
    /** Every turn of a call gets a new provider. */
    const answer = (asked = spoken, onText?: (text: string) => void, signal = AbortSignal.timeout(20_000)) =>
      new CliProvider({ ...claudeCli, models }, runner, choice).complete(asked, signal, onText && { onText });
    return { stubs, runner, models, answer };
  };

  it('gives the text while Claude Code still writes the answer', async ({ expect }) => {
    const { answer } = setUp({ answer: { text: 'Say "hi" to Zoë 🐕.\nThen leave.', tool_calls: [] }, stalls: true });
    let heard = '';
    const stop = new AbortController();
    const reply = answer(spoken, (text) => { heard += text; }, stop.signal);
    const stopped = expect(reply).rejects.toThrow();
    await until('the whole text', () => Promise.resolve(heard === 'Say "hi" to Zoë 🐕.\nThen leave.'));
    stop.abort();
    await stopped;
  });

  it('has the next process waiting before the caller speaks again, and asks for the models only once', async ({ expect }) => {
    const { stubs, models, answer } = setUp(says('Bring water.'));
    expect(await answer()).toMatchObject({ content: [{ type: 'text', text: 'Bring water.' }], stopReason: 'end_turn' });
    await until('the next process to start', () => Promise.resolve(stubs.started('claude') === 2));
    expect(stubs.recorded('claude')).toHaveLength(1);
    await answer({ ...spoken, messages: [{ role: 'user', content: [{ type: 'text', text: 'And for the dog?' }] }] });
    const [first, second] = stubs.recorded('claude');
    expect(first!.prompt).not.toContain('dog');
    expect(second!.prompt).toContain('And for the dog?');
    expect([first, second].map((call) => effortOf(call!))).toEqual(['low', 'low']);
    expect(models).toHaveBeenCalledTimes(1);
  });

  it('never answers with a process that has other instructions, and still returns tool calls', async ({ expect }) => {
    const { stubs, answer } = setUp({ answer: { text: 'Let me look.', tool_calls: [{ name: 'read_file', input: '{"path":"notes"}' }] } });
    await answer();
    await until('the next process to start', () => Promise.resolve(stubs.started('claude') === 2));
    const reply = await answer({ ...spoken, system: 'Speak French.' });
    expect(stubs.recorded('claude').find(({ prompt, instructions }) => prompt !== '' && instructions.includes('Speak French.'))).toBeDefined();
    expect(reply).toMatchObject({ stopReason: 'tool_use', content: [{ text: 'Let me look.' }, { type: 'tool_use', name: 'read_file', input: { path: 'notes' } }] });
  });

  it('speaks no text of a second try, and none that comes after the tools', ({ expect }) => {
    const read = (blocks: string[]) => {
      let heard = '';
      const line = claudeCli.liveText!(true, (text) => { heard += text; });
      for (const block of blocks) {
        line(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_start', content_block: { type: 'tool_use' } } }));
        for (const partial_json of block) line(JSON.stringify({ type: 'stream_event', event: { type: 'content_block_delta', delta: { partial_json } } }));
      }
      return heard;
    };
    expect(read(['{"text":"One.","tool_calls":[]}', '{"text":"Two.","tool_calls":[]}'])).toBe('One.');
    expect(read(['{"tool_calls":[{"name":"a","input":"{\\"text\\":\\"no\\"}"}],"text":"Late."}'])).toBe('');
    expect(read(['{"text":"\\ud83d\\udc15 \\u00e9","tool_calls":[]}'])).toBe('🐕 é');
  });
});

describe('Claude Code dictation', () => {
  const selection = { provider: 'claude-cli', model: 'claude-opus-5-6', effort: 'low' } as const;
  const spoken = { transcript: 'meet on monday scratch that tuesday', cue: 'scratch that', words: ['Ada'], draft: 'Hi Ada,' };

  const dictated = ({ prompt }: RecordedCall): unknown => JSON.parse((JSON.parse(prompt) as { message: { content: [{ text: string }] } }).message.content[0].text);
  const prepare = (api: ApiClient, more = {}) => api.call('POST', '/v1/voice/cleanup/prepare', { selection, ...more });
  const clean = (api: ApiClient, more = {}) => api.call('POST', '/v1/voice/cleanup', { ...spoken, selection, ...more });

  it('starts Claude Code before the text exists, and uses that process once', async ({ expect }) => {
    const { daemon, stubs } = await start({ kind: 'fake' }, { claude: { replies: [says('Meet on Tuesday.')] } });
    await prepare(daemon.api);
    await prepare(daemon.api);
    await until('Claude Code to start', () => Promise.resolve(stubs.started('claude') === 1));
    expect(stubs.heard('claude')).toBe('');
    expect(await clean(daemon.api)).toEqual({ text: 'Meet on Tuesday.' });
    expect(stubs.started('claude')).toBe(1);
    expect(stubs.recorded('claude').map(dictated)).toEqual([spoken]);
    expect(await clean(daemon.api)).toEqual({ text: 'Meet on Tuesday.' });
    expect(stubs.started('claude')).toBe(2);
  });

  it('never gives a dictation to a process that was prepared for other instructions, models or efforts', async ({ expect }) => {
    const { daemon, stubs } = await start({ kind: 'fake' }, { claude: { replies: [says('ok')] } });
    for (const change of [{ instructions: 'Write in French.' }, { selection: { ...selection, model: 'sonnet' } }, { selection: { ...selection, effort: 'high' } }]) {
      await prepare(daemon.api);
      await clean(daemon.api, change);
    }
    const [french, sonnet, high] = stubs.recorded('claude').filter(({ prompt }) => prompt !== '');
    expect(french!.instructions).toContain('Write in French.');
    expect(modelOf(sonnet!)).toBe('sonnet');
    expect(effortOf(high!)).toBe('high');
  });

  it('keeps one process waiting, and lets the one that it replaces exit unused', async ({ expect }) => {
    const { daemon, stubs } = await start({ kind: 'fake' }, { claude: { replies: [says('ok')] } });
    await prepare(daemon.api);
    await prepare(daemon.api, { instructions: 'Write in French.' });
    await until('the first process to end', () => Promise.resolve(stubs.recorded('claude').length === 1));
    expect(stubs.recorded('claude')[0]!.prompt).toBe('');
    await clean(daemon.api, { instructions: 'Write in French.' });
    expect(stubs.started('claude')).toBe(2);
  });

  it('returns the text without waiting for Claude Code to exit, and leaves no process or folder behind', async ({ expect }) => {
    const { home, daemon, stubs } = await start({ kind: 'fake' }, { claude: { replies: [{ ...says('Meet on Tuesday.'), lingers: true }] } });
    expect(await clean(daemon.api)).toEqual({ text: 'Meet on Tuesday.' });
    // Check the answering process immediately, before a slow Windows process listing can outlast its exit grace period.
    expect(process.kill(stubs.recorded('claude')[0]!.pid, 0)).toBe(true);
    await prepare(daemon.api);
    await until('the second editor to start', () => stubs.started('claude') === 2);
    await daemon.kill('SIGTERM');
    expect(stubs.running()).toEqual([]);
    expect(existsSync(join(home.path, 'cli'))).toBe(false);
  });

  it('closes a waiting CLI before removing its folder without relying on daemon cleanup', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home);
    const runner = new CliRunner(home.path, [stubs.directory]);
    const stop = new AbortController();
    const options = { feed: () => {}, signal: stop.signal, timeoutMs: 60_000 };
    const waiting = runner.run('claude', [], options);
    try {
      await until('the CLI to wait for input', () => stubs.started('claude') === 1);
      await runner.close();
      expect(stubs.running()).toEqual([]);
      expect(existsSync(join(home.path, 'cli'))).toBe(false);
      expect((await waiting).outcome.kind).toBe('killed');
      await expect(runner.run('claude', [], options)).rejects.toMatchObject({ name: 'AbortError' });
    } finally {
      stop.abort();
      await waiting;
    }
  });

  it('takes the answer only from stdout, whatever stderr says around it', async ({ expect }) => {
    const fake = JSON.stringify({ type: 'result', is_error: false, result: 'not the answer', stop_reason: 'end_turn', usage: { output_tokens: 1 } });
    for (const noise of ['a warning without an end', `${fake}\n`]) {
      const { daemon } = await start({ kind: 'fake' }, { claude: { replies: [{ ...says('Café on Tuesday.'), noise, lingers: true }] } });
      expect(await clean(daemon.api)).toEqual({ text: 'Café on Tuesday.' });
    }
  });

  it('writes nothing to a prepared process before the dictation, then exactly one message', async ({ expect }) => {
    const runner = new CliRunner(makeHome().path);
    const input = new PassThrough();
    const answer = `${JSON.stringify({ type: 'result', is_error: false, result: 'é'.repeat(20_000) })}\n`;
    vi.spyOn(runner, 'run').mockImplementation((_program, _args, { feed, onOutput }) => {
      feed?.(input);
      input.once('end', () => { for (const byte of Buffer.from(answer)) onOutput?.(Buffer.from([byte]), 'stdout'); });
      return new Promise(() => {});
    });
    const setUp = () => Promise.resolve({ program: 'claude', args: [], env: {} });
    await prepareEditor(runner, 'key', setUp);
    expect(input.writableLength + input.readableLength).toBe(0);
    expect(input.writableEnded).toBe(false);
    const editor = await takeEditor(runner, 'key')!;
    const edited = editor.edit('the words', AbortSignal.timeout(20_000));
    expect(await text(input)).toBe(`${JSON.stringify({ type: 'user', message: { role: 'user', content: [{ type: 'text', text: 'the words' }] } })}\n`);
    expect((await edited).stdout.bytes.toString()).toBe(answer.trimEnd());
    expect(takeEditor(runner, 'key')).toBeUndefined();
  });

  it('waits for the complete output when the answer is too long to read as it arrives', async ({ expect }) => {
    const home = makeHome();
    const long = 'word '.repeat(300_000).trim();
    const stubs = installStubs(home, { claude: { replies: [says(long)] } });
    const reply = await new CliProvider(claudeCli, new CliRunner(home.path, [stubs.directory]), {})
      .complete({ ...request, dictation: 'built-in', allowTools: false }, AbortSignal.timeout(20_000));
    expect(reply.content).toEqual([{ type: 'text', text: long }]);
  });

  it('gives no text to a process whose dictation was cancelled first', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, { claude: { replies: [says('ok')] } });
    const editor = await startEditor(new CliRunner(home.path, [stubs.directory]), () => Promise.resolve({ program: 'claude', args: ['--system-prompt-file', join(stubs.directory, 'claude.json')], env: {} }));
    await until('Claude Code to start', () => Promise.resolve(stubs.started('claude') === 1));
    await expect(editor.edit('private words', AbortSignal.abort())).rejects.toThrow();
    await until('the process to end', () => Promise.resolve(stubs.running().length === 0));
    expect(stubs.heard('claude')).toBe('');
  });

  it('still gives the reason when Claude Code fails after it was prepared', async ({ expect }) => {
    const { daemon } = await start({ kind: 'fake' }, { claude: { replies: [{ error: 'overloaded' }] } });
    await prepare(daemon.api);
    await expect(clean(daemon.api)).rejects.toThrow('overloaded');
  });

  it('asks for just the edited text with retries off and leaves chat alone', async ({ expect }) => {
    const { daemon, stubs } = await start({ kind: 'fake' }, { claude: { replies: [says('Meet on Tuesday.')] } });
    expect(await daemon.api.call('POST', '/v1/voice/cleanup', { ...spoken, selection })).toEqual({ text: 'Meet on Tuesday.' });
    await (await createSession(daemon.api, selection)).send('hello');
    const [edit, chat] = stubs.recorded('claude');
    expect(dictated(edit!)).toEqual(spoken);
    expect(edit!.instructions).toContain('Fix punctuation');
    expect(edit!.args).toEqual(expect.arrayContaining(['--safe-mode', '--tools', '', '--no-session-persistence', selection.model]));
    expect(edit!.args).not.toContain('--json-schema');
    expect(effortOf(edit!)).toBe('low');
    expect(edit!.env.CLAUDE_CODE_MAX_RETRIES).toBe('0');
    expect(chat!.args).toContain('--json-schema');
    expect(chat!.env.CLAUDE_CODE_MAX_RETRIES).toBeUndefined();
  });

  it('reuses a fresh effort listing only on the same account', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, { claude: { replies: [says('Hi.')] } });
    const runner = new CliRunner(home.path, [stubs.directory]);
    const tool = { ...claudeCli, models: vi.fn(claudeCli.models) };
    const edit = (account: string) => new CliProvider({ ...tool, account }, runner, selection)
      .complete({ ...request, dictation: 'built-in', allowTools: false }, AbortSignal.timeout(5_000));
    await edit('one');
    await edit('one');
    expect(tool.models).toHaveBeenCalledTimes(1);
    await edit('two');
    expect(tool.models).toHaveBeenCalledTimes(2);
    expect(stubs.recorded('claude').map(effortOf)).toEqual(['low', 'low', 'low']);
  });

  it('rejects partial replies and hides the account details in a rate limit', ({ expect }) => {
    const read = (fields: object) => claudeCli.readTurn(JSON.stringify({ is_error: false, result: 'partial', usage: { output_tokens: 1 }, ...fields }), '', 'dictation');
    expect(() => read({ stop_reason: 'max_tokens' })).toThrow('cut off');
    expect(() => read({ stop_reason: 'tool_use' })).toThrow('cut off');
    expect(read({ stop_reason: 'refusal' }).refused).toBe(true);
    expect(() => read({ is_error: true, api_error_type: 'rate_limit_error', result: 'private account details' }))
      .toThrow(/^Claude is rate limited. Try again later or choose another cleanup model\.$/);
  });
});

describe.concurrent('a turn on a CLI subscription', () => {
  it('tells Claude Code how to call a tool of agentd, and asks for bare text when a step has none', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, { claude: { replies: [says('fine')] } });
    const provider = new CliProvider(claudeCli, new CliRunner(home.path, [stubs.directory]), {});
    const tools = [{ name: 'read_file', description: '', inputSchema: {} }];
    for (const allowTools of [true, false]) {
      expect((await provider.complete({ ...request, tools, allowTools }, AbortSignal.timeout(5_000))).content).toEqual([{ type: 'text', text: 'fine' }]);
    }
    const [withTools, without] = stubs.recorded('claude');
    expect(withTools!.args).toContain('--json-schema');
    expect(withTools!.instructions).toContain('return it with StructuredOutput');
    expect(withTools!.instructions).not.toContain('must not call any');
    expect(without!.args).not.toContain('--json-schema');
    expect(without!.instructions).not.toMatch(/StructuredOutput|tool_calls|read_file/);
  });

  it('refuses an answer of bare text that was cut off', ({ expect }) => {
    const read = (stop_reason: string) => claudeCli.readTurn(JSON.stringify({ is_error: false, result: 'partial', usage: { output_tokens: 1 }, stop_reason }), '', 'text');
    expect(() => read('max_tokens')).toThrow('the answer was cut off');
    expect(read('end_turn').answer).toEqual({ text: 'partial', tool_calls: [] });
  });

  it.for(each)('runs the tools of agentd through %s, and asks before an unsafe one', async ([kind, program], { expect }) => {
    const { home, stubs, daemon } = await start({ kind }, { [program]: { replies: [calls('write_file', { path: 'note.txt', content: 'hi' }), says('done')], review: says('ask') } });
    const session = await createSession(daemon.api);
    const waiting = await session.send('write a note');
    expect(waiting).toMatchObject({ status: 'waiting_approval', approvals: [{ tool: 'write_file', input: { path: 'note.txt', content: 'hi' } }] });
    expect(home.read('note.txt')).toBeNull();
    expect(stubs.running()).toEqual([]);

    expect((await session.decideNext('approve')).lastTurn).toMatchObject({ status: 'completed' });
    expect(home.read('note.txt')).toBe('hi');
    expect(await session.reply()).toBe('done');
    const requests = stubs.recorded(program);
    expect(requests).toHaveLength(3);
    const [first, review, second] = requests;
    expect(first?.instructions.replaceAll('\\"', '"')).toContain('"name":"write_file"');
    expect(first?.prompt).toContain('write a note');
    expect(first?.prompt).not.toContain('"role":"tool"');
    expect(review?.instructions).toContain('Review one Skydocked action.');
    expect(review?.instructions.replaceAll('\\"', '"')).not.toContain('"name":"write_file"');
    expect(JSON.parse(JSON.parse(review?.prompt ?? '').text)).toMatchObject({ messages: ['write a note'], action: { name: 'write_file', input: { path: 'note.txt', content: 'hi' } } });
    expect(second?.prompt).toContain('"role":"tool"');
  });

  it.for(each)('starts %s with its own tools off and without the keys of agentd', async ([kind, program], { expect }) => {
    const { home, stubs, daemon } = await start({ kind }, { [program]: { replies: [says('hello')] } });
    await (await createSession(daemon.api)).send('hello');
    const [call] = stubs.recorded(program);
    const off = {
      claude: ['--tools', '', '--safe-mode', '--strict-mcp-config'],
      codex: ['--ignore-user-config', 'features.shell_tool=false', 'default_permissions="agentd"'],
      grok: ['--tools', 'todo_write', '--disallowed-tools', 'todo_write,search_tool,use_tool', '--permission-mode', 'dontAsk', '--deny', 'MCPTool'],
      opencode: ['--standalone', '--agent', 'skydocked'],
    };
    expect(call?.args).toEqual(expect.arrayContaining(off[program]));
    if (program === 'opencode') expect(JSON.parse(call?.instructions ?? '')).toMatchObject({ agents: { skydocked: { permissions: [{ action: '*', resource: '*', effect: 'deny' }] } } });
    if (program === 'grok' || program === 'opencode') expect(call?.env.HOME).toMatch(join(home.path, 'cli', 'call-'));
    expect(Object.keys(call?.env ?? {}).filter((name) => /KEY|TOKEN|SECRET/.test(name))).toEqual([]);
    expect(readdirSync(join(home.path, 'cli'))).toEqual([]);
  });

  it.for(['command_execution', 'tool_call'])('refuses a Codex turn that used its own %s', async (ownTool, { expect }) => {
    const { daemon } = await start({ kind: 'codex-cli' }, { codex: { replies: [{ ...says('done'), ownTool }] } });
    const { lastTurn } = await (await createSession(daemon.api)).send('hello');
    expect(lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining(`its own ${ownTool} tool`) });
  });

  it.for([
    ['grok-cli', 'grok', 'this version kept its own tools on'],
    ['opencode-cli', 'opencode', 'it used its own tool'],
  ] as const)('refuses a turn of %s in which its own tools were on', async ([kind, program, reason], { expect }) => {
    const { daemon } = await start({ kind }, { [program]: { replies: [{ ...says('done'), ownTool: 'shell' }] } });
    const { lastTurn } = await (await createSession(daemon.api)).send('hello');
    expect(lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining(`${reason}, which agentd does not allow`) });
  });

  it('starts no turn on OpenCode 1', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'opencode-cli' }, { opencode: { version: '1.18.4', replies: [says('done')] } });
    const { lastTurn } = await (await createSession(daemon.api)).send('hello');
    expect(lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('OpenCode was not started: this is version 1.18.4, and agentd needs OpenCode 2') });
    expect(stubs.recorded('opencode')).toEqual([]);
  });

  it('runs a turn on OpenCode without a sign-in, and reports an answer that is not JSON', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'opencode-cli' }, { opencode: { signedIn: false, replies: [says('free')] } });
    const session = await createSession(daemon.api);
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
    expect(await session.reply()).toBe('free');
    stubs.set('opencode', { signedIn: false, replies: [{}] });
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('OpenCode gave no usable reply') });
  });

  it('accepts the answer of a Codex turn that lost its connection for a moment', async ({ expect }) => {
    const { daemon } = await start({ kind: 'codex-cli' }, { codex: { replies: [{ ...says('done'), reconnects: true }] } });
    const session = await createSession(daemon.api);
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
    expect(await session.reply()).toBe('done');
  });

  it('reports a refusal, and a conversation that is too long', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'claude-cli' }, { claude: { replies: [{ refused: true }] } });
    expect((await (await createSession(daemon.api)).send('hello')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('refus') });
    stubs.set('claude', { replies: [{ error: 'Prompt is too long' }] });
    const provider = new CliProvider(claudeCli, new CliRunner(makeHome().path, [stubs.directory]), {});
    await expect(provider.complete(request, new AbortController().signal)).rejects.toThrow(RequestRejected);
  });

  it.for([
    ['claude-sonnet-5-6', 'sonnet'],
    ['claude-opus-5-6', 'opus'],
    ['claude-haiku-4-5-20251001', 'haiku'],
  ] as const)('retries a rejected %s once with its listed alias %s', async ([id, alias], { expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, { claude: { replies: [says('hello')], rejects: ['claude-sonnet-5', id, 'claude-fable-5-1'] } });
    const runner = new CliRunner(home.path, [stubs.directory]);
    const turnModels = () => stubs.recorded('claude').map(modelOf);
    const complete = (model: string) => new CliProvider(claudeCli, runner, { model }).complete(request, new AbortController().signal);
    expect(await complete(id)).toMatchObject({ model: alias === 'sonnet' ? 'claude-sonnet-5-5' : 'claude-stub-1', content: [{ type: 'text', text: 'hello' }], stopReason: 'end_turn' });
    expect(turnModels()).toEqual([id, alias]);
    for (const unmatched of ['claude-sonnet-5', 'claude-fable-5-1']) {
      await expect(complete(unmatched)).rejects.toThrow(`There's an issue with the selected model (${unmatched})`);
    }
    expect(turnModels()).toEqual([id, alias, 'claude-sonnet-5', 'claude-fable-5-1']);
    stubs.set('claude', { replies: [{ error: 'overloaded' }] });
    await expect(complete('claude-opus-5-6')).rejects.toThrow('overloaded');
    expect(turnModels().slice(4)).toEqual(['claude-opus-5-6']);
  });

  it.for(each.filter(([kind]) => kind !== 'opencode-cli'))('reports that %s is not signed in, and shows no token', async ([kind, program], { expect }) => {
    const { daemon } = await start({ kind }, { [program]: { signedIn: false, replies: [{ error: `401 for ${TOKEN}`, stderr: TOKEN }] } });
    const { lastTurn } = await (await createSession(daemon.api)).send('hello');
    expect(lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(/is not signed in: sign in from Settings, or run (claude auth login|codex login|grok login --device-auth)$/) });
  });

  it.for(each)('reports an error and a crash of %s without tokens, and the session goes on', async ([kind, program], { expect }) => {
    const { stubs, daemon } = await start({ kind }, { [program]: { replies: [{ error: `overloaded ${TOKEN}`, stderr: TOKEN }] } });
    const session = await createSession(daemon.api);
    const failed = await session.send('hello');
    expect(failed.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('overloaded [redacted]') });
    stubs.set(program, { replies: [{ crash: true }] });
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining(process.platform === 'win32' ? 'stopped with exit code 1' : 'crashed with SIGSEGV') });
    expect(JSON.stringify([await session.events(), daemon.log])).not.toContain(TOKEN);
    stubs.set(program, { replies: [says('back')] });
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
  });

  it.for(each)('kills %s when the user stops the turn', async ([kind, program], { expect }) => {
    const { stubs, daemon } = await start({ kind }, { [program]: { replies: [{ hang: true }] } });
    const session = await createSession(daemon.api);
    await session.post('hello');
    await until('the CLI to get the prompt', () => stubs.recorded(program).length > 0);
    expect(await daemon.api.stopTurn(session.id)).toBe('stopped');
    await until('the CLI to be gone', () => stubs.running().length === 0);
    expect((await session.settled()).lastTurn).toMatchObject({ status: 'cancelled' });
  });

  it('shows a screenshot to Claude Code on its input, and to Codex in a file that is gone afterwards', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, { claude: { replies: [says('a cat')] }, codex: { replies: [says('a cat')] } });
    const runner = new CliRunner(home.path, [stubs.directory, ...(process.env.PATH ?? '').split(delimiter)]);
    const data = Buffer.from('pixels').toString('base64');
    const asked: ModelRequest = { ...request, allowTools: false, messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/png', data }, { type: 'text', text: 'What is this?' }] }] };
    for (const tool of [claudeCli, codexCli]) {
      expect((await new CliProvider(tool, runner, {}).complete(asked, new AbortController().signal)).content).toEqual([{ type: 'text', text: 'a cat' }]);
    }
    const [claude, codex] = [stubs.recorded('claude')[0], stubs.recorded('codex')[0]];
    expect(claude?.args).toEqual(expect.arrayContaining(['--input-format', 'stream-json', '--verbose']));
    expect(JSON.parse(claude?.prompt ?? '')).toEqual({
      type: 'user',
      message: { role: 'user', content: [{ type: 'image', source: { type: 'base64', media_type: 'image/png', data } }, { type: 'text', text: '{"role":"user","text":"What is this?"}\n' }] },
    });
    expect(codex).toMatchObject({ image: data, prompt: '{"role":"user","text":"What is this?"}\n' });
    expect(readdirSync(join(home.path, 'cli'))).toEqual([]);
  });

  it('shows a screenshot to OpenCode in a file, and never puts one on the command line of Grok', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, { grok: { replies: [says('a cat')] }, opencode: { replies: [says('a cat')] } });
    const runner = new CliRunner(home.path, [stubs.directory]);
    const data = Buffer.from('pixels').toString('base64');
    const ask = (tool: CliTool) =>
      new CliProvider(tool, runner, {}).complete({ ...request, messages: [{ role: 'user', content: [{ type: 'image', mediaType: 'image/png', data }, { type: 'text', text: 'What is this?' }] }] }, new AbortController().signal);
    expect((await ask(openCodeCli)).content).toEqual([{ type: 'text', text: 'a cat' }]);
    expect(stubs.recorded('opencode')[0]).toMatchObject({ image: data, prompt: '{"role":"user","text":"What is this?"}\n' });
    await expect(ask(grokCli)).rejects.toThrow('Grok cannot take an image');
    expect(stubs.recorded('grok')).toEqual([]);
    expect(readdirSync(join(home.path, 'cli'))).toEqual([]);
  });

  it('asks a CLI that refuses an image again without it', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'codex-cli' }, { codex: { replies: [{ error: 'unsupported image' }] } });
    const { path } = await daemon.api.call<{ path: string }>('POST', '/v1/attachments', { name: 'shot.png', data: 'AAAA' });
    const { lastTurn } = await (await createSession(daemon.api)).send(`Attached file: ${path} (image/png, 3 bytes)`);
    expect(lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('unsupported image') });
    const [first, second, ...more] = stubs.recorded('codex');
    expect([first?.image, second?.image, more]).toEqual(['AAAA', undefined, []]);
    expect(second?.prompt).toContain(`The image ${path} could not be shown to you.`);
  });

  it('answers on Grok when the message has an attached image, although Grok cannot take one', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'grok-cli' }, { grok: { replies: [says('I cannot see it')] } });
    const { path } = await daemon.api.call<{ path: string }>('POST', '/v1/attachments', { name: 'shot.png', data: 'AAAA' });
    const { lastTurn } = await (await createSession(daemon.api)).send(`Attached file: ${path} (image/png, 3 bytes)`);
    expect(lastTurn).toMatchObject({ status: 'completed' });
    expect(stubs.recorded('grok').map(({ prompt }) => prompt)).toEqual([expect.stringContaining(`The image ${path} could not be shown to you.`)]);
  });

  it('says in the transcript which images are not shown, because a CLI gets only the newest', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, { codex: { replies: [says('two cats')] } });
    const runner = new CliRunner(home.path, [stubs.directory]);
    const image = (pixels: string) => ({ type: 'image' as const, mediaType: 'image/png' as const, data: Buffer.from(pixels).toString('base64') });
    const asked: ModelRequest = { ...request, messages: [{ role: 'user', content: [{ type: 'text', text: 'Compare' }, image('old'), image('new')] }] };
    await new CliProvider(codexCli, runner, {}).complete(asked, new AbortController().signal);
    const [codex] = stubs.recorded('codex');
    expect(codex?.image).toBe(image('new').data);
    expect(codex?.prompt.split('\n').slice(0, -1).map((line) => JSON.parse(line).text)).toEqual(['Compare', expect.stringContaining('an image here that you cannot see')]);
  });

  it('says how to fix a missing program', async ({ expect }) => {
    const runner = new CliRunner(makeHome().path, []);
    await expect(new CliProvider(claudeCli, runner, {}).complete(request, new AbortController().signal)).rejects.toThrow('cannot find claude: install it, or add its folder to the PATH of the daemon');
    for (const [tool, name] of [[codexCli, 'Codex'], [grokCli, 'Grok'], [openCodeCli, 'OpenCode']] as const) {
      expect(await readStatus(tool, runner)).toEqual({ provider: tool.kind, name, path: null, version: null, signedIn: null, models: [], problem: null, plan: null, usesApiKey: false });
    }
  });
});

describe.concurrent('choosing a provider, model and effort', () => {
  it.for([
    ['claude-cli', 'claude', 'opus', 'low', 'low'],
    ['claude-cli', 'claude', 'opus', 'extra_high', 'xhigh'],
    ['claude-cli', 'claude', 'opus', 'max', 'max'],
    ['claude-cli', 'claude', 'claude-opus-5-6', 'extra_high', 'xhigh'],
    ['claude-cli', 'claude', 'sonnet', 'max', undefined],
    ['grok-cli', 'grok', 'grok-4.7', 'extra_high', 'xhigh'],
    ['grok-cli', 'grok', 'grok-4.5', 'high', undefined],
    ['opencode-cli', 'opencode', 'ollama/qwen2.5:0.5b', 'high', undefined],
    ['codex-cli', 'codex', 'gpt-full', 'medium', 'medium'],
    ['codex-cli', 'codex', 'gpt-full', 'extra_high', 'xhigh'],
    ['codex-cli', 'codex', 'gpt-small', 'max', undefined],
    ['codex-cli', 'codex', 'gpt-secret', 'medium', 'medium'],
    ['codex-cli', 'codex', 'gpt-secret', 'high', undefined],
  ] as const)('gives %s (%s) model %s with effort %s the level %s', async ([provider, program, model, effort, level], { expect }) => {
    const { stubs, daemon } = await start({ kind: 'fake' }, { [program]: { replies: [says('hello')] } });
    const session = await createSession(daemon.api, { provider, model, effort });
    expect(await session.send('hello')).toMatchObject({ selection: { provider, model, effort }, lastTurn: { status: 'completed' } });
    const [call] = stubs.recorded(program);
    expect(call && [modelOf(call), effortOf(call)]).toEqual([model, level]);
  });

  it('switches for one turn, returns to the choice of the session, and keeps it after a restart', async ({ expect }) => {
    const { home, stubs, daemon } = await start({ kind: 'fake' }, { claude: { replies: [says('claude here')] }, codex: { replies: [says('codex here')] } });
    const session = await createSession(daemon.api, { provider: 'claude-cli' });
    await session.send('one');
    await daemon.api.call('POST', `/v1/sessions/${session.id}/messages`, { text: 'two', selection: { provider: 'codex-cli', model: 'gpt-full' } });
    await session.settled();
    expect(await session.reply()).toBe('codex here');
    expect(stubs.recorded('codex')[0]?.prompt).toContain('claude here');
    await daemon.kill();
    const again = await spawnDaemon(home, { env: { PATH: stubs.path } });
    const resumed = new Session(again.api, session.id);
    await resumed.send('three');
    expect(await resumed.reply()).toBe('claude here');
  });

  it('sends no effort when the models of the CLI cannot be read', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'fake' }, { codex: { catalogue: false, replies: [says('hello')] } });
    const session = await createSession(daemon.api, { provider: 'codex-cli', effort: 'low' });
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
    expect(stubs.recorded('codex').map(effortOf)).toEqual([undefined]);
  });

  it('gives a new model the text and tool calls of the earlier one, without its thinking', ({ expect }) => {
    const content = [{ type: 'thinking', thinking: 'hm', signature: 'of-opus' }, { type: 'text', text: 'hello' }];
    const history = (second: Selection) =>
      [
        { kind: 'session_created', title: '', origin: { kind: 'chat' }, selection: { provider: 'anthropic', model: 'opus', effort: 'low' } },
        { kind: 'segment_started', system: '', tools: [], summary: null },
        { kind: 'turn_started', turnId: 'one', text: 'one', context: '' },
        { kind: 'assistant_message', turnId: 'one', content, stopReason: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 }, model: 'opus' },
        { kind: 'turn_ended', turnId: 'one', status: 'completed', reason: '' },
        { kind: 'turn_started', turnId: 'two', text: 'two', context: '', selection: second },
      ].map((event, index) => ({ ...event, seq: index + 1, sessionId: 's', at: '' }) as AgentEvent);
    const replayed = (second: Selection) => buildConversation(history(second)).messages.find(({ role }) => role === 'assistant')?.content;
    expect(replayed({ provider: 'anthropic', model: 'opus', effort: 'max' })).toEqual(content);
    expect(replayed({ provider: 'anthropic', model: 'sonnet' })).toEqual(content.slice(1));
  });

  it('sends Anthropic a tool call of another provider in the form it accepts', async ({ expect }) => {
    const bodies: string[] = [];
    const server = createServer(async (incoming, response) => {
      bodies.push(await text(incoming));
      response.writeHead(400).end('{}');
    }).listen(0, '127.0.0.1');
    onTestFinished(() => void server.close());
    await once(server, 'listening');
    vi.stubEnv('ANTHROPIC_API_KEY', 'sk-ant-stub');
    const provider = new AnthropicProvider({ model: 'opus', effort: 'low', baseURL: `http://127.0.0.1:${(server.address() as AddressInfo).port}` });
    const foreign: AssistantBlock = { type: 'tool_use', id: 'call-1', name: 'read_file', input: '{"path":', signature: 'of-gemini' };
    await expect(provider.complete({ ...request, messages: [...request.messages, { role: 'assistant', content: [foreign] }] }, new AbortController().signal)).rejects.toThrow(RequestRejected);
    const sent = JSON.parse(bodies[0] ?? '{}') as { messages: { content: unknown[] }[] };
    expect(sent.messages[1]?.content).toEqual([{ type: 'tool_use', id: 'call-1', name: 'read_file', input: expect.any(Object) }]);
  });

  it('refuses a workspace in the folder it empties for the CLIs', async ({ expect }) => {
    const home = makeHome({ workspace: 'cli/work' });
    expect(() => loadConfig(home.path)).toThrow('which agentd empties when it starts');
  });

  it('refuses an unknown provider, effort or model name', async ({ expect }) => {
    const { daemon } = await start({ kind: 'fake' }, {});
    const session = await createSession(daemon.api);
    for (const selection of [{ provider: 'unknown' }, { provider: 'claude-cli', effort: 'xhigh' }, { provider: 'claude-cli', model: '--bare' }, { provider: 'claude-cli', speed: 'fast' }]) {
      await expect(createSession(daemon.api, selection)).rejects.toThrow('400');
      await expect(daemon.api.call('POST', `/v1/sessions/${session.id}/messages`, { text: 'hello', selection })).rejects.toThrow('400');
    }
  });
});

describe.concurrent('CLI status and sign-in', () => {
  it('lists each CLI with its version, sign-in state, models and efforts', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'claude-cli', model: 'opus', effort: 'xhigh' }, { codex: { signedIn: false }, opencode: { signedIn: false } });
    const { configured, cli } = await daemon.api.call<Overview>('GET', '/v1/providers');
    expect(configured).toEqual({ provider: 'claude-cli', model: 'opus', effort: 'extra_high', isStock: false });
    expect(cli).toMatchObject([
      { provider: 'claude-cli', name: 'Claude Code', path: stubPath(stubs.directory, 'claude'), version: '2.1.355', signedIn: true, worksSignedOut: false, problem: null, methods: ['browser'], login: null },
      { provider: 'codex-cli', name: 'Codex', path: stubPath(stubs.directory, 'codex'), version: '0.179.0', signedIn: false, worksSignedOut: false, problem: null, methods: ['browser', 'device'], login: null },
      { provider: 'grok-cli', name: 'Grok', path: stubPath(stubs.directory, 'grok'), version: '1.0.112', signedIn: true, worksSignedOut: false, problem: null, methods: ['device'], login: null },
      { provider: 'opencode-cli', name: 'OpenCode', path: stubPath(stubs.directory, 'opencode'), version: '2.6.7', signedIn: false, worksSignedOut: true, problem: null, methods: ['device'], login: null },
    ]);
    expect(cli[1]?.models).toEqual([
      { id: 'gpt-full', name: 'GPT-FULL', efforts: ['low', 'medium', 'high', 'extra_high', 'max'], defaultEffort: 'medium' },
      { id: 'gpt-small', name: 'GPT-SMALL', efforts: ['low', 'medium'], defaultEffort: 'medium' },
    ]);
    expect(cli[2]?.models).toEqual([
      { id: 'grok-4.7', name: 'Grok 4.7', efforts: ['low', 'high', 'extra_high'], defaultEffort: 'high' },
      { id: 'grok-4.5', name: 'grok-4.5', efforts: [], defaultEffort: null },
    ]);
    expect(cli[3]?.models.map(({ id, name }) => [id, name])).toEqual([['ollama/qwen2.5:0.5b', 'ollama/qwen2.5:0.5b'], ['opencode/big-pickle', 'opencode/big-pickle']]);
    expect(stubs.running()).toEqual([]);
  });

  it('reads the plan of each subscription, and says when an API key pays instead', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'claude-cli' }, { claude: { plan: 'max' }, codex: { plan: 'plus' }, grok: { plan: 'SuperGrok Plus' } });
    const plans = async () => (await daemon.api.call<Overview>('GET', '/v1/providers')).cli.map(({ plan, usesApiKey }) => [plan, usesApiKey]);
    expect(await plans()).toEqual([['max', false], ['plus', false], ['SuperGrok Plus', false], [null, false]]);
    stubs.set('claude', { plan: 'pro' });
    expect((await plans())[0], 'a plan is kept for a while').toEqual(['max', false]);
    stubs.set('claude', { plan: 'pro', login: 'completes' });
    await daemon.api.call('POST', '/v1/providers/claude-cli/login', { method: 'browser' });
    await until('the sign-in to end', async () => (await daemon.api.call<{ login: LoginView }>('GET', '/v1/providers/claude-cli/login')).login.state === 'completed');
    expect((await plans())[0], 'a new sign-in can bring another plan').toEqual(['pro', false]);
    expect(stubs.running()).toEqual([]);
  });

  it('never passes on a plan that the program did not state in plain words, or one of a signed-out account', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home);
    const planWith = async (tool: typeof claudeCli, script: object) => {
      stubs.set(tool.program as 'claude', script);
      const { plan, usesApiKey } = await readStatus(tool, new CliRunner(makeHome().path, [stubs.directory]));
      return [plan, usesApiKey];
    };
    expect(await planWith(claudeCli, { plan: 'max', apiKey: true })).toEqual([null, true]);
    expect(await planWith(codexCli, { apiKey: true })).toEqual([null, true]);
    expect(await planWith(codexCli, {})).toEqual([null, false]);
    expect(await planWith(codexCli, { signedIn: false })).toEqual([null, false]);
    expect(await planWith(grokCli, {})).toEqual([null, false]);
    expect(await planWith(claudeCli, { plan: '<b>max</b>' })).toEqual([null, false]);
    expect(await planWith(claudeCli, { plan: 'max', signedIn: false })).toEqual([null, false]);
  });

  it('reports only the configured provider when a client asks for that one', async ({ expect }) => {
    const { daemon } = await start({ kind: 'claude-cli', model: 'opus', effort: 'xhigh' }, {});
    const all = await daemon.api.call<Overview>('GET', '/v1/providers');
    const one = await daemon.api.call<Overview>('GET', '/v1/providers?configured=1');
    expect(one.configured).toEqual(all.configured);
    expect(one.cli).toEqual(all.cli.filter(({ provider }) => provider === 'claude-cli'));
  });

  it('names each Claude model with the version it runs, and falls back to families without inventing one', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home);
    const runner = new CliRunner(home.path, [stubs.directory]);
    const all = ['low', 'medium', 'high', 'extra_high', 'max'];
    expect((await readStatus(claudeCli, runner)).models).toEqual([
      { id: 'claude-opus-5-6', name: 'Opus 5.6', efforts: all, defaultEffort: null },
      { id: 'claude-fable-5-1', name: 'Fable 5.1', efforts: all, defaultEffort: null },
      { id: 'claude-sonnet-5-6', name: 'Sonnet 5.6', efforts: ['low', 'high'], defaultEffort: null },
      { id: 'claude-haiku-4-5-20251001', name: 'Haiku 4.5', efforts: [], defaultEffort: null },
      { id: 'internal-preview', name: 'Preview', efforts: [], defaultEffort: null },
    ]);
    expect(stubs.recorded('claude')).toEqual([]);
    stubs.set('claude', { catalogue: false });
    expect((await readStatus(claudeCli, runner)).models.map(({ id, name }) => [id, name])).toEqual([['fable', 'Fable'], ['opus', 'Opus'], ['sonnet', 'Sonnet'], ['haiku', 'Haiku']]);
  });

  it('lists no Grok model while signed out, and says that OpenCode 1 cannot be used', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, { grok: { signedIn: false }, opencode: { version: '1.18.4' } });
    const runner = new CliRunner(home.path, [stubs.directory]);
    expect(await readStatus(grokCli, runner)).toMatchObject({ version: '1.0.112', signedIn: false, models: [], problem: null });
    expect(await readStatus(openCodeCli, runner)).toMatchObject({
      version: '1.18.4',
      signedIn: null,
      models: [],
      problem: 'OpenCode cannot be used: this is version 1.18.4, and agentd needs OpenCode 2. Remove this version, then install OpenCode 2',
    });
  });

  it.for([
    ['grok-cli', 'https://accounts.x.ai/oauth2/device?user_code=ABCD-EFGH', 'ABCD-EFGH'],
    ['opencode-cli', 'https://opencode.ai/console/device?user_code=WXYZ-1234&client_id=opencode-cli', 'WXYZ-1234'],
  ] as const)('shows the link and code of a device sign-in to %s', async ([kind, url, code], { expect }) => {
    const { stubs, daemon } = await start({ kind: 'fake' }, {});
    const path = `/v1/providers/${kind}/login`;
    await expect(daemon.api.call('POST', path, { method: 'browser' })).rejects.toThrow('400');
    await daemon.api.call('POST', path, { method: 'device' });
    const shown = await until('the device code', async () => {
      const { login } = await daemon.api.call<{ login: LoginView }>('GET', path);
      return login.code !== null && login;
    });
    expect(shown).toMatchObject({ state: 'pending', url, code, acceptsCode: false });
    expect(await daemon.api.call('POST', `${path}/cancel`)).toMatchObject({ login: { state: 'cancelled' } });
    expect(stubs.running()).toEqual([]);
  });

  it('signs in to Claude Code with a pasted code, one sign-in at a time', async ({ expect }) => {
    const { daemon } = await start({ kind: 'fake' }, {});
    const path = '/v1/providers/claude-cli/login';
    expect(await daemon.api.call('POST', path, {})).toMatchObject({ login: { state: 'pending' } });
    await expect(daemon.api.call('POST', path, {})).rejects.toThrow('409');
    expect(await loginShows(daemon.api, 'claude-cli')).toMatchObject({ url: 'https://claude.ai/oauth/authorize?state=stub', code: null, acceptsCode: true });
    await daemon.api.call('POST', `${path}/code`, { code: 'good-code#stub' });
    expect(await loginEnds(daemon.api, 'claude-cli')).toMatchObject({ state: 'completed', url: null, error: null });
    await expect(daemon.api.call('POST', `${path}/code`, { code: 'good-code#stub' })).rejects.toThrow('409');
    expect(daemon.log.join('\n')).not.toContain('good-code');
  });

  it('shows the link and code of a Codex device sign-in, and cancels it', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'fake' }, {});
    const path = '/v1/providers/codex-cli/login';
    await daemon.api.call('POST', path, { method: 'device' });
    const shown = await until('the device code', async () => {
      const { login } = await daemon.api.call<{ login: LoginView }>('GET', path);
      return login.code !== null && login;
    });
    expect(shown).toMatchObject({ state: 'pending', url: 'https://auth.openai.com/codex/device', code: 'ABCD-EFGHI', acceptsCode: false });
    expect(JSON.stringify(shown)).not.toContain(TOKEN);
    expect(await daemon.api.call('POST', `${path}/cancel`)).toMatchObject({ login: { state: 'cancelled', url: null, code: null } });
    expect(stubs.running()).toEqual([]);
    await expect(daemon.api.call('POST', `${path}/cancel`)).rejects.toThrow('409');
  });

  it('reports a Codex sign-in that completes and one that fails', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'fake' }, { codex: { login: 'completes' } });
    const path = '/v1/providers/codex-cli/login';
    await daemon.api.call('POST', path, {});
    expect((await loginShows(daemon.api, 'codex-cli')).url).toBe('https://auth.openai.com/oauth/authorize?state=stub');
    expect(await loginEnds(daemon.api, 'codex-cli')).toMatchObject({ state: 'completed' });
    stubs.set('codex', { login: 'fails' });
    await daemon.api.call('POST', path, {});
    expect(await loginEnds(daemon.api, 'codex-cli')).toMatchObject({ state: 'failed', error: 'the sign-in stopped with exit code 1' });
  });

  it('refuses a sign-in that does not exist', async ({ expect }) => {
    const { daemon } = await start({ kind: 'fake' }, {});
    await expect(daemon.api.call('POST', '/v1/providers/claude-cli/login', { method: 'device' })).rejects.toThrow('400');
    await expect(daemon.api.call('POST', '/v1/providers/fake/login', {})).rejects.toThrow('404');
  });

  it('ends a sign-in that nobody finishes', async ({ expect }) => {
    const home = makeHome();
    const stubs = installStubs(home, {});
    const logins = new CliLogins(new CliRunner(home.path, [stubs.directory]), 500);
    expect(logins.start(codexCli, 'browser')).toMatchObject({ state: 'pending' });
    const ended = await until('the sign-in to time out', () => logins.view(codexCli)?.state !== 'pending' && logins.view(codexCli));
    expect(ended).toMatchObject({ state: 'timed_out', url: null });
    expect(stubs.running()).toEqual([]);
  });

  it('kills a waiting sign-in when the daemon stops', async ({ expect }) => {
    const { stubs, daemon } = await start({ kind: 'fake' }, {});
    await daemon.api.call('POST', '/v1/providers/claude-cli/login', {});
    await loginShows(daemon.api, 'claude-cli');
    await daemon.kill('SIGTERM');
    expect(stubs.running()).toEqual([]);
  });
});

describe.concurrent('named CLI accounts', () => {
  it('keeps CLI sign-in folders separate from Bot workspaces', ({ expect }) => {
    const home = makeHome({ workspace: 'provider-accounts/work' });
    expect(() => loadConfig(home.path)).toThrow('which holds provider sign-ins');
  });

  it.for(each)('keeps %s logins and turns in separate profiles', async ([kind, program], { expect }) => {
    const { home, daemon, stubs } = await start({ kind }, { [program]: { replies: [says('one'), says('two')] } });
    const path = '/v1/providers/' + kind + '/accounts';
    const method = program === 'claude' ? 'browser' : 'device';
    const change = (action: object) => daemon.api.call<{ id: string; login: LoginView }>('POST', path, action);
    const waiting = await change({ action: 'add', label: 'Work', method });
    const cancelled = await change({ action: 'add', label: 'Personal', method });
    expect(cancelled.id).not.toBe(waiting.id);
    for (const account of [waiting.id, cancelled.id]) {
      await until('the named login link', async () => (await change({ action: 'status', id: account })).login.url !== null);
    }
    expect((await change({ action: 'cancel', id: cancelled.id })).login.state).toBe('cancelled');
    expect((await change({ action: 'status', id: waiting.id })).login.state).toBe('pending');
    await expect(change({ action: 'remove', id: waiting.id })).rejects.toThrow('Cancel');
    await change({ action: 'cancel', id: waiting.id });

    stubs.set(program, { replies: [says('one'), says('two')], login: 'completes' });
    const signIn = async (label: string) => {
      const { id } = await change({ action: 'add', label, method });
      if (program === 'claude') await change({ action: 'submit', id, code: 'good-code#stub' });
      await until('the named login to finish', async () => (await change({ action: 'status', id })).login.state === 'completed');
      return id;
    };
    const id = await signIn('Work');
    const other = { id: await signIn('Personal') };
    await change({ action: 'default', id });
    await (await createSession(daemon.api)).send('one');
    await (await createSession(daemon.api, { provider: kind, account: other.id })).send('two');
    const variable = { claude: 'CLAUDE_CONFIG_DIR', codex: 'CODEX_HOME', grok: 'GROK_AUTH_PATH', opencode: 'XDG_DATA_HOME' }[program];
    const paths = stubs.recorded(program).map(({ env }) => env[variable]);
    expect(paths).toEqual([id, other.id].map((account) => join(home.path, 'provider-accounts', account, program === 'grok' ? 'auth.json' : '')));
    const logins = readFileSync(join(stubs.directory, 'login-paths.jsonl'), 'utf8').trim().split('\n');
    expect(logins.slice(-2).sort()).toEqual(paths.map((path) => JSON.stringify(path)).sort());
    await change({ action: 'remove', id: other.id });
    expect(readdirSync(join(home.path, 'provider-accounts'))).not.toContain(other.id);
  });
});
