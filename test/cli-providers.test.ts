import { once } from 'node:events';
import { chmodSync, existsSync, mkdirSync, readdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { text } from 'node:stream/consumers';
import { describe, it, onTestFinished, vi } from 'vitest';
import { AnthropicProvider } from '../src/anthropic.js';
import { claudeCli } from '../src/claude-cli.js';
import { CliLogins, type LoginView } from '../src/cli-login.js';
import { CliProvider, readStatus, type CliStatus } from '../src/cli-provider.js';
import { CliRunner } from '../src/cli-runner.js';
import type { ApiClient } from '../src/client.js';
import { codexCli } from '../src/codex-cli.js';
import { loadConfig } from '../src/config.js';
import type { SessionView } from '../src/engine.js';
import type { AgentEvent } from '../src/events.js';
import { RequestRejected, type AssistantBlock, type ModelRequest } from '../src/provider.js';
import type { Selection } from '../src/selection.js';
import { buildConversation } from '../src/session.js';
import { makeHome, processesNaming, root, Session, spawnDaemon, until, type Home } from './helpers.js';

type Program = 'claude' | 'codex';
type Reply = { answer?: { text: string; tool_calls: { name: string; input: string }[] }; error?: string; stderr?: string; ownTool?: string; reconnects?: boolean; refused?: boolean; crash?: boolean; hang?: boolean };
type Script = { signedIn?: boolean; catalogue?: boolean; replies?: Reply[]; login?: 'completes' | 'fails' };
type RecordedCall = { args: string[]; env: Record<string, string>; prompt: string; image?: string; instructions: string };
type Overview = { configured: Selection; cli: (CliStatus & { login: LoginView | null })[] };

const TOKEN = 'sk-stub-token-1234567890';
const says = (text: string): Reply => ({ answer: { text, tool_calls: [] } });
const calls = (name: string, input: unknown): Reply => ({ answer: { text: '', tool_calls: [{ name, input: JSON.stringify(input) }] } });
const both = [
  ['claude-cli', 'claude'],
  ['codex-cli', 'codex'],
] as const;

function installStubs(home: Home, scripts: Partial<Record<Program, Script>>) {
  const directory = join(home.path, 'stubs');
  mkdirSync(directory, { recursive: true });
  const set = (program: Program, script: Script) => writeFileSync(join(directory, `${program}.json`), JSON.stringify(script));
  for (const program of ['claude', 'codex'] as const) {
    set(program, scripts[program] ?? {});
    writeFileSync(join(directory, program), `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'test/stub-cli.mjs')}' '${directory}' ${program} "$@"\n`);
    chmodSync(join(directory, program), 0o755);
  }
  const recorded = (program: Program): RecordedCall[] => {
    const journal = join(directory, `${program}.jsonl`);
    if (!existsSync(journal)) return [];
    return readFileSync(journal, 'utf8').trim().split('\n').map((line) => JSON.parse(line) as RecordedCall);
  };
  return { directory, set, recorded, running: () => processesNaming(directory) };
}

async function start(provider: Record<string, unknown>, scripts: Partial<Record<Program, Script>>) {
  const home = makeHome({ provider });
  const stubs = installStubs(home, scripts);
  const env = { PATH: `${stubs.directory}:${process.env.PATH}`, ANTHROPIC_API_KEY: 'sk-ant-not-for-the-cli', OPENAI_API_KEY: 'sk-not-for-the-cli' };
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

describe.concurrent('a turn on a CLI subscription', () => {
  it.for(both)('runs the tools of agentd through %s, and asks before an unsafe one', async ([kind, program], { expect }) => {
    const { home, stubs, daemon } = await start({ kind }, { [program]: { replies: [calls('write_file', { path: 'note.txt', content: 'hi' }), says('done')] } });
    const session = await createSession(daemon.api);
    const waiting = await session.send('write a note');
    expect(waiting).toMatchObject({ status: 'waiting_approval', approvals: [{ tool: 'write_file', input: { path: 'note.txt', content: 'hi' } }] });
    expect(home.read('note.txt')).toBeNull();
    expect(stubs.running()).toEqual([]);

    expect((await session.decideNext('approve')).lastTurn).toMatchObject({ status: 'completed' });
    expect(home.read('note.txt')).toBe('hi');
    expect(await session.reply()).toBe('done');
    const [first, second] = stubs.recorded(program);
    expect(first?.instructions).toContain('"name":"write_file"');
    expect(first?.prompt).toContain('write a note');
    expect(second?.prompt).toContain('"role":"tool"');
  });

  it.for(both)('starts %s with its own tools off and without the keys of agentd', async ([kind, program], { expect }) => {
    const { home, stubs, daemon } = await start({ kind }, { [program]: { replies: [says('hello')] } });
    await (await createSession(daemon.api)).send('hello');
    const [call] = stubs.recorded(program);
    const off = { claude: ['--tools', '', '--safe-mode', '--strict-mcp-config'], codex: ['--ignore-user-config', 'features.shell_tool=false', 'default_permissions="agentd"'] };
    expect(call?.args).toEqual(expect.arrayContaining(off[program]));
    expect(Object.keys(call?.env ?? {}).filter((name) => /KEY|TOKEN|SECRET/.test(name))).toEqual([]);
    expect(readdirSync(join(home.path, 'cli'))).toEqual([]);
  });

  it.for(['command_execution', 'tool_call'])('refuses a Codex turn that used its own %s', async (ownTool, { expect }) => {
    const { daemon } = await start({ kind: 'codex-cli' }, { codex: { replies: [{ ...says('done'), ownTool }] } });
    const { lastTurn } = await (await createSession(daemon.api)).send('hello');
    expect(lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining(`its own ${ownTool} tool`) });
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

  it.for(both)('reports that %s is not signed in, and shows no token', async ([kind, program], { expect }) => {
    const { daemon } = await start({ kind }, { [program]: { signedIn: false, replies: [{ error: `401 for ${TOKEN}`, stderr: TOKEN }] } });
    const { lastTurn } = await (await createSession(daemon.api)).send('hello');
    expect(lastTurn).toMatchObject({ status: 'failed', reason: expect.stringMatching(/is not signed in: sign in from Settings, or run (claude auth|codex) login$/) });
  });

  it.for(both)('reports an error and a crash of %s without tokens, and the session goes on', async ([kind, program], { expect }) => {
    const { stubs, daemon } = await start({ kind }, { [program]: { replies: [{ error: `overloaded ${TOKEN}`, stderr: TOKEN }] } });
    const session = await createSession(daemon.api);
    const failed = await session.send('hello');
    expect(failed.lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('overloaded [redacted]') });
    stubs.set(program, { replies: [{ crash: true }] });
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'failed', reason: expect.stringContaining('crashed with SIGSEGV') });
    expect(JSON.stringify([await session.events(), daemon.log])).not.toContain(TOKEN);
    stubs.set(program, { replies: [says('back')] });
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
  });

  it.for(both)('kills %s when the user stops the turn', async ([kind, program], { expect }) => {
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
    const runner = new CliRunner(home.path, [stubs.directory, ...(process.env.PATH ?? '').split(':')]);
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

  it('says how to fix a missing program', async ({ expect }) => {
    const runner = new CliRunner(makeHome().path, []);
    await expect(new CliProvider(claudeCli, runner, {}).complete(request, new AbortController().signal)).rejects.toThrow('cannot find claude: install it, or add its folder to the PATH of the daemon');
    expect(await readStatus(codexCli, runner)).toEqual({ provider: 'codex-cli', name: 'Codex', path: null, version: null, signedIn: null, models: [] });
  });
});

describe.concurrent('choosing a provider, model and effort', () => {
  it.for([
    ['claude-cli', 'claude', 'opus', 'low', 'low'],
    ['claude-cli', 'claude', 'opus', 'extra_high', 'xhigh'],
    ['claude-cli', 'claude', 'opus', 'max', 'max'],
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
    const again = await spawnDaemon(home, { env: { PATH: `${stubs.directory}:${process.env.PATH}` } });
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
        { kind: 'segment_started', system: '', tools: [], summary: null, memoryThrough: 0 },
        { kind: 'turn_started', turnId: 'one', text: 'one', context: '', memoryThrough: 0 },
        { kind: 'assistant_message', turnId: 'one', content, stopReason: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 }, model: 'opus' },
        { kind: 'turn_ended', turnId: 'one', status: 'completed', reason: '' },
        { kind: 'turn_started', turnId: 'two', text: 'two', context: '', memoryThrough: 0, selection: second },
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
    const { stubs, daemon } = await start({ kind: 'claude-cli', model: 'opus', effort: 'xhigh' }, { codex: { signedIn: false } });
    const { configured, cli } = await daemon.api.call<Overview>('GET', '/v1/providers');
    expect(configured).toEqual({ provider: 'claude-cli', model: 'opus', effort: 'extra_high' });
    expect(cli).toMatchObject([
      { provider: 'claude-cli', path: join(stubs.directory, 'claude'), version: '2.1.355', signedIn: true, login: null },
      { provider: 'codex-cli', path: join(stubs.directory, 'codex'), version: '0.179.0', signedIn: false, login: null },
    ]);
    expect(cli[1]?.models).toEqual([
      { id: 'gpt-full', name: 'GPT-FULL', efforts: ['low', 'medium', 'high', 'extra_high', 'max'], defaultEffort: 'medium' },
      { id: 'gpt-small', name: 'GPT-SMALL', efforts: ['low', 'medium'], defaultEffort: 'medium' },
    ]);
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
