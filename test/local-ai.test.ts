import { mkdirSync, writeFileSync } from 'node:fs';
import { createServer, type IncomingMessage } from 'node:http';
import type { AddressInfo } from 'node:net';
import { join } from 'node:path';
import { describe, it, onTestFinished } from 'vitest';
import { cloudModel, contextOf, FALLBACK, isGoodEnough, localModels, preparedName } from '../src/local-ai/choose.js';
import { amdGpus, bestGpus, nvidiaGpus, registryGpus, type Computer } from '../src/local-ai/computer.js';
import { Ollama } from '../src/local-ai/ollama.js';
import { LocalAi } from '../src/local-ai/setup.js';
import { Providers } from '../src/providers.js';
import { makeHome, until } from './helpers.js';

const GB = 1e9;
const MIB = 1_048_576;
const computer = (change: Partial<Computer> = {}): Computer => ({ memory: 32 * GB, cores: 8, gpus: [], freeDisk: 500 * GB, ...change });
const card = (gigabytes: number, maker: 'nvidia' | 'amd' | 'other' = 'nvidia') => ({ name: `${maker} ${gigabytes}`, memory: gigabytes * GB, maker });

describe('what a computer can run', () => {
  it('reads graphics cards from each system', ({ expect }) => {
    expect(nvidiaGpus('NVIDIA GeForce RTX 4070, 12282\nNVIDIA RTX A2000, 6138\n\n')).toEqual([
      { name: 'NVIDIA GeForce RTX 4070', memory: 12_282 * MIB, maker: 'nvidia' },
      { name: 'NVIDIA RTX A2000', memory: 6_138 * MIB, maker: 'nvidia' },
    ]);
    expect(nvidiaGpus('NVIDIA-SMI has failed because it could not talk to the driver')).toEqual([]);
    const key = String.raw`HKEY_LOCAL_MACHINE\SYSTEM\CurrentControlSet\Control\Class\{4d36e968-e325-11ce-bfc1-08002be10318}`;
    const registry = `${key}\\0000\r\n    DriverDesc    REG_SZ    AMD Radeon RX 7800 XT\r\n    HardwareInformation.qwMemorySize    REG_QWORD    0x3ff000000\r\n\r\n${key}\\0001\r\n    DriverDesc    REG_SZ    Intel(R) UHD Graphics\r\n`;
    expect(registryGpus(registry)).toEqual([{ name: 'AMD Radeon RX 7800 XT', memory: 0x3ff000000, maker: 'amd' }]);
    const root = makeHome().path;
    for (const [name, vendor] of [['card0', '0x8086'], ['card1', '0x1002']] as const) {
      mkdirSync(join(root, 'sys/class/drm', name, 'device'), { recursive: true });
      writeFileSync(join(root, 'sys/class/drm', name, 'device/vendor'), `${vendor}\n`);
      writeFileSync(join(root, 'sys/class/drm', name, 'device/mem_info_vram_total'), '17163091968\n');
    }
    expect(amdGpus(root)).toEqual([{ name: 'AMD graphics card', memory: 17_163_091_968, maker: 'amd' }]);
    expect(amdGpus(join(root, 'nothing'))).toEqual([]);
  });

  it('adds up the cards of one maker, and never those of two', ({ expect }) => {
    expect(bestGpus([card(8), card(8), card(12, 'amd'), card(64, 'other')])).toEqual({ maker: 'nvidia', name: 'nvidia 8', memory: 16 * GB });
    expect(bestGpus([card(64, 'other')])).toBeNull();
  });

  it('tries the largest local model that fits first, and one small model without a graphics card', ({ expect }) => {
    const chosen = (change: Partial<Computer>) => localModels(FALLBACK, computer(change));
    expect(chosen({ gpus: [card(48)] })).toEqual({ models: ['qwen3.8:27b', 'gemma4:12b', 'qwen3.5:4b'], isSlow: false });
    expect(chosen({ gpus: [card(12)] })).toEqual({ models: ['gemma4:12b', 'qwen3.5:4b'], isSlow: false });
    expect(chosen({ gpus: [card(4)] })).toEqual({ models: ['qwen3.5:4b'], isSlow: true });
    expect(chosen({})).toEqual({ models: ['qwen3.5:4b'], isSlow: true });
    expect(chosen({ memory: 8 * GB })).toEqual({ models: [], isSlow: true });
  });

  it('offers a cloud model only when the plan includes it', ({ expect }) => {
    expect(['free', 'pro', 'max', 'team'].map((plan) => cloudModel(FALLBACK, plan))).toEqual([null, 'glm-5.3-flash:cloud', 'glm-5.3-flash:cloud', 'glm-5.3-flash:cloud']);
  });

  it('accepts a model that calls the tool and answers in time', ({ expect }) => {
    const good = { calledTool: true, promptPerSecond: 900, tokensPerSecond: 40 };
    expect(isGoodEnough(good)).toBe(true);
    for (const change of [{ calledTool: false }, { promptPerSecond: 60 }, { promptPerSecond: 0 }, { tokensPerSecond: 3 }]) expect(isGoodEnough({ ...good, ...change })).toBe(false);
  });

  it('knows the context of a model that Skydocked prepared, and summarizes a chat before Ollama would cut it', ({ expect }) => {
    const model = preparedName('qwen3.5:4b');
    expect(model).toBe('skydocked/qwen3.5:4b-32k');
    expect(contextOf(model)).toBe(32_768);
    expect(contextOf('qwen3.5:4b')).toBeUndefined();
    const providers = new Providers({ kind: 'ollama', model } as never, [], {} as never, {} as never, {} as never, '');
    expect(providers.compactAt(null, 150_000)).toBe(24_576);
    expect(providers.compactAt({ provider: 'ollama', model }, 10_000)).toBe(10_000);
    expect(providers.compactAt({ provider: 'openrouter', model }, 150_000)).toBe(150_000);
    expect(providers.compactAt({ provider: 'ollama', model: 'qwen3.5:4b' }, 150_000)).toBe(150_000);
  });
});

type Behaviour = { models: string[]; tokensPerSecond: Record<string, number>; plan?: string | undefined; pullFails?: boolean; hangs?: boolean };

/** Answers like Ollama 0.40.26. It proves what Skydocked does with the answers, not what a model says. */
async function fakeOllama(change: Partial<Behaviour> = {}) {
  const state: Behaviour = { models: [], tokensPerSecond: {}, ...change };
  const asked: string[] = [];
  const read = async (request: IncomingMessage) => {
    let text = '';
    for await (const chunk of request) text += chunk;
    return (text ? JSON.parse(text) : {}) as { model: string };
  };
  const server = createServer((request, reply) => void (async () => {
    const { model } = await read(request);
    const send = (body: unknown, status = 200) => reply.writeHead(status, { 'content-type': 'application/json' }).end(`${JSON.stringify(body)}\n`);
    if (!['/api/version', '/api/tags', '/api/me', '/api/experimental/model-recommendations'].includes(request.url!)) asked.push(`${request.url} ${model}`);
    switch (request.url) {
      case '/api/version': return send({ version: '0.40.26' });
      case '/api/tags': return send({ models: state.models.map((name) => ({ name })) });
      case '/api/me': return state.plan ? send({ name: 'person', email: 'person@example.com', plan: state.plan }) : send({ error: 'unauthorized', signin_url: 'https://ollama.com/connect?name=here&key=abc' }, 401);
      case '/api/pull':
        if (state.hangs) return void reply.writeHead(200).write(`${JSON.stringify({ status: 'pulling', digest: 'sha256:a', total: 100, completed: 40 })}\n`);
        if (state.pullFails) return send({ error: 'no space left on device' });
        state.models.push(model);
        reply.write(`${JSON.stringify({ status: 'pulling', digest: 'sha256:a', total: 100, completed: 100 })}\n`);
        return void reply.end(`${JSON.stringify({ status: 'success' })}\n`);
      case '/api/create': state.models.push(model); return send({ status: 'success' });
      case '/api/delete': state.models = state.models.filter((name) => name !== model); return send({});
      case '/api/chat': {
        const rate = Object.entries(state.tokensPerSecond).find(([name]) => model.includes(name))?.[1] ?? 50;
        const call = { function: { name: 'create_reminder', arguments: { text: 'water the plants', at: '2027-01-12T18:30' } } };
        return send({ message: { role: 'assistant', content: '', tool_calls: [call] }, prompt_eval_count: 1_000, prompt_eval_duration: 1e9, eval_count: rate, eval_duration: 1e9 });
      }
      default: return send({ error: 'not found' }, 404);
    }
  })());
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
  onTestFinished(() => { server.closeAllConnections(); server.close(); });
  return { state, asked, url: `http://127.0.0.1:${(server.address() as AddressInfo).port}/v1` };
}

const noProgram = { path: () => null, install: () => Promise.reject(new Error('nothing may be installed')), start: () => Promise.reject(new Error('nothing may start')), close: () => {} };

function localAi(url: string, here: Partial<Computer>, sizes = 5 * GB) {
  let changes = 0;
  const local = new LocalAi(makeHome().path, url, () => null, () => { changes += 1; }, { computer: async () => computer(here), sizeOf: async () => sizes, program: noProgram });
  onTestFinished(() => local.close());
  const ended = () => until('local AI to be set up', async () => { const { run } = await local.view(); return run && run.state !== 'pending' && run; });
  return { local, ended, changes: () => changes };
}

describe('setting up local AI', () => {
  it('downloads the largest model that fits, prepares its context, tries it and names it as the result', async ({ expect }) => {
    const { asked, url } = await fakeOllama();
    const { local, ended, changes } = localAi(url, { gpus: [card(12)] });
    expect(await local.view()).toMatchObject({ server: 'running', gpu: { name: 'nvidia 12' }, model: 'gemma4:12b', isSlow: false, download: 5 * GB, hasRoom: true, plan: null, run: null });
    expect(local.start({ cloud: false })).toMatchObject({ state: 'pending' });
    expect(local.start({ cloud: false })).toBe('running');
    expect(await ended()).toMatchObject({ state: 'completed', result: 'skydocked/gemma4:12b-32k', error: null });
    expect(asked).toEqual(['/api/pull gemma4:12b', '/api/create skydocked/gemma4:12b-32k', '/api/chat skydocked/gemma4:12b-32k']);
    expect(changes()).toBe(1);
  });

  it('falls back to a smaller model when one is slow, and deletes only what it downloaded', async ({ expect }) => {
    const { state, url } = await fakeOllama({ models: ['qwen3.8:27b'], tokensPerSecond: { 'qwen3.8': 2, gemma4: 3 } });
    const { local, ended } = localAi(url, { gpus: [card(48)] });
    local.start({ cloud: false });
    expect(await ended()).toMatchObject({ state: 'completed', result: 'skydocked/qwen3.5:4b-32k' });
    expect(state.models).toEqual(['qwen3.8:27b', 'qwen3.5:4b', 'skydocked/qwen3.5:4b-32k']);
  });

  it('says so when no model is quick enough, and leaves the disk as it was', async ({ expect }) => {
    const { state, url } = await fakeOllama({ tokensPerSecond: { 'qwen3.5': 2 } });
    const { local, ended } = localAi(url, {});
    expect(await local.view()).toMatchObject({ model: 'qwen3.5:4b', isSlow: true, gpu: null });
    local.start({ cloud: false });
    expect(await ended()).toMatchObject({ state: 'too_slow', result: null, waitSeconds: 19 });
    expect(state.models).toEqual([]);
  });

  it('downloads nothing that does not fit in memory or on the disk', async ({ expect }) => {
    const { asked, url } = await fakeOllama();
    const small = localAi(url, { memory: 8 * GB });
    small.local.start({ cloud: false });
    expect(await small.ended()).toMatchObject({ state: 'failed', error: expect.stringContaining('does not have enough memory') });
    const full = localAi(url, { gpus: [card(12)], freeDisk: 6 * GB });
    expect(await full.local.view()).toMatchObject({ hasRoom: false });
    full.local.start({ cloud: false });
    expect(await full.ended()).toMatchObject({ state: 'failed', error: expect.stringContaining('not enough free disk space') });
    expect(asked).toEqual([]);
  });

  it('stops a download when the user cancels, and starts again', async ({ expect }) => {
    const { state, url } = await fakeOllama({ hangs: true });
    const { local, ended } = localAi(url, { gpus: [card(8)] });
    expect(await local.cancel()).toBeNull();
    local.start({ cloud: false });
    await until('the download to start', async () => (await local.view()).run?.received === 40);
    expect(await local.cancel()).toMatchObject({ state: 'cancelled', error: null, total: 100 });
    state.hangs = false;
    local.start({ cloud: false });
    expect(await ended()).toMatchObject({ state: 'completed' });
  });

  it('passes on why a download failed', async ({ expect }) => {
    const { url } = await fakeOllama({ pullFails: true });
    const { local, ended } = localAi(url, { gpus: [card(8)] });
    local.start({ cloud: false });
    expect(await ended()).toMatchObject({ state: 'failed', error: 'Ollama could not download qwen3.5:4b: no space left on device' });
  });

  it('shows the page that signs in to Ollama, waits for it, and picks a cloud model of the plan', async ({ expect }) => {
    const { state, url } = await fakeOllama();
    const { local, ended } = localAi(url, {});
    local.start({ cloud: true });
    await until('the sign-in page', async () => (await local.view()).run?.signInUrl === 'https://ollama.com/connect?name=here&key=abc');
    state.plan = 'Pro';
    expect(await ended()).toMatchObject({ state: 'completed', result: 'glm-5.3-flash:cloud', signInUrl: null });
    expect(await local.view()).toMatchObject({ plan: 'pro' });
    state.plan = 'free';
    local.start({ cloud: true });
    expect(await ended()).toMatchObject({ state: 'failed', error: expect.stringContaining('includes none of the cloud models') });
  });

  it('never sets up an Ollama on another computer', ({ expect }) => {
    expect(new LocalAi(makeHome().path, 'https://ollama.example.com/v1', () => null, () => {}).start({ cloud: false })).toBe('elsewhere');
  });

  it('passes on only a sign-in page of Ollama', async ({ expect }) => {
    const server = createServer((_request, reply) => reply.writeHead(401).end(JSON.stringify({ error: 'unauthorized', signin_url: 'https://ollama.com.example.net/connect' })));
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    onTestFinished(() => void server.close());
    expect(await new Ollama(`http://127.0.0.1:${(server.address() as AddressInfo).port}/v1`).account()).toEqual({ signedIn: false, url: null });
  });
});
