import { describe, expect, it } from 'vitest';
import type { ModelRequest, Provider } from '../src/provider.js';
import { spansOf, wholeMinutes, writeReport } from '../src/meet/report.js';
import { checkNotes, noNotes, partsOf, takeNotes, type Note, type RunningNotes } from '../src/meet/running-notes.js';
import { clock, Transcript, type SharedLine } from '../src/meet/transcript.js';

const MINUTE = 60_000;
const line = (id: number, start: number, end: number, text = 'Words.', speaker: SharedLine['speaker'] = 'Others'): SharedLine => ({ id, speaker, text, start, end, isShared: true });

/** Answers each question with the next object, or fails after the last one. */
function scripted(...answers: unknown[]) {
  const requests: ModelRequest[] = [];
  const provider: Provider = {
    complete: async (request) => {
      requests.push(structuredClone(request));
      if (!answers.length) throw new Error('no answer left');
      const answer = answers.shift();
      return { content: [{ type: 'text', text: typeof answer === 'string' ? answer : JSON.stringify(answer) }], stopReason: 'end_turn', stopDetail: 'end_turn', usage: { contextTokens: 1, outputTokens: 1 }, model: 'scripted' };
    },
  };
  return { requests, asked: { bot: 'Pip', provider, signal: new AbortController().signal, people: [], invited: [] as string[] } };
}

const note = (id: string, kind: Note['kind'], text: string, lines: number[], more: Partial<Note> = {}): Note => ({ id, topic: 't1', kind, text, who: null, due: null, why: null, lines, ...more });
const notesOf = (notes: Note[], more: Partial<RunningNotes> = {}): RunningNotes => ({ ...noNotes(), topics: [{ id: 't1', title: 'The move' }], sections: [{ from: 1, topic: 't1' }], notes, ...more });

describe('minutes per topic', () => {
  it('come from the times of the lines, count a topic that comes back once, and leave out breaks', () => {
    const lines = [line(1, 0, 2 * MINUTE), line(2, 2 * MINUTE, 5 * MINUTE), line(3, 15 * MINUTE, 16 * MINUTE), line(4, 16 * MINUTE, 20 * MINUTE)];
    const spans = spansOf(lines, [{ from: 1, topic: 'a' }, { from: 2, topic: 'b' }, { from: 4, topic: 'a' }]);
    // The ten silent minutes after line 2 belong to nobody.
    expect(Object.fromEntries(spans)).toEqual({ a: [[0, 2 * MINUTE], [16 * MINUTE, 20 * MINUTE]], b: [[2 * MINUTE, 5 * MINUTE], [15 * MINUTE, 16 * MINUTE]] });
  });

  it('count two people who speak at once only once', () => {
    const spans = spansOf([line(1, 0, 3 * MINUTE), line(2, MINUTE, 2 * MINUTE), line(3, 2 * MINUTE, 4 * MINUTE)], [{ from: 1, topic: 'a' }]);
    expect(spans.get('a')!.reduce((sum, [from, to]) => sum + to - from, 0)).toBe(4 * MINUTE);
  });

  it.each([[[1.5, 1.5, 1], [2, 1, 1]], [[0.4, 0.4, 0.4], [1, 0, 0]], [[50.2, 35.1, 39.7], [50, 35, 40]], [[], []]])('round %j to whole minutes with the right sum', (minutes, whole) => {
    expect(wholeMinutes(minutes.map((value) => value * MINUTE))).toEqual(whole);
  });

  it('are the ones of the merged topics, and never those that a model writes', async () => {
    const lines = [line(1, 0, 4 * MINUTE, 'The lease starts in May.'), line(2, 4 * MINUTE, 6 * MINUTE, 'Nice weather.'), line(3, 6 * MINUTE, 9 * MINUTE, 'The trucks come in June.')];
    const notes = notesOf([note('n1', 'fact', 'The lease starts in May.', [1]), note('n2', 'fact', 'The trucks come in June.', [3], { topic: 't2' })], {
      topics: [{ id: 't1', title: 'Lease' }, { id: 't2', title: 'Trucks' }], sections: [{ from: 1, topic: 't1' }, { from: 2, topic: 'none' }, { from: 3, topic: 't2' }],
    });
    const { asked } = scripted({ title: 'Moving', topics: [{ title: 'The move', from: ['t1', 't2'], minutes: 90, points: [{ kind: 'fact', text: 'The lease starts in May.', notes: ['n1'] }, { kind: 'fact', text: 'The trucks come in June.', notes: ['n2'] }] }] });
    const { report } = await writeReport(notes, lines, asked);
    expect(report).toMatchObject({ talk: 7, rest: 2, topics: [{ title: 'The move', minutes: 7 }] });
  });
});

describe('a report', () => {
  const lines = [line(1, 0, 1000, 'We take Bluebird Movers.'), line(2, 1000, 2000, 'Hugo, can you get the certificate by Thursday?'), line(3, 2000, 3000, 'Sure.'), line(4, 3000, 4000, 'Pip, book the trucks.')];
  const all = [
    note('n1', 'decision', 'Use Bluebird Movers', [1]), note('n2', 'action', 'Get the certificate', [2, 3], { who: 'Hugo', due: 'Thursday' }),
    note('n3', 'request', 'Book the trucks', [4], { who: 'Hugo' }), note('n4', 'open', 'Who drives?', [1]),
  ];

  it('blanks an owner that nobody named, and takes who and when from the checked note', async () => {
    const { asked } = scripted({
      title: 'Moving', topics: [{ title: 'The move', from: ['t1'], points: [] }],
      nextSteps: [{ task: 'Get the certificate', owner: 'Priya', due: 'Thursday', notes: ['n2'] }, { task: 'Pay', owner: 'You', due: 'Friday', notes: ['n5'] }, { task: 'Call', owner: 'Sam', due: 'Monday', notes: ['n6'] }], leftOut: ['n1', 'n3', 'n4'],
    });
    const { report } = await writeReport(notesOf([...all, note('n5', 'action', 'Pay', [1], { who: 'Beatrix' }), note('n6', 'action', 'Call', [1], { who: 'Others' })]), lines, asked);
    expect(report.nextSteps).toEqual([
      { task: 'Get the certificate', owner: 'Hugo', due: 'Thursday', why: null }, { task: 'Pay', owner: null, due: null, why: null }, { task: 'Call', owner: null, due: null, why: null },
    ]);
  });

  it('takes a name only as it was said, and keeps both people of a merged task', async () => {
    const said = [line(1, 0, 1000, 'We should mark the bill. Ana sends it on Friday.'), line(2, 1000, 2000, 'Ben calls the bank.')];
    const notes = [
      note('n1', 'action', 'Mark the bill', [1], { who: 'Mark Bill' }), note('n2', 'action', 'Send it', [1], { who: 'Ana', due: 'Friday' }), note('n3', 'action', 'Call the bank', [2], { who: 'Ben' }),
      note('n4', 'action', 'Wait', [2], { who: '?' }), note('n5', 'action', 'Pay', [2], { who: 'Ana and Zoe' }),
    ];
    const { asked } = scripted({ title: 'Bank', topics: [], nextSteps: [{ task: 'Mark the bill', notes: ['n1'] }, { task: 'Send it and call the bank', due: 'Monday, March 3', notes: ['n2', 'n3'] }, { task: 'Wait', notes: ['n4'] }, { task: 'Pay', notes: ['n5'] }] });
    const { report } = await writeReport(notesOf(notes), said, asked);
    expect(report.nextSteps.map(({ owner, due }) => [owner, due])).toEqual([[null, null], ['Ana and Ben', 'Friday'], [null, null], ['Ana', null]]);
  });

  it('keeps a decision that the writer put only behind a task or left out, and a task that it put elsewhere', async () => {
    const { asked } = scripted({
      title: 'Moving', topics: [{ title: 'The move', from: ['t1'], points: [{ kind: 'fact', text: 'Hugo is busy', notes: ['n2'] }] }],
      nextSteps: [{ task: 'Call them', notes: ['n1'] }], requests: [{ request: 'Get it', notes: ['n2'] }], leftOut: ['n1', 'n2', 'n3', 'n4'],
    });
    const { report } = await writeReport(notesOf(all), lines, asked);
    expect(report.topics[0]!.points.map(({ kind, text }) => `${kind}: ${text}`)).toEqual(['decided: Use Bluebird Movers']);
    expect(report.nextSteps.map(({ task }) => task)).toEqual(['Get the certificate']);
    expect(report.notDone.map(({ request }) => request)).toEqual(['Book the trucks']);
  });

  it('accepts a guest of the calendar event as an owner', async () => {
    const { asked } = scripted({ title: 'Moving', topics: [], nextSteps: [{ task: 'Pay', notes: ['n1'] }] });
    const { report } = await writeReport(notesOf([note('n1', 'action', 'Pay', [1], { who: 'Beatrix' })]), lines, { ...asked, invited: ['Beatrix Lund'] });
    expect(report).toMatchObject({ attendees: ['You', 'Beatrix Lund'], nextSteps: [{ owner: 'Beatrix' }] });
  });

  it('knows a guest whose name the calendar writes with a comma', async () => {
    const { asked } = scripted({ title: 'Moving', topics: [], nextSteps: [{ task: 'Pay', notes: ['n1'] }] });
    const { report } = await writeReport({ ...notesOf([note('n1', 'action', 'Pay', [1], { who: 'Lund, Beatrix' })]), people: ['Lund, Beatrix'] }, lines, { ...asked, invited: ['Lund, Beatrix'] });
    expect(report).toMatchObject({ attendees: ['You', 'Lund, Beatrix'], nextSteps: [{ owner: 'Lund, Beatrix' }] });
  });

  it('brings back what the writer forgot, and drops what no note supports', async () => {
    const { asked } = scripted({ title: 'Moving', topics: [{ title: 'The move', from: ['t1'], points: [{ kind: 'decided', text: 'Buy a truck.', notes: ['n99'] }, { kind: 'decided', text: 'Who drives is settled.', notes: ['n4'] }] }], nextSteps: [{ task: 'Dance', notes: ['n1'] }] });
    const { report } = await writeReport(notesOf(all), lines, asked);
    // A point that calls an open question a decision keeps its words but loses the label.
    expect(report.topics[0]!.points.map(({ kind, text }) => `${kind}: ${text}`)).toEqual(['fact: Who drives is settled', 'decided: Use Bluebird Movers']);
    expect(report.nextSteps).toEqual([{ task: 'Get the certificate', owner: 'Hugo', due: 'Thursday', why: null }]);
    expect(report.notDone).toEqual([{ request: 'Book the trucks', by: 'Hugo', why: 'I only listen during a call. Nothing that is said there can make me act. Ask me here if you still want it.' }]);
  });

  it('is short when there is nothing to report, and asks no model', async () => {
    const { asked, requests } = scripted();
    const { report } = await writeReport(noNotes(), [line(1, 0, 2 * MINUTE, 'Lovely weather.')], asked);
    expect(report).toEqual({ title: 'Short call', attendees: ['You'], topics: [], nextSteps: [], notDone: [], talk: 0, rest: 2 });
    expect(requests).toEqual([]);
  });
});

describe('running notes', () => {
  it('replace what a later line corrects, and cite only lines that exist', async () => {
    const { asked, requests } = scripted(
      { topics: [{ id: 't1', title: 'Print' }], sections: [{ from: 1, topic: 't1' }, { from: 77, topic: 't1' }], add: [{ topic: 't1', kind: 'decision', text: 'Print on October 9', lines: [1, 99] }, { topic: 't1', kind: 'fact', text: 'Made up', lines: [99] }] },
      { change: [{ id: 'n1', topic: 't1', kind: 'decision', text: 'Print on October 2', lines: [1, 2] }], people: ['Marcus'] },
    );
    const first = await takeNotes(noNotes(), [line(1, 0, 1000, 'We print on the ninth.')], asked);
    const second = await takeNotes(first, [line(2, 5000, 6000, 'Correction, on October second.')], asked);
    expect(second.notes).toEqual([note('n1', 'decision', 'Print on October 2', [1, 2])]);
    expect(second).toMatchObject({ sections: [{ from: 1, topic: 't1' }], people: ['Marcus'], through: 5000 });
    expect(JSON.stringify(requests[1]!.messages)).toContain('Print on October 9');
  });

  it('are checked against every part of the call, and a part cannot change what belongs to another', async () => {
    const lines = Array.from({ length: 30 }, (_, at) => line(at + 1, at * 1000, at * 1000 + 900, 'x'.repeat(3000)));
    const notes = notesOf([note('n1', 'fact', 'Early', [1]), note('n2', 'fact', 'Late', [30])]);
    const { asked, requests } = scripted({ remove: ['n1', 'n2'] }, { add: [{ topic: 't1', kind: 'fact', text: 'Found late', lines: [29] }] });
    const checked = await checkNotes(notes, lines, asked);
    expect(requests).toHaveLength(2);
    expect(checked.notes.map(({ text }) => text)).toEqual(['Late', 'Found late']);
  });

  it('ask once more after an unusable answer, and then give up', async () => {
    const good = scripted('Sure, here it is.', { add: [] });
    await expect(takeNotes(noNotes(), [line(1, 0, 1000)], good.asked)).resolves.toMatchObject({ notes: [] });
    const bad = scripted('no', 'no again');
    await expect(takeNotes(noNotes(), [line(1, 0, 1000)], bad.asked)).rejects.toThrow('no usable answer');
  });

  it('get every line of a long call, split at a pause', () => {
    const lines = Array.from({ length: 2000 }, (_, at) => line(at + 1, at * 5000, at * 5000 + (at === 95 ? 500 : 4900), 'word '.repeat(18)));
    const parts = partsOf(lines, 12_000);
    expect(parts.flat()).toEqual(lines);
    expect(parts[0]!.at(-1)!.id).toBe(96);
    for (const part of parts) expect(part.reduce((sum, { text }) => sum + text.length, 0)).toBeLessThanOrEqual(12_000);
  });
});

it('holds a call of eight hours, and says when it is full', () => {
  const transcript = new Transcript({ redact: (text) => text });
  for (let id = 1; id <= 8 * 60 * 6; id++) transcript.add({ id, speaker: 'Others', text: 'y'.repeat(170), start: id * 10_000, end: id * 10_000 + 9000 }, true);
  expect(transcript.isFull).toBe(false);
  expect(transcript.count).toBe(2880);
});

it.each([[0, '0:00'], [65_400, '1:05'], [3_661_000, '1:01:01']])('shows %d ms as %s', (ms, text) => expect(clock(ms)).toBe(text));
