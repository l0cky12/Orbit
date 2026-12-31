import { createPrivateKey } from 'node:crypto';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { onTestFinished, describe, expect, it } from 'vitest';
import { Boxes } from '../src/boxes.ts';
import { ApiError } from '../src/errors.ts';
import { connectTokens } from '../src/connect-token.ts';
import type { Plans, Subscription } from '../src/plans.ts';
import { Store } from '../src/store.ts';
import { baseEnv } from './env.ts';
import { FakeProvider, start } from './harness.ts';

const plans: Plans = [
  { id: 'starter', name: 'Starter', boxes: 1, priceIds: ['price_starter'] },
  { id: 'pro', name: 'Pro', boxes: 3, priceIds: ['price_pro'] },
];
let subscriptions = 0;
const subscription = (plan: 'starter' | 'pro', status = 'active'): Subscription => ({ id: `sub_${++subscriptions}`, plan, status, endsAt: null });

function folder(): string {
  const dir = mkdtempSync(join(tmpdir(), 'orbit-home-'));
  onTestFinished(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

const tokens = await connectTokens(createPrivateKey(baseEnv.CONNECT_SIGNING_KEY), baseEnv.PUBLIC_ORIGIN);

/** One run of the service on a database file. Opening the same file again is a restart. */
function run(path: string, provider = new FakeProvider(), confirm: (accountId: string) => Promise<void> = async () => {}) {
  const store = new Store(path, 'fly');
  let open = true;
  const close = () => {
    if (!open) return;
    open = false;
    store.close();
  };
  onTestFinished(close);
  const calls: string[] = [];
  const boxes = new Boxes({ store, plans, provider, tokens, confirm: async (accountId) => (calls.push(accountId), confirm(accountId)) });
  return { store, boxes, provider, confirms: calls, close };
}

function ada(service: ReturnType<typeof run>, plan: 'starter' | 'pro' | null = 'pro') {
  const account = service.store.addAccount(`ada-${Math.random()}@example.com`, 'hash');
  if (!account) throw new Error('no account');
  if (plan) service.store.replaceSubscriptions(account.id, [subscription(plan)]);
  return account.id;
}

const refusal = async (work: () => unknown) => {
  const error = await Promise.resolve()
    .then(work)
    .then(() => null, (caught: unknown) => caught);
  expect(error).toBeInstanceOf(ApiError);
  const { status, code } = error as ApiError;
  return `${status} ${code}`;
};

describe('the Home box', () => {
  it('is allocated on first use, returns before the host is done, and is private to its account', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service);
    const gate = Promise.withResolvers<void>();
    service.provider.before = (call) => (call === 'create' ? gate.promise : undefined);
    await service.boxes.ensureHome(id);
    expect(service.boxes.list(id)).toMatchObject([{ status: 'provisioning', isHome: true }]);
    expect(await refusal(() => service.boxes.home(id))).toBe('503 home_starting');
    gate.resolve();
    await service.boxes.idle();
    const [box] = service.boxes.list(id);
    expect(service.boxes.home(id)).toEqual({ id: box?.id, url: `https://${box?.id}.boxes.test` });
    expect([...service.provider.homes]).toEqual([[box?.id, id]]);
  });

  it('is not there before it was asked for', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    expect(await refusal(() => service.boxes.home(ada(service)))).toBe('404 no_home');
  });

  it('is one box however many requests arrive at once', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service);
    await Promise.all(Array.from({ length: 12 }, () => service.boxes.ensureHome(id)));
    await service.boxes.idle();
    expect(service.boxes.list(id)).toHaveLength(1);
    expect(service.provider.calls).toEqual(['create']);
    await Promise.all(Array.from({ length: 5 }, () => service.boxes.ensureHome(id)));
    await service.boxes.idle();
    expect([service.boxes.list(id).length, service.provider.calls]).toEqual([1, ['create']]);
  });

  it('is one box when two service processes ask at the same time', async () => {
    const path = join(folder(), 'db.sqlite');
    const [first, second] = [run(path), run(path)];
    const id = ada(first);
    await Promise.all([first.boxes.ensureHome(id), second.boxes.ensureHome(id)]);
    expect(first.store.boxes(id)).toHaveLength(1);
  });

  it('survives a restart, also in the middle of being built, and is never made twice', async () => {
    const path = join(folder(), 'db.sqlite');
    const before = run(path);
    const id = ada(before);
    before.provider.failing.add('create');
    await before.boxes.ensureHome(id);
    await before.boxes.idle();
    expect(before.boxes.list(id)).toMatchObject([{ status: 'failed', isHome: true }]);
    const [{ id: boxId } = { id: '' }] = before.boxes.list(id);
    before.close();

    const after = run(path);
    await after.boxes.ensureHome(id);
    await after.boxes.idle();
    expect(after.boxes.list(id)).toMatchObject([{ id: boxId, status: 'running', isHome: true }]);
    expect(after.provider.homes.get(boxId)).toBe(id);
    after.close();

    const third = run(path);
    await third.boxes.ensureHome(id);
    await third.boxes.idle();
    expect(third.boxes.home(id).id).toBe(boxId);
    expect(third.provider.calls).toEqual([]);
  });

  it('keeps retrying a failed Home box instead of replacing it', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service);
    service.provider.failing.add('create');
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    expect(await refusal(() => service.boxes.home(id))).toBe('503 home_failed');
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    expect(service.store.boxes(id)).toHaveLength(1);
    service.provider.failing.clear();
    service.boxes.sweep();
    await service.boxes.idle();
    expect(service.boxes.home(id).id).toBe(service.store.boxes(id)[0]?.id);
  });

  it('cannot be a second box of the same account, whatever the code asks for', () => {
    const path = join(folder(), 'db.sqlite');
    const service = run(path);
    const id = ada(service);
    const first = service.store.addHomeWithin(3, id, 'Skydocked Home');
    expect(service.store.addHomeWithin(3, id, 'Another')).toEqual(first);
    expect(service.store.boxes(id)).toHaveLength(1);
    const raw = new DatabaseSync(path);
    onTestFinished(() => raw.close());
    const insert = () => raw.prepare("INSERT INTO boxes (id, account_id, host, name, status, created_at, home) VALUES ('second', ?, 'fly', 'x', 'running', 1, 1)").run(id);
    expect(insert).toThrow('UNIQUE');
  });
});

describe('the quota of the Home box', () => {
  it('counts like any box, so an ordinary box cannot be taken and no extra box appears', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service, 'starter');
    service.boxes.create(id, 'my box');
    await service.boxes.idle();
    expect(await refusal(() => service.boxes.ensureHome(id))).toBe('409 quota_reached');
    expect(service.boxes.list(id)).toMatchObject([{ name: 'my box' }]);
    expect(service.boxes.list(id)[0]).not.toHaveProperty('isHome');
    expect(service.provider.homes.size).toBe(0);
    expect(await refusal(() => service.boxes.home(id))).toBe('404 no_home');
  });

  it('takes one of the places of the plan, so the plan refuses the box after it', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service, 'pro');
    service.boxes.create(id, 'one');
    await service.boxes.ensureHome(id);
    service.boxes.create(id, 'three');
    expect(() => service.boxes.create(id, 'four')).toThrow(expect.objectContaining({ code: 'quota_reached' }));
    await service.boxes.idle();
    expect(service.boxes.list(id).map(({ name }) => name)).toEqual(['one', 'Skydocked Home', 'three']);
  });

  it('needs a plan, and does not build a box while a payment is due, but keeps the one it has', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const free = ada(service, null);
    expect(await refusal(() => service.boxes.ensureHome(free))).toBe('402 no_plan');
    const late = ada(service, 'pro');
    service.store.replaceSubscriptions(late, [subscription('pro', 'past_due')]);
    expect(await refusal(() => service.boxes.ensureHome(late))).toBe('402 payment_due');
    expect(service.store.boxes(late)).toEqual([]);

    const id = ada(service, 'pro');
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    service.store.replaceSubscriptions(id, [subscription('pro', 'past_due')]);
    await service.boxes.ensureHome(id);
    expect(service.boxes.home(id).id).toBe(service.store.boxes(id)[0]?.id);
  });

  it('asks Stripe before it makes a box, and makes none when the plan has ended since', async () => {
    const service = run(join(folder(), 'db.sqlite'), new FakeProvider(), async (accountId) => service.store.replaceSubscriptions(accountId, [subscription('pro', 'canceled')]));
    const id = ada(service);
    expect(await refusal(() => service.boxes.ensureHome(id))).toBe('402 no_plan');
    expect([service.confirms, service.store.boxes(id)]).toEqual([[id], []]);
  });

  it('does not provision a reserved Home if the plan ends before the host is called', async () => {
    const service = run(join(folder(), 'db.sqlite'), new FakeProvider(), async (accountId) => {
      if (service.store.boxes(accountId).length) service.store.replaceSubscriptions(accountId, [subscription('pro', 'canceled')]);
    });
    const id = ada(service);
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    expect(service.confirms).toEqual([id, id]);
    expect(service.provider.calls).toEqual([]);
    expect(await refusal(() => service.boxes.home(id))).toBe('402 box_suspended');
  });

  it('checks the plan at reservation and provisioning, then reuses the running Home without another check', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service);
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    expect(service.confirms).toEqual([id, id]);
    expect(service.provider.calls).toEqual(['create']);

    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    expect(service.confirms).toEqual([id, id]);
    expect(service.provider.calls).toEqual(['create']);
  });

  it('refuses when Stripe cannot be asked, and leaves nothing behind', async () => {
    const service = run(join(folder(), 'db.sqlite'), new FakeProvider(), async () => {
      throw new Error('Stripe is down');
    });
    const id = ada(service);
    await expect(service.boxes.ensureHome(id)).rejects.toThrow('Stripe is down');
    expect(service.store.boxes(id)).toEqual([]);
  });
});

describe('suspension of the Home box', () => {
  it('stops it when the plan ends, keeps its files, refuses to hand out its address, and starts it again with a plan', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service);
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    service.store.replaceSubscriptions(id, [subscription('pro', 'canceled')]);
    service.boxes.poke(id);
    await service.boxes.idle();
    expect(service.boxes.list(id)).toMatchObject([{ status: 'suspended', isHome: true }]);
    expect(await refusal(() => service.boxes.home(id))).toBe('402 box_suspended');
    expect(await refusal(() => service.boxes.ensureHome(id))).toBe('402 box_suspended');
    expect([service.provider.running, service.provider.calls]).toEqual([0, ['create', 'stop']]);
    service.store.replaceSubscriptions(id, [subscription('pro')]);
    service.boxes.poke(id);
    await service.boxes.idle();
    expect(service.boxes.home(id).url).toContain('https://');
    expect(service.provider.calls).toEqual(['create', 'stop', 'start']);
  });

  it('is the last box a smaller plan covers when ordinary boxes are older', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service);
    service.boxes.create(id, 'old');
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    service.store.replaceSubscriptions(id, [subscription('starter')]);
    service.boxes.poke(id);
    await service.boxes.idle();
    expect(service.boxes.list(id).map(({ status }) => status)).toEqual(['running', 'suspended']);
    expect(await refusal(() => service.boxes.home(id))).toBe('402 box_suspended');
  });
});

describe('ordinary calls on the Home box', () => {
  it('cannot delete it or open it in a browser, and nothing changes', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service);
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    const [{ id: boxId = '' } = {}] = service.boxes.list(id);
    expect(await refusal(() => service.boxes.remove(id, boxId))).toBe('409 home_box');
    expect(await refusal(() => service.boxes.connect(id, boxId))).toBe('403 home_box');
    await service.boxes.idle();
    expect([service.boxes.list(id), service.provider.calls]).toMatchObject([[{ status: 'running', isHome: true }], ['create']]);
  });

  it('leaves ordinary boxes as they were', async () => {
    const service = run(join(folder(), 'db.sqlite'));
    const id = ada(service);
    service.boxes.create(id, 'plain');
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    const [plain, home] = service.boxes.list(id);
    expect(plain).not.toHaveProperty('isHome');
    expect(home).toHaveProperty('isHome', true);
    expect(service.provider.homes.has(plain?.id ?? '')).toBe(false);
    expect(await service.boxes.connect(id, plain?.id ?? '')).toMatchObject({ url: `https://${plain?.id}.boxes.test` });
    service.boxes.restart(id, plain?.id ?? '');
    service.boxes.remove(id, plain?.id ?? '');
    await service.boxes.idle();
    expect(service.boxes.list(id).map(({ name }) => name)).toEqual(['Skydocked Home']);
    expect(service.boxes.home(id).id).toBe(home?.id);
  });

  it('is shown to a customer with the flag, refuses delete and connect over HTTP, and gives other accounts nothing', async () => {
    const path = join(folder(), 'db.sqlite');
    const skydocked = await start({ DATABASE_PATH: path });
    const ada = await skydocked.customer();
    const bob = await skydocked.customer('bob@example.com');
    await ada.subscribe('pro');
    await bob.subscribe('pro');
    await ada.create('plain');
    const reader = new DatabaseSync(path, { readOnly: true });
    const accountId = String((reader.prepare('SELECT id FROM accounts WHERE email = ?').get('ada@example.com') as { id: string }).id);
    reader.close();
    await skydocked.service.boxes.ensureHome(accountId);
    const account = await ada.settled();
    expect(account.boxes.map((box) => ('isHome' in box ? 'home' : 'plain'))).toEqual(['plain', 'home']);
    const home = account.boxes[1]?.id;
    const deleted = await ada.act('DELETE', `/v1/boxes/${home}`);
    const opened = await ada.act('POST', `/v1/boxes/${home}/connect`);
    expect([deleted.status, deleted.body.error, opened.status, opened.body.error]).toEqual([409, 'home_box', 403, 'home_box']);
    expect((await bob.account()).boxes).toEqual([]);
    expect((await bob.act('POST', `/v1/boxes/${home}/connect`)).status).toBe(404);
  });
});

describe('a database from before the Home box', () => {
  it('keeps its boxes as ordinary boxes and then takes a Home box', async () => {
    const path = join(folder(), 'db.sqlite');
    const old = new DatabaseSync(path);
    old.exec(`
      CREATE TABLE accounts (id TEXT PRIMARY KEY, email TEXT NOT NULL UNIQUE, password_hash TEXT NOT NULL, stripe_customer_id TEXT UNIQUE, created_at INTEGER NOT NULL) STRICT;
      CREATE TABLE sessions (token_hash TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), expires_at INTEGER NOT NULL) STRICT;
      CREATE TABLE subscriptions (id TEXT PRIMARY KEY, account_id TEXT NOT NULL REFERENCES accounts(id), plan TEXT, status TEXT NOT NULL, ends_at INTEGER) STRICT;
      CREATE TABLE boxes (seq INTEGER PRIMARY KEY AUTOINCREMENT, id TEXT NOT NULL UNIQUE, account_id TEXT NOT NULL REFERENCES accounts(id), host TEXT NOT NULL, name TEXT NOT NULL, status TEXT NOT NULL, url TEXT, server TEXT, created_at INTEGER NOT NULL) STRICT;
      INSERT INTO accounts VALUES ('11111111-1111-4111-8111-111111111111', 'old@example.com', 'hash', NULL, 1);
      INSERT INTO subscriptions VALUES ('sub_1', '11111111-1111-4111-8111-111111111111', 'pro', 'active', NULL);
      INSERT INTO boxes (id, account_id, host, name, status, url, created_at) VALUES ('oldbox', '11111111-1111-4111-8111-111111111111', 'fly', 'Old', 'running', 'https://old.test', 1);
    `);
    old.close();
    const service = run(path);
    const id = '11111111-1111-4111-8111-111111111111';
    expect(service.boxes.list(id)).toMatchObject([{ id: 'oldbox', name: 'Old', status: 'running' }]);
    expect(service.boxes.list(id)[0]).not.toHaveProperty('isHome');
    await service.boxes.ensureHome(id);
    await service.boxes.idle();
    expect(service.boxes.list(id).map(({ name }) => name)).toEqual(['Old', 'Skydocked Home']);
    service.close();
    const again = run(path);
    expect(again.store.boxes(id).map(({ home }) => home)).toEqual([false, true]);
  });
});
