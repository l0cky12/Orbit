import { randomUUID } from 'node:crypto';
import { createClient } from 'redis';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { type Command, Redis, type Reply } from '../src/redis';
import { type Claim, begin, finish, issueNumber, readPrivatePart, release, savePrivatePart, take } from '../src/store';
import { memoryRedis, REDIS_TOKEN, startUpstash } from './upstash';

const server = process.env.TEST_REDIS_URL;

async function realRedis() {
  const client = createClient({ url: server! });
  await client.connect();
  return {
    exec: async (commands: Command[]) => {
      const multi = client.multi();
      for (const command of commands) multi.addCommand(command.map(String));
      return (await multi.exec()) as unknown as Reply[];
    },
    stop: () => client.close(),
  };
}

const DAY_MS = 86_400_000;

describe.each([
  ['the stand-in', true, async () => ({ exec: memoryRedis(), stop: async () => {} })],
  ['a real Redis', server !== undefined, realRedis],
] as const)('the store on %s', (_name, enabled, open) => {
  describe.runIf(enabled)('keeps', () => {
    let redis: Redis;
    let stop = async () => {};
    beforeAll(async () => {
      const backend = await open();
      const upstash = await startUpstash(backend.exec);
      redis = new Redis(upstash.url, REDIS_TOKEN);
      stop = async () => {
        upstash.close();
        await backend.stop();
      };
    });
    afterAll(() => stop());

    const ttl = async (key: string) => Number((await redis.run(['PTTL', key]))[0]);
    const start = async (id: string): Promise<Claim> => {
      const begun = await begin(redis, id, 'hash', 1000);
      if (begun.state !== 'new') throw new Error(begun.state);
      return begun.claim;
    };

    it('one attempt at a time for an id', async () => {
      const id = randomUUID();
      const states = (await Promise.all(Array.from({ length: 8 }, () => begin(redis, id, 'hash', 1000)))).map(({ state }) => state);
      expect(states.sort()).toEqual(['new', ...Array(7).fill('pending')]);
      const left = await ttl(`attempt:${id}`);
      expect(left).toBeGreaterThan(55_000);
      expect(left).toBeLessThanOrEqual(60_000);
      expect(await begin(redis, id, 'other', 1000)).toEqual({ state: 'conflict' });
    });

    it('the token and the start for the next attempt', async () => {
      const id = randomUUID();
      const claim = await start(id);
      await redis.run(['DEL', `attempt:${id}`]);
      expect(await begin(redis, id, 'hash', 9000)).toEqual({ state: 'recheck', claim });
    });

    it('the number for a year from the first attempt', async () => {
      const id = randomUUID();
      const claim = await start(id);
      await redis.run(['SET', `report:${id}`, JSON.stringify(claim), 'EX', 1000]);
      await finish(redis, id, claim, 7);
      expect(await begin(redis, id, 'hash', 1000)).toEqual({ state: 'done', number: 7 });
      expect(await issueNumber(redis, id)).toBe(7);
      expect(await ttl(`report:${id}`)).toBeLessThanOrEqual(1_000_000);

      const other = randomUUID();
      await start(other);
      expect(Math.round((await ttl(`report:${other}`)) / DAY_MS)).toBe(365);
    });

    it('the private part for 90 days, and nothing after a release', async () => {
      const id = randomUUID();
      const claim = await start(id);
      await savePrivatePart(redis, claim.token, { email: undefined, log: 'ñ "line"\n日本' });
      expect(await readPrivatePart(redis, claim.token)).toEqual({ log: 'ñ "line"\n日本' });
      expect(Math.round((await ttl(`private:${claim.token}`)) / DAY_MS)).toBe(90);
      await release(redis, id, claim);
      expect(await readPrivatePart(redis, claim.token)).toBeUndefined();
      expect(await begin(redis, id, 'hash', 1000)).toMatchObject({ state: 'new' });
    });

    it('a count for each window', async () => {
      const name = randomUUID();
      const uses = [];
      for (const now of [60_000, 61_000, 90_000, 120_000]) uses.push(await take(redis, name, 2, 60_000, now));
      expect(uses).toEqual([{ ok: true }, { ok: true }, { ok: false, retryAfter: 30 }, { ok: true }]);
      expect(await ttl(`count:${name}:1`)).toBeGreaterThan(0);
    });
  });
});
