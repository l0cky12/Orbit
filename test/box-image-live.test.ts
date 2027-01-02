import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { FlyProvider } from '../src/boxes/fly-provider.js';
import { FakeClouds, FLY_TOKEN } from './fake-clouds.js';

type MachineConfig = { env: Record<string, string>; guest: { cpus: number; memory_mb: number }; mounts: { path: string }[]; processes: { user: string; exec: string[] }[] };

const image = process.env.SKYDOCKED_BOX_IMAGE_TEST;
const token = 'boxTokenForTests';
const docker = (...command: string[]) => execFileSync('docker', command, { encoding: 'utf8' }).trim();

/** What Skydocked really asks Fly.io for, and the secret that Fly.io puts next to it. */
async function askedOfFly(): Promise<MachineConfig> {
  const clouds = new FakeClouds();
  const tokens = { create: async () => token, get: async () => token, forget: async () => {} };
  await new FlyProvider({ token: FLY_TOKEN, image: image ?? '', tokens, redact: (text) => text, send: clouds.fetch }).createBox({ name: 'dev', region: 'iad', size: '2x-2gb' });
  return clouds.apps[0]?.machines[0]?.config as MachineConfig;
}

/** Needs Docker and the image: `SKYDOCKED_BOX_IMAGE_TEST=orbit-box:debian13 npx vitest run test/box-image-live.test.ts` */
describe.skipIf(image === undefined)('the box image, started the way Fly.io starts it', () => {
  const name = `skydocked-fly-${randomUUID()}`;
  let config: MachineConfig;

  /** Fly.io gives a Machine a new root disk at each start and keeps the volume only. Its root may mount, as in a virtual machine. */
  async function start() {
    const { env, guest, mounts, processes } = config;
    const [boot] = processes;
    if (!boot) throw new Error('the Machine has no process');
    const [file = '', ...args] = boot.exec;
    const memory = `${guest.memory_mb}m`;
    docker(
      ...['run', '--detach', '--name', name, '--privileged', '--user', boot.user, '--memory', memory, '--memory-swap', memory, '--cpus', String(guest.cpus)],
      ...Object.entries({ ...env, ORBIT_BOX_TOKEN: token }).flatMap(([key, value]) => ['--env', `${key}=${value}`]),
      ...['--volume', `${name}:${mounts[0]?.path}`, '--publish', `127.0.0.1::${env.ORBIT_BOX_PORT}`, '--entrypoint', file, image ?? '', ...args],
    );
    const address = `http://${docker('port', name, `${env.ORBIT_BOX_PORT}/tcp`)}/healthz`;
    await vi.waitFor(async () => expect(await (await fetch(address)).json()).toEqual({ agentd: true, desktop: true }), { timeout: 60_000, interval: 250 });
  }
  const asSkydocked = (...command: string[]) => docker('exec', '--user', 'orbit', '--env', 'HOME=/home/orbit', name, ...command);

  beforeAll(async () => {
    config = await askedOfFly();
    await start();
  }, 70_000);
  afterAll(() => {
    docker('rm', '--force', '--volumes', name);
    docker('volume', 'rm', '--force', name);
  });

  it('runs a command of a Bot in a sandbox', () => {
    expect(asSkydocked('bwrap', '--unshare-all', '--ro-bind', '/', '/', '--proc', '/proc', '--dev', '/dev', 'id', '--user')).toBe('1000');
    const listTools = `
      const authorization = 'Bearer ' + require('node:fs').readFileSync('/home/orbit/.agentd/token', 'utf8');
      fetch('http://127.0.0.1:7717/v1/tools', { headers: { authorization } }).then(async (answer) => console.log(await answer.text()));`;
    const { tools } = JSON.parse(asSkydocked('node', '--eval', listTools)) as { tools: { name: string }[] };
    expect(tools).toContainEqual(expect.objectContaining({ name: 'run_command', available: true }));
  });

  it('has the Tailscale program, which the user of the box can run', () => {
    expect(asSkydocked('sh', '-c', '/opt/orbit/dist/orbit-tailnet --help 2>&1')).toContain('the folder that holds the state of this account');
  });

  it('keeps the files of the user when it stops and starts, and nothing else', async () => {
    asSkydocked('sh', '-c', 'echo kept > /workspace/note && echo kept > /home/orbit/note && echo lost > /tmp/note');
    docker('rm', '--force', '--volumes', name);
    await start();
    expect(asSkydocked('cat', '/workspace/note', '/home/orbit/note')).toBe('kept\nkept');
    expect(() => asSkydocked('cat', '/tmp/note')).toThrow('No such file');
  }, 70_000);
});
