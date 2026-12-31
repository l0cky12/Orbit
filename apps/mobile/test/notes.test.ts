import { describe, expect, test } from 'vitest';
import { AgentEvent } from '../src/api/schema';
import { itemsOf } from '../src/backup/events';
import { addEvents, chatEntries, emptyTranscript, statusOf } from '../src/state/transcript';

const at = new Date(Date.UTC(2026, 11, 1, 9)).toISOString();
const numbered = (events: Record<string, unknown>[]) => events.map((event, index) => AgentEvent.parse({ at, turnId: 'turn', ...event, seq: index + 1 }));
const asked = (turnId = 'turn') => ({ kind: 'turn_started', turnId, text: 'Where did they land?' });
const said = (text: string, tools: string[] = [], turnId = 'turn') => ({
  kind: 'assistant_message', turnId, model: 'fake', content: [{ type: 'text', text }, ...tools.map((name) => ({ type: 'tool_use', id: name, name, input: {} }))],
});
const used = (access = 'safe') => ({ kind: 'tool_call', callId: 'c', tool: 'write_file', input: {}, access });
const ended = (status = 'completed', turnId = 'turn') => ({ kind: 'turn_ended', turnId, status, reason: 'No quota.' });
const steps = Array.from({ length: 8 }, (_, i) => said(`Note ${i + 1}.`, ['read_file']));

const views = {
  chat: (events: Record<string, unknown>[]) => {
    const all = numbered(events);
    const whole = addEvents(emptyTranscript, all);
    for (let split = 1; split < all.length; split++) expect(addEvents(addEvents(emptyTranscript, all.slice(0, split)), all.slice(split))).toEqual(whole);
    return chatEntries(whole).flatMap((entry) => (entry.kind === 'assistant' || entry.kind === 'note' ? [entry.text] : entry.kind === 'call' ? ['card'] : []));
  },
  backup: (events: Record<string, unknown>[]) =>
    itemsOf(numbered(events)).flatMap((item) => (item.kind === 'text' && item.from === 'bot' ? [item.md] : item.kind === 'note' ? [item.label] : item.kind === 'approval' ? ['card'] : [])),
};

describe.each(['chat', 'backup'] as const)('the %s', (name) => {
  const shown = views[name];
  test('holds only the answer of a turn with eight notes', () => {
    expect(shown([asked(), ...steps, said('At Kujukuri.'), ended()])).toEqual(['At Kujukuri.']);
  });
  test('holds an answer beside a saved fact', () => {
    expect(shown([asked(), said('Try posole.', ['memory_write'])])).toEqual(['Try posole.']);
  });
  test('holds the text beside a call that needs approval', () => {
    expect(shown([asked(), said('This removes the old map.', ['write_file']), used('needs_approval')])).toEqual(['This removes the old map.', 'card']);
  });
  test('ends with the last text of a turn that has no separate answer', () => {
    expect(shown([asked(), ...steps, ended()])).toEqual(['Note 8.']);
    expect(shown([asked(), ...steps, ended('cancelled')])).toEqual(['Note 8.', 'Stopped']);
    expect(shown([asked(), ...steps, ended('failed')])).toEqual(['Note 8.', expect.stringMatching(/^This turn failed/)]);
  });
  test('holds an answer beside a question card, whatever else the message calls', () => {
    expect(shown([asked(), said('Here is the plan.', ['ask_question', 'read_file'])])).toEqual(['Here is the plan.']);
  });
  test('keeps an older note away from an approval that has no text', () => {
    expect(shown([asked(), said('Note.', ['read_file']), said('', ['write_file']), used('needs_approval')])).toEqual(['card']);
  });
  test('keeps the notes of two turns apart', () => {
    expect(shown([asked('a'), asked('b'), said('Note a.', ['read_file'], 'a'), said('Answer b.', [], 'b'), ended('completed', 'b'), ended('completed', 'a')])).toEqual(['Answer b.', 'Note a.']);
  });
});

test('the status stays while notes are hidden', () => {
  expect(statusOf(addEvents(emptyTranscript, numbered([asked(), ...steps])))).toBe('Looking into this…');
});

test('a call that a rule already approved does not show its note', () => {
  const events = [asked(), said('Saving that.', ['write_file']), { ...used('needs_approval'), policyReason: 'Your sharing rules allow this' }];
  expect(views.chat(events)).not.toContain('Saving that.');
  expect(views.backup(events)).not.toContain('Saving that.');
});
