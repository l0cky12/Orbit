import { afterEach, expect, it, vi } from 'vitest';
import { Boxes } from '../src/boxes.ts';
import { readConfig } from '../src/config.ts';
import { startService } from '../src/service.ts';
import { Store } from '../src/store.ts';
import { baseEnv } from './env.ts';
import { FakeProvider, start } from './harness.ts';

afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

it.each(['127.0.0.1', 'localhost', '::1'])('advertises a reachable URL for %s', async (HOST) => {
  const service = await startService(readConfig({ ...baseEnv, HOST }), new FakeProvider());
  try {
    const url = new URL(service.url);
    expect(url.hostname).toBe(HOST === '::1' ? '[::1]' : HOST);
    expect(Number(url.port)).toBeGreaterThan(0);
    expect(await (await fetch(new URL('/healthz', url))).json()).toEqual({ status: 'ok' });
  } finally {
    await service.stop();
  }
});

it('retries a failed initial refresh before allowing any sweep', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const customers = vi.spyOn(Store.prototype, 'customers').mockImplementationOnce(() => { throw new Error('read failed'); });
  const sweep = vi.spyOn(Boxes.prototype, 'sweep');
  const audit = vi.spyOn(Boxes.prototype, 'audit');
  const messages = vi.spyOn(console, 'log');
  const { service } = await start();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(customers).toHaveBeenCalledTimes(2);
  expect(messages).toHaveBeenCalledWith(expect.stringContaining('refresh_failed'));
  expect(audit).toHaveBeenCalledTimes(1);
  expect(sweep).not.toHaveBeenCalled();
  await vi.advanceTimersByTimeAsync(60_000);
  expect(sweep).toHaveBeenCalledTimes(1);
  await service.stop();
});

it('continues hourly checks after an audit error and closes storage even when the last check failed', async () => {
  vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
  const close = vi.spyOn(Store.prototype, 'close');
  const { service } = await start();
  const fail = () => { throw new Error('audit failed'); };
  const audit = vi.spyOn(service.boxes, 'audit').mockImplementationOnce(fail);
  await vi.advanceTimersByTimeAsync(2 * 3_600_000);
  expect(audit).toHaveBeenCalledTimes(2);
  audit.mockImplementationOnce(fail);
  await vi.advanceTimersByTimeAsync(3_600_000);
  expect(audit).toHaveBeenCalledTimes(3);
  await service.stop();
  expect(close).toHaveBeenCalledTimes(1);
});
