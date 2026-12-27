import { once } from 'node:events';
import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { join } from 'node:path';
import { json } from 'node:stream/consumers';
import { describe, expect, expectTypeOf, it } from 'vitest';
import { cardsIn, type Answer, type QuestionCard, type Settlement } from '../src/cards/question/card.js';
import { openDatabase } from '../src/db.js';
import { EventLog, type EventBody } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import { listen } from '../src/http.js';
import type { ModelReply, ModelRequest } from '../src/provider.js';
import type { ToolRuleView } from '../src/policy.js';
import { Secrets } from '../src/secrets.js';
import { call, makeHome, Session, startInProcess } from './helpers.js';

const database = {
  id: 'database',
  prompt: 'Which database should I use?',
  options: [
    { id: 'postgres', label: 'Postgres', style: 'primary' },
    { id: 'sqlite', label: 'SQLite' },
    { id: 'wipe', label: 'Wipe the old one first', style: 'danger' },
  ],
};
const features = { id: 'features', prompt: 'Which features do you want?', select: 'multiple', allowCustom: true, options: [{ id: 'search', label: 'Search' }, { id: 'export', label: 'Export' }] };

const provider = new FakeProvider();
const home = makeHome();
const { api } = await startInProcess(home, provider);

const cardsOf = async (session: Session, client = api) => (await client.call<{ cards: QuestionCard[] }>('GET', `/v1/sessions/${session.id}/question-cards`)).cards;

async function ask(questions: unknown[], client = api) {
  const session = await Session.create(client);
  await session.send(call('ask_question', { questions }));
  const [card] = await cardsOf(session, client);
  if (!card) throw new Error('there is no card');
  const settle = (settlement: unknown) => client.call<{ result: string; card: QuestionCard }>('POST', `/v1/sessions/${session.id}/question-cards/${card.callId}`, settlement);
  return { session, card, settle, answer: (...answers: unknown[]) => settle({ state: 'answered', answers }) };
}

const turnsOf = async (session: Session) => (await session.events()).filter((event) => event.kind === 'turn_started');
const heard = () => {
  const block = provider.requests.at(-1)?.messages.at(-1)?.content.at(-1);
  return block?.type === 'text' ? block.text.split('</context>\n\n')[1] : undefined;
};
const settled = ({ state, ...rest }: QuestionCard): Settlement => ({ state, ...('answers' in rest && { answers: rest.answers }) }) as Settlement;

describe('asking', () => {
  it('offers ask_question to the model', async () => {
    const { tools } = await api.call<{ tools: ToolRuleView[] }>('GET', '/v1/tools');
    expect(tools).toContainEqual(expect.objectContaining({ name: 'ask_question', default: 'allow' }));
  });

  it('ends the turn with a pending card and without another model call', async () => {
    const before = provider.requests.length;
    const { session, card } = await ask([database]);
    expect(card).toMatchObject({ state: 'pending', questions: [{ id: 'database', select: 'single', allowCustom: false, options: [{ style: 'primary' }, { style: 'default' }, { style: 'danger' }] }] });
    expect(provider.requests.length - before).toBe(1);
    expect(await session.view()).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
  });

  it.each([
    ['two questions with one id', [database, database], 'two questions have the id database'],
    ['two options with one id', [{ ...database, options: [{ id: 'a', label: 'A' }, { id: 'a', label: 'B' }] }], 'two options have the id a'],
    ['two options with one label', [{ ...database, options: [{ id: 'a', label: 'A' }, { id: 'b', label: 'A' }] }], 'two options have the label A'],
    ['an id with spaces, which a client would send back unchanged', [{ ...database, id: ' database ' }], 'letters, digits'],
    ['a style that does not exist', [{ ...database, options: [{ id: 'a', label: 'A', style: 'loud' }] }], 'style'],
    ['no question', [], 'questions'],
  ])('tells the model about %s, and shows no card', async (_, questions, problem) => {
    const session = await Session.create(api);
    await session.send(call('ask_question', { questions }));
    expect((await session.results()).at(-1)).toEqual({ status: 'error', output: expect.stringContaining(problem) as string });
    expect(await cardsOf(session)).toEqual([]);
  });
});

describe('settling', () => {
  it.each<[string, unknown[], Answer[], string]>([
    ['one option', [database], [{ questionId: 'database', optionIds: ['postgres'] }], 'You asked: "Which database should I use?"\nI picked: "Postgres"'],
    ['several options, in the order of the card', [features], [{ questionId: 'features', optionIds: ['export', 'search'] }], 'You asked: "Which features do you want?"\nI picked: "Search", "Export"'],
    ['custom text', [{ ...database, allowCustom: true }], [{ questionId: 'database', optionIds: [], custom: 'DuckDB' }], 'You asked: "Which database should I use?"\nI wrote: DuckDB'],
    [
      'every step at once',
      [database, features],
      [{ questionId: 'features', optionIds: ['search'], custom: 'Dark mode' }, { questionId: 'database', optionIds: ['sqlite'] }],
      'You asked: "Which database should I use?"\nI picked: "SQLite"\n\nYou asked: "Which features do you want?"\nI picked: "Search"\nI wrote: Dark mode',
    ],
  ])('gives the next turn %s', async (_, questions, answers, message) => {
    const { session, answer } = await ask(questions);
    expect(await answer(...answers)).toMatchObject({ result: 'settled', card: { state: 'answered' } });
    await session.settled();
    expect(heard()).toBe(message);
    expect(await cardsOf(session)).toMatchObject([{ state: 'answered' }]);
    expect(await turnsOf(session)).toHaveLength(2);
  });

  it('tells the next turn that the user dismissed the card', async () => {
    const { session, settle } = await ask([database, features]);
    expect(await settle({ state: 'dismissed' })).toMatchObject({ result: 'settled', card: { state: 'dismissed' } });
    await session.settled();
    expect(heard()).toBe('I dismissed your card without an answer.\nYou asked: "Which database should I use?"\nYou asked: "Which features do you want?"');
    expect(await cardsOf(session)).toMatchObject([{ state: 'dismissed' }]);
  });

  it.each<[string, unknown[], unknown[], string]>([
    ['an option that is not on the card', [database], [{ questionId: 'database', optionIds: ['mysql'] }], 'has no option mysql'],
    ['two options for a single choice', [database], [{ questionId: 'database', optionIds: ['postgres', 'sqlite'] }], 'takes one answer'],
    ['an option and custom text for a single choice', [{ ...database, allowCustom: true }], [{ questionId: 'database', optionIds: ['postgres'], custom: 'x' }], 'takes one answer'],
    ['one option twice', [features], [{ questionId: 'features', optionIds: ['search', 'search'] }], 'picked twice'],
    ['custom text where there is no such field', [database], [{ questionId: 'database', custom: 'DuckDB' }], 'takes only its options'],
    ['blank custom text', [features], [{ questionId: 'features', custom: '   ' }], 'custom'],
    ['nothing', [features], [{ questionId: 'features', optionIds: [] }], 'has no answer'],
    ['a missing step', [database, features], [{ questionId: 'database', optionIds: ['sqlite'] }], 'Which features do you want?'],
    ['a question that is not on the card', [database], [{ questionId: 'database', optionIds: ['sqlite'] }, { questionId: 'other', optionIds: ['a'] }], 'has no question other'],
  ])('refuses %s, and the card stays pending', async (_, questions, answers, problem) => {
    const { session, answer } = await ask(questions);
    await expect(answer(...answers)).rejects.toThrow(problem);
    expect(await cardsOf(session)).toMatchObject([{ state: 'pending' }]);
    expect(await turnsOf(session)).toHaveLength(1);
  });

  it('records one answer and starts one turn when two devices send at the same time', async () => {
    const { session, answer, settle } = await ask([database]);
    const replies = await Promise.all([
      answer({ questionId: 'database', optionIds: ['postgres'] }),
      answer({ questionId: 'database', optionIds: ['sqlite'] }),
      settle({ state: 'dismissed' }),
    ]);
    expect(replies.map(({ result }) => result).sort()).toEqual(['already_settled', 'already_settled', 'settled']);
    const [card] = await cardsOf(session);
    for (const reply of replies) expect(reply.card).toEqual(card);
    await session.settled();
    expect(await answer({ questionId: 'database', optionIds: ['wipe'] })).toMatchObject({ result: 'already_settled', card });
    expect(await turnsOf(session)).toHaveLength(2);
  });

  it('does not know a card of another session', async () => {
    const { card } = await ask([database]);
    const other = await Session.create(api);
    expect(await cardsOf(other)).toEqual([]);
    await expect(api.call('POST', `/v1/sessions/${other.id}/question-cards/${card.callId}`, { state: 'dismissed' })).rejects.toThrow('no such question card');
  });

  it('keeps the card open for later when the user writes something else first', async () => {
    const { session, answer } = await ask([database]);
    await session.send('What is the difference?');
    expect(await cardsOf(session)).toMatchObject([{ state: 'pending' }]);
    await answer({ questionId: 'database', optionIds: ['sqlite'] });
    await session.settled();
    expect(heard()).toContain('I picked: "SQLite"');
  });

  it('refuses an answer while the Bot works, and takes it afterwards', async () => {
    let release = () => {};
    const held = new Promise<void>((resolve) => (release = resolve));
    const slow = new (class extends FakeProvider {
      override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        if (JSON.stringify(request.messages.at(-1)).includes('take your time')) await held;
        return super.complete(request, signal);
      }
    })();
    const { api: client } = await startInProcess(makeHome(), slow);
    const { session, answer } = await ask([database], client);
    await session.post('take your time');
    await expect(answer({ questionId: 'database', optionIds: ['sqlite'] })).rejects.toThrow('still working');
    expect(await cardsOf(session, client)).toMatchObject([{ state: 'pending' }]);
    release();
    await session.settled();
    expect(await answer({ questionId: 'database', optionIds: ['sqlite'] })).toMatchObject({ result: 'settled' });
  });
});

it('opens the card again in a fork from it, and keeps the answer in a fork from a later message', async () => {
  const { session, card, answer } = await ask([database]);
  await answer({ questionId: 'database', optionIds: ['postgres'] });
  await session.settled();
  const reply = (await session.events()).findLast((event) => event.kind === 'assistant_message');
  const fork = async (at: unknown) => new Session(api, (await api.call<{ id: string }>('POST', `/v1/sessions/${session.id}/fork`, { title: 'Fork', at })).id);
  const again = await fork({ callId: card.callId, started: false });
  const later = await fork({ seq: reply?.seq });
  expect(await cardsOf(again)).toMatchObject([{ state: 'pending' }]);
  expect(await cardsOf(later)).toMatchObject([{ state: 'answered', answers: [{ optionIds: ['postgres'] }] }]);

  await api.call('POST', `/v1/sessions/${again.id}/question-cards/${card.callId}`, { state: 'answered', answers: [{ questionId: 'database', optionIds: ['sqlite'] }] });
  await again.settled();
  expect(heard()).toContain('I picked: "SQLite"');
  expect(await cardsOf(session)).toMatchObject([{ answers: [{ optionIds: ['postgres'] }] }]);
});

it('keeps pending, answered and dismissed cards after agentd restarts', async () => {
  const kept = makeHome();
  const first = await startInProcess(kept);
  const pending = await ask([database, features], first.api);
  const answered = await ask([features], first.api);
  await answered.answer({ questionId: 'features', optionIds: ['search'], custom: 'Dark mode' });
  const dismissed = await ask([database], first.api);
  await dismissed.settle({ state: 'dismissed' });
  await Promise.all([answered, dismissed].map(({ session }) => session.settled()));
  const all = [pending, answered, dismissed];
  const before = await Promise.all(all.map(({ session }) => cardsOf(session, first.api)));
  expect(before.flat().map(({ state }) => state)).toEqual(['pending', 'answered', 'dismissed']);
  await first.daemon.stop();

  const { api: again } = await startInProcess(kept);
  expect(await Promise.all(all.map(({ session }) => cardsOf(session, again)))).toEqual(before);
  const reopened = new Session(again, answered.session.id);
  const [card] = before[1] ?? [];
  if (!card) throw new Error('there is no card');
  expect(await again.call('POST', `/v1/sessions/${reopened.id}/question-cards/${card.callId}`, settled(card))).toMatchObject({ result: 'already_settled' });
  expect(await turnsOf(reopened)).toHaveLength(2);
});

async function submitWithLostResponse<T>(submit: (body: unknown) => Promise<T>, settlement: Settlement): Promise<T> {
  const relay = createServer();
  const url = await listen(relay, 0);
  try {
    const forwarded = (async () => {
      const [request, response] = await once(relay, 'request') as [IncomingMessage, ServerResponse];
      const reply = await submit(await json(request));
      response.destroy();
      return reply;
    })();
    const lost = fetch(url, {
      method: 'POST', body: JSON.stringify(settlement), signal: AbortSignal.timeout(20_000),
    });
    const [reply] = await Promise.all([forwarded, expect(lost).rejects.toHaveProperty('cause.code', 'UND_ERR_SOCKET')]);
    return reply;
  } finally {
    relay.closeAllConnections();
    await new Promise<void>((closed) => relay.close(() => closed()));
  }
}

it('lists and settles the same stored cards as full replay across a lost response and restart', async () => {
  const secret = 'synthetic-id-for-card-tests';
  const encoded = Buffer.from(secret).toString('hex');
  const redacted = '[redacted:ID]';
  const stored = makeHome({}, { ID: secret });
  const selection = { provider: 'fake', model: 'first-model' };
  const history = [
    { kind: 'session_created', title: 'Source', origin: { kind: 'chat' } },
    { kind: 'turn_started', turnId: redacted, text: 'First', context: '', selection },
    { kind: 'segment_started', system: 'Help the user', tools: [], summary: null },
    { kind: 'turn_steered', turnId: redacted, text: 'Check this first' },
    { kind: 'request_rejected', turnId: redacted },
    { kind: 'assistant_message', turnId: redacted, content: [{ type: 'text', text: 'Checking' }], stopReason: 'end_turn', model: 'fake', usage: { contextTokens: 100, outputTokens: 2 } },
    { kind: 'tool_call', turnId: redacted, callId: 'unrelated', tool: 'another_tool', input: { questions: [database] }, access: 'needs_approval' },
    { kind: 'waiting_approval', turnId: redacted, callId: 'unrelated', reason: 'Confirm' },
    { kind: 'approval_decided', turnId: redacted, callId: 'unrelated', decision: 'approve', note: '' },
    { kind: 'tool_started', turnId: redacted, callId: 'unrelated' },
    { kind: 'tool_result', turnId: redacted, callId: 'unrelated', status: 'ok', output: 'Done' },
    { kind: 'turn_ended', turnId: redacted, status: 'completed', reason: '' },
    { kind: 'turn_started', turnId: secret, text: 'Ask', context: '', selection: { provider: 'fake', model: 'asking-model' } },
    { kind: 'tool_call', turnId: secret, callId: secret, tool: 'ask_question', input: { questions: [database] }, access: 'safe' },
    { kind: 'tool_call', turnId: secret, callId: encoded, tool: 'ask_question', input: { questions: [{ ...database, prompt: `Choose for ${secret}` }] }, access: 'safe' },
    { kind: 'tool_call', turnId: secret, callId: 'first-card', tool: 'ask_question', input: { questions: [database] }, access: 'safe' },
    { kind: 'tool_call', turnId: secret, callId: 'invalid', tool: 'ask_question', input: { questions: [database, database] }, access: 'safe' },
    { kind: 'tool_call', turnId: secret, callId: 'failed', tool: 'ask_question', input: { questions: [database] }, access: 'safe' },
    { kind: 'tool_result', turnId: secret, callId: 'first-card', status: 'ok', output: '' },
    { kind: 'tool_result', turnId: secret, callId: redacted, status: 'ok', output: '' },
    { kind: 'tool_result', turnId: secret, callId: encoded.toUpperCase(), status: 'ok', output: '' },
    { kind: 'tool_result', turnId: secret, callId: 'invalid', status: 'ok', output: '' },
    { kind: 'tool_result', turnId: secret, callId: 'failed', status: 'error', output: '' },
    { kind: 'turn_ended', turnId: secret, status: 'completed', reason: '' },
    { kind: 'turn_started', turnId: 'dismissed', text: 'Dismissed', context: '', card: { callId: 'first-card', state: 'dismissed' } },
    { kind: 'turn_ended', turnId: 'dismissed', status: 'completed', reason: '' },
  ] satisfies EventBody[];
  expectTypeOf<(typeof history)[number]['kind']>().toEqualTypeOf<EventBody['kind']>();
  const db = openDatabase(join(stored.path, 'agentd.sqlite'));
  try {
    new EventLog(db, new Secrets({})).append('source', history);
  } finally {
    db.close();
  }

  const { daemon, api: client } = await startInProcess(stored);
  const session = new Session(client, 'source');
  const question = { ...database, select: 'single', allowCustom: false, options: database.options.map((option) => ({ ...option, style: option.style ?? 'default' })) };
  const pending = {
    callId: redacted, turnId: redacted, state: 'pending',
    questions: [{ ...question, prompt: `Choose for ${redacted}` }],
  };
  const first = {
    callId: 'first-card', turnId: redacted, state: 'dismissed',
    questions: [question],
  };
  const before = cardsIn(await session.events());
  expect(before).toEqual([first, pending]);
  expect(await cardsOf(session, client)).toEqual(before);
  const path = `/v1/sessions/${session.id}/question-cards/${encodeURIComponent(redacted)}`;
  const answer = { state: 'answered', answers: [{ questionId: 'database', optionIds: ['sqlite'] }] } satisfies Settlement;
  const posted = await submitWithLostResponse((body) => client.call('POST', path, body), answer);
  await session.settled();
  const after = cardsIn(await session.events());
  expect(after).toEqual([first, { ...pending, ...answer }]);
  expect(posted).toEqual({ result: 'settled', card: after[1] });
  await daemon.stop();

  const { api: restarted } = await startInProcess(stored);
  const reopened = new Session(restarted, session.id);
  expect(await cardsOf(reopened, restarted)).toEqual(after);
  expect(await restarted.call('POST', path, answer)).toEqual({ result: 'already_settled', card: after[1] });
  expect(await restarted.call('POST', path, { state: 'dismissed' })).toEqual({ result: 'already_settled', card: after[1] });
  const events = await reopened.events();
  expect(cardsIn(events)).toEqual(after);
  const turns = events.filter((event) => event.kind === 'turn_started');
  expect(turns).toHaveLength(4);
  expect(turns.at(-1)).toMatchObject({ selection, card: { ...answer, callId: redacted } });
});
