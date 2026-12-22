import { chmodSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import { FakeProvider } from '../src/fake.js';
import type { ModelReply, ModelRequest } from '../src/provider.js';
import { call, everythingServer, isAlive, makeHome, runCli, Session, shell, spawnDaemon, startInProcess, until } from './helpers.js';

const everything = { command: process.execPath, args: [everythingServer], safeTools: ['echo'] };
const mcpPids = (home: string) =>
  readdirSync('/proc').filter((pid) => {
    try {
      return /^\d+$/.test(pid) && readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`AGENTD_OWNER=${home}:mcp:`) && isAlive(Number(pid));
    } catch {
      return false;
    }
  });

describe.concurrent('daemon', () => {
  it('lets only one daemon use a home', async ({ expect }) => {
    const home = makeHome();
    const first = await spawnDaemon(home);
    await expect(spawnDaemon(home)).rejects.toThrow('another daemon is already running');
    await first.kill();
    await spawnDaemon(home);
  });

  it('keeps its files private and refuses a readable secrets file', async ({ expect }) => {
    const home = makeHome();
    const { daemon } = await startInProcess(home);
    for (const name of ['token', 'agentd.sqlite', 'endpoint.json']) expect(statSync(join(home.path, name)).mode & 0o077, name).toBe(0);
    await daemon.stop();
    chmodSync(join(home.path, 'secrets.json'), 0o644);
    await expect(startInProcess(home)).rejects.toThrow('is readable by other users');
  });

  it('starts a turn once when a client repeats its request', async ({ expect }) => {
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    const answers = await Promise.all([1, 2, 3].map(() => session.post(shell('true'), 'same-turn')));
    expect(answers.map((answer) => answer.result).sort()).toEqual(['duplicate', 'duplicate', 'started']);
    await session.settled();
    await expect(session.post('another')).rejects.toThrow('409');
  });

  it('ends a turn that never stops calling tools', async ({ expect }) => {
    const { api } = await startInProcess(makeHome({ maxModelCallsPerTurn: 3 }));
    const session = await Session.create(api);
    const view = await session.send(Array.from({ length: 10 }, () => call('list_files', {})).join('\n'));
    expect(view.lastTurn).toMatchObject({ status: 'failed', reason: 'stopped after 3 model calls' });
    expect(await session.results()).toHaveLength(3);
  });

  it('ends the turn when the model call fails, and the next turn works', async ({ expect }) => {
    class Flaky extends FakeProvider {
      override complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        if (JSON.stringify(request.messages.at(-1)?.content.at(-1)).includes('fail now')) throw new Error('overloaded');
        return super.complete(request, signal);
      }
    }
    const { api } = await startInProcess(makeHome(), new Flaky());
    const session = await Session.create(api);
    expect((await session.send('fail now')).lastTurn).toMatchObject({ status: 'failed', reason: 'model call failed: overloaded' });
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
  });

  it('summarizes a long conversation and drops the old messages from later requests', async ({ expect }) => {
    const provider = new FakeProvider();
    const { api } = await startInProcess(makeHome({ compactAtTokens: 1_500 }), provider);
    const session = await Session.create(api);
    await session.send(`the launch code word is heron ${'filler '.repeat(1_500)}END-OF-FIRST`);
    await session.send('recall heron');
    expect(await session.reply()).toContain('the launch code word is heron');
    const segments = (await session.events()).filter((event) => event.kind === 'segment_started');
    expect(segments).toHaveLength(2);
    expect(provider.requests.filter((request) => !request.allowTools)).toHaveLength(1);
    const last = JSON.stringify(provider.requests.at(-1));
    expect(last).toContain('Summary of the conversation so far');
    expect(last).not.toContain('END-OF-FIRST');
  });

  it('gives new sessions what earlier sessions saved', async ({ expect }) => {
    const { api } = await startInProcess(makeHome({ memoryTokenBudget: 20 }));
    const [first, open] = [await Session.create(api), await Session.create(api)];
    await open.send('hello');
    await first.post([call('remember', { fact: 'the dentist is on Friday' }), call('remember', { fact: 'x'.repeat(200) })].join('\n'));
    await first.approveAll();
    expect((await first.results())[1]).toMatchObject({ status: 'error', output: expect.stringContaining('memory is full') });
    for (const session of [open, await Session.create(api)]) {
      await session.send('recall dentist');
      expect(await session.reply()).toBe('- the dentist is on Friday');
    }
  });

  it('resumes a stream from the last event a client saw', async ({ expect }) => {
    const warnings: string[] = [];
    process.on('warning', (warning) => warnings.push(warning.name));
    const { api } = await startInProcess(makeHome());
    const session = await Session.create(api);
    const stop = new AbortController();
    const live: number[] = [];
    const following = (async () => {
      for await (const event of api.events(session.id, 0, stop.signal)) live.push(event.seq);
    })().catch(() => {});
    await session.send(Array.from({ length: 30 }, () => call('list_files', {})).join('\n'));
    const all = (await session.events()).map((event) => event.seq);
    await until('the stream to catch up', () => live.length >= all.length);
    expect(live).toEqual(all);
    const late: number[] = [];
    for await (const event of api.events(session.id, all[50] ?? 0)) {
      late.push(event.seq);
      if (event.seq === all.at(-1)) break;
    }
    expect(late).toEqual(all.slice(51));
    stop.abort();
    await following;
    expect(warnings).not.toContain('MaxListenersExceededWarning');
  });
});

describe.concurrent('MCP servers', () => {
  it('starts a new server after the old one dies', async ({ expect }) => {
    const home = makeHome({ mcpServers: { everything } });
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.send(call('mcp__everything__echo', { message: 'one' }));
    const [pid] = mcpPids(home.path);
    process.kill(Number(pid), 'SIGKILL');
    const echoed = await until('the server to answer again', async () => {
      await session.send(call('mcp__everything__echo', { message: 'two' }));
      const last = (await session.results()).at(-1);
      if (last?.status === 'ok') return last;
      expect(last?.output).toBe('MCP error -32000: Connection closed');
      return false;
    });
    expect(echoed.output).toBe('Echo: two');
    expect(mcpPids(home.path)).not.toContain(pid);
  });

  it('works without a server that does not start, and leaves no process behind', async ({ expect }) => {
    const provider = new FakeProvider();
    const mute = { command: 'sleep', args: ['300'], timeoutMs: 500 };
    const home = makeHome({ mcpServers: { missing: { command: 'no-such-program' }, mute, everything } });
    const { api } = await startInProcess(home, provider);
    const session = await Session.create(api);
    expect((await session.send('hello')).lastTurn).toMatchObject({ status: 'completed' });
    const names = provider.requests[0]?.tools.map((tool) => tool.name) ?? [];
    expect(names).toContain('mcp__everything__echo');
    expect(names.some((name) => name.startsWith('mcp__mute') || name.startsWith('mcp__missing'))).toBe(false);
    await until('the mute server to be gone', () => mcpPids(home.path).length === 1, 5_000);
  });
});

it('follows a turn to its next stop when calls are approved out of order', async ({ expect }) => {
  class TwoCalls extends FakeProvider {
    override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
      const reply = await super.complete(request, signal);
      if (request.messages.length > 1) return reply;
      const use = (id: string) => ({ type: 'tool_use' as const, id, name: 'write_file', input: { path: `${id}.txt`, content: id } });
      return { ...reply, stopReason: 'tool_use', content: [use('first'), use('second')] };
    }
  }
  const home = makeHome();
  await startInProcess(home, new TwoCalls());
  const id = (await runCli(home, 'new')).stdout.trim();
  expect((await runCli(home, 'send', id, 'go')).stdout).toContain(`agentctl approve ${id} second`);
  expect((await runCli(home, 'approve', id, 'second')).code).toBe(0);
  expect(home.read('second.txt')).toBeNull();
  expect((await runCli(home, 'approve', id, 'first')).stdout).toContain('[turn completed]');
  expect([home.read('first.txt'), home.read('second.txt')]).toEqual(['first', 'second']);
});

it('still reports a command whose processes it may not signal', async ({ expect }) => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  await session.send(shell('echo done'));
  const spy = vi.spyOn(process, 'kill').mockImplementation(() => {
    throw Object.assign(new Error('kill EPERM'), { code: 'EPERM' });
  });
  await session.decideNext('approve').finally(() => spy.mockRestore());
  expect(await session.results()).toMatchObject([{ status: 'ok' }]);
});
