import { expect, test } from 'vitest';
import { DaemonError, type DaemonClient } from '../src/api/client';
import { createBot, type NewBot } from '../src/bots/new-bot';

type Bot = { id: string; name: string; [field: string]: unknown };
type Put = { revision: number; bots: Bot[] };
const marlow: NewBot = { id: 'bot-1', name: ' Marlow ', about: '', instructions: '', color: 'blue' };
const pip: Bot = { id: 'pip', name: 'Pip', instructions: 'Notes', selection: null, later: { kept: true }, profile: { shape: 'kite', later: 1 } };

/** A Home that refuses a save made from an old list. `onPut` runs before it looks at the save. */
function fakeHome(bots: Bot[], onPut: (home: { bots: Bot[]; revision: number }) => void = () => {}) {
  const home = { bots, revision: 4, puts: 0 };
  const answer = () => ({ revision: home.revision, bots: home.bots, byBot: Object.fromEntries(home.bots.map(({ id }) => [id, `chat-${id}`])) });
  const request = (async (_path, schema, call) => {
    if (call?.method === 'PUT') {
      home.puts += 1;
      onPut(home);
      const { revision, bots: sent } = call.body as Put;
      if (revision !== home.revision) throw new DaemonError('rejected', 'not accepted', 409);
      Object.assign(home, { bots: sent, revision: revision + 1 });
    }
    return schema.parse(answer());
  }) as DaemonClient['request'];
  return { home, client: { request } };
}

test('a new Bot joins the list and the others go back whole', async () => {
  const { home, client } = fakeHome([pip]);
  expect(await createBot(client, marlow)).toBe('chat-bot-1');
  expect(home.bots[0]).toEqual(pip);
  expect(home.bots[1]).toMatchObject({ id: 'bot-1', name: 'Marlow', selection: null });
});

test('a change on another device is kept, and the save runs again', async () => {
  const { home, client } = fakeHome([pip], (now) => {
    if (now.bots.length === 1) Object.assign(now, { bots: [...now.bots, { id: 'new', name: 'Elsewhere' }], revision: 5 });
  });
  await createBot(client, marlow);
  expect(home.bots.map(({ id }) => id)).toEqual(['pip', 'new', 'bot-1']);
});

test('a list that never settles ends with words for it', async () => {
  const { home, client } = fakeHome([pip], (now) => { now.revision += 1; });
  await expect(createBot(client, marlow)).rejects.toThrow(/another device/);
  expect(home.puts).toBe(3);
  expect(home.bots).toEqual([pip]);
});

test('a second try after a lost answer finds the Bot', async () => {
  const { home, client } = fakeHome([pip]);
  await createBot(client, marlow);
  expect(await createBot(client, marlow)).toBe('chat-bot-1');
  expect(home.puts).toBe(1);
});

test('a name that is taken and a full list save nothing', async () => {
  const { home, client } = fakeHome([pip]);
  await expect(createBot(client, { ...marlow, name: 'PIP ' })).rejects.toThrow(/already have a Bot named PIP\./);
  const full = fakeHome(Array.from({ length: 200 }, (_, i) => ({ id: `b${i}`, name: `b${i}` })));
  await expect(createBot(full.client, marlow)).rejects.toThrow(/200 Bots/);
  expect([home.puts, full.home.puts]).toEqual([0, 0]);
});
