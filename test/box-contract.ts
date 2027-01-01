import { randomUUID } from 'node:crypto';
import { beforeAll, expect, it, onTestFinished } from 'vitest';
import type { BoxProvider } from '../src/boxes/provider.js';
import type { BoxState } from '../src/boxes/types.js';
import { until } from './helpers.js';

export const becomes = (provider: BoxProvider, name: string, state: BoxState) =>
  until(`${name} to be ${state}`, async () => (await provider.status(name)).state === state, 40_000);

/** The host can be a real one with boxes in use, so a test never picks a name that someone else could have. */
export const newBoxName = () => `test-${randomUUID().slice(0, 8)}`;

/** What every `BoxProvider` must do. Each provider runs it against its own backend. */
export function boxProviderContract(connect: () => Promise<BoxProvider>): void {
  let provider: BoxProvider;
  beforeAll(async () => {
    provider = await connect();
    return () => provider.close();
  });

  async function runningBox() {
    const name = newBoxName();
    onTestFinished(() => provider.destroyBox(name));
    const box = await provider.createBox({ name });
    expect(box).toMatchObject({ name, state: expect.stringMatching(/^(starting|running)$/) });
    await becomes(provider, name, 'running');
    return box;
  }

  it('is healthy and has the image', async () => {
    expect(await provider.health()).toMatchObject({ hasImage: true });
  });

  it('creates a box that starts to run, and lists it', async () => {
    const { name } = await runningBox();
    expect(await provider.listBoxes()).toContainEqual(expect.objectContaining({ name, instanceId: expect.any(String), state: 'running' }));
  });

  it('refuses a second box with the same name', async () => {
    const { name } = await runningBox();
    await expect(provider.createBox({ name })).rejects.toMatchObject({ kind: 'exists' });
  });

  it('gives a running box a desktop address on this computer', async () => {
    const { name } = await runningBox();
    const { desktopUrl } = await provider.connectUrl(name);
    expect(new URL(desktopUrl)).toMatchObject({ protocol: 'http:', hostname: '127.0.0.1', pathname: '/desktop/vnc.html' });
  });

  it('stops a box, and a second stop changes nothing', async () => {
    const { name } = await runningBox();
    expect(await provider.stopBox(name)).toMatchObject({ state: 'stopped' });
    expect(await provider.stopBox(name)).toMatchObject({ state: 'stopped' });
    await expect(provider.connectUrl(name)).rejects.toMatchObject({ kind: 'not_running' });
  });

  it('starts a stopped box again, and a second start changes nothing', async () => {
    const { name } = await runningBox();
    expect(await provider.stopBox(name)).toMatchObject({ state: 'stopped' });
    await provider.startBox(name);
    await provider.startBox(name);
    await becomes(provider, name, 'running');
  });

  it('destroys a box, and a second destroy changes nothing', async () => {
    const { name } = await runningBox();
    await provider.destroyBox(name);
    await provider.destroyBox(name);
    expect((await provider.listBoxes()).map((box) => box.name)).not.toContain(name);
    const actions = [() => provider.status(name), () => provider.startBox(name), () => provider.stopBox(name), () => provider.connectUrl(name)];
    for (const act of actions) await expect(act()).rejects.toMatchObject({ kind: 'missing' });
  });
}
