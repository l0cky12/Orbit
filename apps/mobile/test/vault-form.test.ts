import { expect, test } from 'vitest';
import { AgentEvent } from '../src/api/schema';
import { itemsOf } from '../src/backup/events';
import { Item } from '../src/backup/items';
import { isFilledIn, vaultFormOf } from '../src/cards/vault-form/form';
import { addEvents, callsOf, emptyTranscript } from '../src/state/transcript';

const TOOL = 'request_secret_form';
const input = { name: 'EXAMPLE_LOGIN', title: 'Sign in', fields: [{ name: 'username', label: 'Email', kind: 'email' }, { name: 'password', label: 'Pass\u202eword' }, { name: 'url', label: 'Address', kind: 'url', optional: true }] };

const chatThat = (...bodies: Record<string, unknown>[]) =>
  [{ kind: 'turn_started', text: 'go' }, { kind: 'tool_call', callId: 'c1', tool: TOOL, input, access: 'needs_approval' }, { kind: 'waiting_approval', callId: 'c1', reason: 'asks' }, ...bodies].map((body, index) =>
    AgentEvent.parse({ turnId: 't1', sessionId: 's1', at: new Date(1_000 * (index + 1)).toISOString(), ...body, seq: index + 1 }),
  );
const started = { kind: 'tool_started', callId: 'c1' };
const decided = (decision: 'approve' | 'deny') => ({ kind: 'approval_decided', callId: 'c1', decision });
const ended = (status: string) => ({ kind: 'tool_result', callId: 'c1', status, output: 'x' });

test('masks each field that does not say what it is, and shows hidden characters', () => {
  const form = vaultFormOf(TOOL, input);
  expect(form?.fields.map(({ label, kind, optional }) => [label, kind, optional])).toEqual([['Email', 'email', false], ['Pass\\u202eword', 'secret', false], ['Address', 'url', true]]);
  expect([vaultFormOf('write_file', input), vaultFormOf(TOOL, { name: 'X' }), vaultFormOf(TOOL, { ...input, fields: [] })]).toEqual([null, null, null]);
});

test('can be saved when every required field has a value', () => {
  const form = vaultFormOf(TOOL, input)!;
  const answers: Record<string, string>[] = [{}, { username: 'ada' }, { username: 'ada', password: 'x' }];
  expect(answers.map((values) => isFilledIn(form, values))).toEqual([false, false, true]);
});

test('a chat shows a form for a call that waits, and none for one that was refused', () => {
  expect(callsOf(addEvents(emptyTranscript, chatThat()))[0]).toMatchObject({ title: 'Sign in', approval: 'waiting', vaultRequest: { sessionId: 's1', form: { name: 'EXAMPLE_LOGIN' } } });
  const refused = { kind: 'tool_call', callId: 'c2', tool: TOOL, input, access: 'rejected' };
  expect(callsOf(addEvents(emptyTranscript, chatThat(refused)))[1]).toMatchObject({ vaultRequest: null, state: 'blocked' });
});

test.each([
  ['open', []],
  ['allowed', [decided('approve'), started, ended('ok')]],
  ['allowed', [decided('approve'), ended('cancelled')]],
  ['denied', [decided('deny'), ended('denied')]],
  ['stopped', [ended('cancelled')]],
])('a backup has the same %s form as the desktop app', async (state, bodies) => {
  const { addEvents: desktopEvents, emptyChat } = (await import(new URL('../../../app/src/native/events.ts', import.meta.url).href)) as { addEvents(chat: unknown, events: unknown): { items: Item[] }; emptyChat: unknown };
  const events = chatThat(...bodies);
  const items = itemsOf(events);
  expect(items).toEqual(desktopEvents(emptyChat, events).items);
  expect(items.filter(({ kind }) => kind !== 'time' && kind !== 'text')).toMatchObject([{ kind: 'approval', rule: 'EXAMPLE_LOGIN', state, vaultForm: { name: 'EXAMPLE_LOGIN' } }]);
  expect(items.map((item) => Item.parse(item))).toEqual(items);
});
