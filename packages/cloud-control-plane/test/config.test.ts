import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it, onTestFinished } from 'vitest';
import { readConfig } from '../src/config.ts';
import { Store } from '../src/store.ts';
import { baseEnv } from './env.ts';

describe('the configuration', () => {
  it('requires a positive multiple of 256 for Fly memory', () => {
    expect(readConfig(baseEnv)).toMatchObject({ FLY_MEMORY_MB: 2048, HOME_CLI: false });
    expect(readConfig({ ...baseEnv, HOME_CLI: '1' }).HOME_CLI).toBe(true);
    for (const blocks of [-1, 0, 1, 2, 4, 8, 16, 32]) {
      for (const offset of [-1, 0, 1]) {
        const memory = 256 * blocks + offset;
        const read = () => readConfig({ ...baseEnv, FLY_MEMORY_MB: String(memory) });
        if (blocks > 0 && offset === 0) expect(read()).toMatchObject({ FLY_MEMORY_MB: memory });
        else expect(read).toThrow('FLY_MEMORY_MB');
      }
    }
  });

  it('has the documented quotas, and keeps old prices on their plan', () => {
    const { plans } = readConfig({ ...baseEnv, STRIPE_PRICE_PRO: 'price_new,price_old' });
    expect(plans.map(({ id, boxes }) => [id, boxes])).toEqual([['starter', 1], ['pro', 3], ['team', 10]]);
    expect(plans[1]?.priceIds).toEqual(['price_new', 'price_old']);
  });

  it('names each problem without the value, because the value can be a secret', () => {
    const read = () => readConfig({ ...baseEnv, STRIPE_SECRET_KEY: 'pk_live_wrong_kind', CONNECT_SIGNING_KEY: 'not-a-key', FLY_API_TOKEN: '' });
    expect(read).toThrow(/CONNECT_SIGNING_KEY: must be an Ed25519 private key[^]*STRIPE_SECRET_KEY: must be a Stripe secret[^]*FLY_API_TOKEN/);
    expect(read).not.toThrow(/pk_live_wrong_kind|not-a-key/);
  });

  it('refuses plain http on another host, and one price for two plans', () => {
    expect(() => readConfig({ ...baseEnv, PUBLIC_ORIGIN: 'http://cloud.orbit.test' })).toThrow('must use https');
    expect(() => readConfig({ ...baseEnv, STRIPE_PRICE_PRO: baseEnv.STRIPE_PRICE_TEAM })).toThrow('one Stripe price for two plans');
  });

  it('refuses another host while boxes still run on the first one', () => {
    const folder = mkdtempSync(join(tmpdir(), 'orbit-cloud-'));
    onTestFinished(() => rmSync(folder, { recursive: true }));
    const path = join(folder, 'control-plane.sqlite');
    const store = new Store(path, 'fly');
    const account = store.addAccount('ada@example.com', 'hash');
    store.addBoxWithin(1, account?.id ?? '', 'box');
    store.close();
    expect(() => new Store(path, 'hetzner')).toThrow('BOX_PROVIDER is hetzner, but there are boxes on fly');
    new Store(path, 'fly').close();
  });
});
