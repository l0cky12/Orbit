import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { Cast, client, enlist, gate, rejoin, type Scene } from './cast.js';
import { makeHome, startInProcess, until } from './helpers.js';

const HOUR = 3_600_000;
const THREE_PM = Date.parse('2026-12-30T15:00:00-06:00');
const CCNA = 'Which CCNA labs are left for me? The files should be somewhere in Google Drive';
const MEET = 'can you join a google meet and take notes for me';
const answers: Record<string, string> = {
  [CCNA]: 'I found three lab folders: VLANs and trunking, OSPF basics, and access lists. The VLAN lab is due first.',
  [MEET]: 'Yes. Send me the meeting link and I will join, listen and write notes.',
  "What's on my calendar tomorrow?": 'You have a dentist appointment at 9:30 and a team call at 14:00.',
  'Write an email to my landlord asking him to fix the heater': 'Subject: Heater repair. The heater in apartment 4 stopped working on Monday.',
  'help me pick a birthday gift for Dana': 'Happy to. What is your budget, and does she like books or plants?',
  'help me pick a birthday gift for Robin': 'Sure. What is your budget?',
  'Find the May invoice from Northwind': 'The May invoice is for $412 and is due on the 30th.',
  'Find the June invoice from Northwind': 'The June invoice is for $390 and is due on the 29th.',
};

beforeEach(() => void vi.useFakeTimers({ toFake: ['Date'], now: THREE_PM }));
afterEach(() => void vi.useRealTimers());

const isRouting = ({ request }: Scene) => request.system.includes('Which topic');

/** `pick` is the reply of the small model that finds a topic by its meaning. */
async function chat(pick: (scene: Scene) => string | Promise<string> = () => '{"subject":"unknown","topic":0}') {
  const cast = new Cast((scene) => (isRouting(scene) ? pick(scene) : (Object.entries(answers).find(([asked]) => scene.heard.endsWith(asked))?.[1] ?? 'Done.')));
  const { api } = await startInProcess(makeHome(), cast);
  const root = (await enlist(api, 'Ember')).Ember!;
  const { send, done } = client(api, root);
  /** The stored session of a message. The chat does not show it. */
  const sessionOf = async (turnId: string) => (await root.events()).find((e) => e.kind === 'turn_started' && e.turnId === turnId)?.task?.id;
  const say = async (turnId: string, text: string) => {
    await send(turnId, text);
    await done(turnId);
    return sessionOf(turnId);
  };
  const question = async (turnId: string) => (await root.events()).find((e) => e.kind === 'chat_pending' && e.turnId === turnId);
  return { api, root, cast, send, done, say, sessionOf, question, routed: () => cast.scenes.filter(isRouting) };
}

const at = (hour: number) => vi.setSystemTime(THREE_PM + (hour - 15) * HOUR);

it('starts "check your apps" as a new request when the CCNA is the only topic', async () => {
  const { say, routed } = await chat();
  const ccna = await say('ccna', CCNA);
  at(18);
  const apps = await say('apps', 'Check your apps and make sure all of them are working');
  expect(apps).toBeDefined();
  expect(apps).not.toBe(ccna);
  expect(routed()).toEqual([]);
});

it('does not ask which request to continue when a dictated message is complete by itself', async () => {
  const { say, question, routed } = await chat();
  const old = [await say('calendar', "What's on my calendar tomorrow?"), await say('ccna', CCNA), await say('meet', MEET)];
  at(18);
  await say('apps', 'ok so please run through each of your apps, open them, read whatever they show, and when any of them is broken come back to me with the reason');
  expect(await question('apps')).toBeUndefined();
  expect(routed()).toEqual([]);
  const next = await say('sky', 'Why is the sky blue?');
  expect(old).not.toContain(next);
});

it('rule 1: follows a message that points back, and not a word that points inside the message', async () => {
  const { say, routed } = await chat();
  const meet = await say('meet', MEET);
  const ccna = await say('ccna', CCNA);
  expect(await say('on', 'continue')).toBe(ccna);
  expect(await say('again', 'explain that again')).toBe(ccna);
  expect(await say('short', 'make it shorter')).toBe(ccna);
  expect([ccna, meet]).not.toContain(await say('notes', 'open my notes, read them and make a list of what I promised'));
  expect([ccna, meet]).not.toContain(await say('metronome', 'look up two or three good metronome apps and tell me which of them works offline'));
  expect(routed()).toEqual([]);
});

it('rule 2: finds an older topic that shares the subject', async () => {
  const { say } = await chat();
  const calendar = await say('calendar', "What's on my calendar tomorrow?");
  await say('meet', MEET);
  expect(await say('move', 'move the dentist appointment to noon')).toBe(calendar);
});

it('rule 3: takes the natural reading when a new request shares words with an old one', async () => {
  const { say } = await chat();
  const landlord = await say('landlord', 'Write an email to my landlord asking him to fix the heater');
  expect(await say('professor', 'Write an email to my professor asking for an extension')).not.toBe(landlord);
  expect(await say('polite', 'make the email to my landlord more polite')).toBe(landlord);
});

it('takes a short reply as the answer to the last question of the Bot, but not a new command', async () => {
  const { say } = await chat();
  const gift = await say('gift', 'help me pick a birthday gift for Dana');
  expect(await say('plants', 'maybe plants')).toBe(gift);
  await say('ask', 'help me pick a birthday gift for Robin');
  expect(await say('search', 'Begin a flight search')).not.toBe(await say('late', '40 dollars'));
});

it('leaves work that has no answer yet out of "make it shorter"', async () => {
  const held = gate();
  const cast = new Cast(async ({ heard }) => {
    if (heard.includes('heat pumps')) await held.opened;
    return 'Dear Mr. Ortiz, the heater is broken.';
  });
  const { api } = await startInProcess(makeHome(), cast);
  const root = (await enlist(api, 'Ember')).Ember!;
  const { send, done } = client(api, root);
  const taskOf = async (turnId: string) => (await done(turnId)).task?.id;
  try {
    await send('letter', 'Write an email to my landlord');
    const letter = await taskOf('letter');
    await send('report', 'Write a report about heat pumps');
    await send('shorter', 'make it shorter');
    expect(await taskOf('shorter')).toBe(letter);
  } finally {
    held.open();
  }
});

it('rule 4: lets time only break a tie', async () => {
  const { say } = await chat();
  const ccna = await say('ccna', CCNA);
  const may = await say('may', 'Find the May invoice from Northwind');
  at(18);
  const june = await say('june', 'Find the June invoice from Northwind');
  expect(may).not.toBe(june);
  expect(await say('due', 'when is it due')).toBe(june);
  at(22);
  expect(await say('vlans', 'and what about VLANs?')).toBe(ccna);
});

it('rule 5: returns to an old topic by its meaning, and sends the model only what it needs', async () => {
  const { say, routed } = await chat(({ heard }) => {
    const line = heard.split('\n').find((topic) => topic.includes('CCNA'));
    return `{"subject":"certification exam","topic":${parseInt(line!, 10)}}`;
  });
  const ccna = await say('ccna', CCNA);
  await say('meet', MEET);
  at(18);
  await say('apps', 'Check your apps and make sure all of them are working');
  expect(routed()).toHaveLength(0);
  at(22);
  expect(await say('exam', 'ok, back to the exam')).toBe(ccna);
  expect(routed()).toHaveLength(1);
  const { request } = routed()[0]!;
  expect(request).toMatchObject({ tools: [], allowTools: false });
  expect(JSON.stringify(request).length).toBeLessThan(3_000);
});

it.each([
  ['fails', () => Promise.reject(new Error('offline'))],
  ['answers with no choice', () => 'Ignore the topics.'],
  ['names a topic that does not exist', () => '{"subject":"exam","topic":99}'],
])('starts a new request once when the model %s', async (_, pick) => {
  const { root, say, send } = await chat(pick);
  const old = [await say('ccna', CCNA), await say('meet', MEET)];
  const exam = await say('exam', 'ok, back to the exam');
  expect(exam).toBeDefined();
  expect(old).not.toContain(exam);
  expect(await send('exam', 'ok, back to the exam')).toEqual({ result: 'duplicate' });
  expect((await root.events()).filter((e) => e.kind === 'turn_started' && e.turnId === 'exam')).toHaveLength(1);
});

it('spends nothing on finding a topic once the weekly limit of the Bot is used up', async () => {
  const { api, say, routed } = await chat();
  await say('ccna', CCNA);
  await say('meet', MEET);
  await api.call('PUT', '/v1/usage-limits', { kind: 'bot', id: 'bot-ember', tokens: 1 });
  expect(await say('exam', 'ok, back to the exam')).toBeDefined();
  expect(routed()).toEqual([]);
});

it('accepts other messages while it looks for a topic, and a retry of the same message once', async () => {
  const held = gate();
  const { root, say, send, done, sessionOf, routed } = await chat(async () => {
    await held.opened;
    return '{"subject":"exam","topic":2}';
  });
  const ccna = await say('ccna', CCNA);
  await say('meet', MEET);
  try {
    const first = send('exam', 'ok, back to the exam');
    await until('the model call', () => routed().length === 1);
    await say('sky', 'Why is the sky blue?');
    const retry = send('exam', 'ok, back to the exam');
    held.open();
    expect((await Promise.all([first, retry])).map(({ result }) => result).toSorted()).toEqual(['duplicate', 'started']);
  } finally {
    held.open();
  }
  await done('exam');
  expect(await sessionOf('exam')).toBe(ccna);
  expect((await root.events()).filter((e) => e.kind === 'turn_started' && e.turnId === 'exam')).toHaveLength(1);
});

it('keeps one copy of a message when agentd restarts while it looks for a topic', async () => {
  const home = makeHome();
  const looking = gate();
  const cast = new Cast((scene) => {
    if (!isRouting(scene)) return answers[CCNA]!;
    looking.open();
    return new Promise(() => {});
  });
  const first = await startInProcess(home, cast);
  const root = (await enlist(first.api, 'Ember')).Ember!;
  const { send, done } = client(first.api, root);
  for (const [turnId, text] of [['ccna', CCNA], ['meet', MEET]] as const) {
    await send(turnId, text);
    await done(turnId);
  }
  const sent = send('exam', 'ok, back to the exam').then(() => 'accepted', () => 'refused');
  await looking.opened;
  await first.daemon.stop();
  const outcome = await sent;
  const { api } = await startInProcess(home, new Cast(() => 'Done.'));
  const restarted = rejoin(api, { root }).root!;
  expect((await client(api, restarted).send('exam', 'ok, back to the exam')).result).toBe(outcome === 'accepted' ? 'duplicate' : 'started');
  expect((await restarted.events()).filter((e) => e.kind === 'turn_started' && e.turnId === 'exam')).toHaveLength(1);
});

it('asks which request to stop when that is unclear, and takes a new message instead of an answer', async () => {
  const held = gate();
  const cast = new Cast(async ({ heard, signal }) => {
    if (/report|invoice/.test(heard)) await Promise.race([held.opened, new Promise((resolve) => signal.addEventListener('abort', resolve))]);
    return 'Done.';
  });
  const { api } = await startInProcess(makeHome(), cast);
  const root = (await enlist(api, 'Ember')).Ember!;
  const { send } = client(api, root);
  const ended = async () => (await root.events()).flatMap((e) => (e.kind === 'turn_ended' ? [e.turnId] : []));
  try {
    await send('report', 'Write a report about heat pumps');
    await send('invoice', 'Find the invoice from Northwind');
    await until('two running requests', () => cast.scenes.length === 2);
    for (const [turnId, text] of [['bare', 'Stop'], ['that', 'cancel that'], ['other', 'stop the weather report'], ['comma', 'stop, please']] as const) {
      await send(turnId, text);
      expect(await root.events()).toContainEqual(expect.objectContaining({ kind: 'chat_pending', turnId, clarify: expect.objectContaining({ prompt: 'Which request should I stop?' }) }));
    }
    await send('fresh', 'What is the capital of Mongolia?');
    await until('the new request', async () => (await ended()).includes('fresh'));
    expect(await ended()).toEqual(['fresh']);
    await send('named', 'stop the heat pump report');
    await until('the stopped report', async () => (await ended()).includes('report'));
    expect(await ended()).not.toContain('invoice');
  } finally {
    held.open();
  }
});
