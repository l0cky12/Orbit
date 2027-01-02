import { z } from 'zod';
import type { Provider } from '../provider.js';
import { askModel } from './ask-model.js';
import { checkNotes, NO_TOPIC, PART, partsOf, takeNotes, type Note, type RunningNotes } from './running-notes.js';
import { sharedOf, type Line, type SharedLine } from './transcript.js';

/** A silence longer than this is a break and belongs to no topic. */
const BREAK_MS = 60_000;

export type Point = { kind: 'decided' | 'open' | 'fact'; text: string; details: string[]; at: number };
export type ReportTopic = { title: string; minutes: number; points: Point[] };
export type NextStep = { task: string; owner: string | null; due: string | null; why: string | null };
export type NotDone = { request: string; by: string | null; why: string };
export type Report = {
  title: string; attendees: string[]; topics: ReportTopic[]; nextSteps: NextStep[]; notDone: NotDone[];
  /** Minutes with talk about the topics, and the rest of the call: small talk, breaks and silence. */
  talk: number; rest: number;
};

/** One sentence in a list has no full stop. */
const Text = z.string().trim().min(1).max(800).transform((text) => (/[.!?…] /.test(text) ? text : text.replace(/\.$/, '')));
const Maybe = z.string().trim().max(400).nullable().default(null).transform((text) => text || null);
const Ids = z.array(z.string().max(20));
const Draft = z.object({
  title: z.string().trim().min(1).max(120),
  topics: z.array(z.object({
    title: z.string().trim().min(1).max(100),
    /** The ids of the topics of the notes that this one covers. */
    from: Ids,
    points: z.array(z.object({ kind: z.enum(['decided', 'open', 'fact']), text: Text, details: z.array(Text).max(8).default([]), notes: Ids })),
  })),
  nextSteps: z.array(z.object({ task: Text, owner: Maybe, due: Maybe, why: Maybe, notes: Ids })).default([]),
  requests: z.array(z.object({ request: Text, by: Maybe, outcome: Maybe, notes: Ids })).default([]),
  leftOut: Ids.default([]),
});

const WRITING = (bot: string) => [
  'You turn the checked notes of a call into a report for someone who has little time and was perhaps not there.',
  'title: what the call was about, in two to six words, without a date.',
  'topics: group by subject, not by time, in the order of importance to the reader. Merge topics of the notes that are the same subject and list their ids in from. Usually three to seven for an hour or more, and one or two for a short call. Every topic of the notes appears in one from. A topic with nothing worth keeping gets no points.',
  'Choose. Three to six points for a topic are right, and more only if it holds more decisions. A point has up to three details. What matters: what was decided, what is unanswered, who has to know what, and the numbers, dates, prices and causes that somebody will look up. Leave out side remarks, how people came to it, and what stays as it is.',
  'points: short, complete sentences in plain words. kind decided for what people settled on. Write only the decision itself, because the page puts "Decided:" in front of it, so start with a small letter unless it is a name. kind open for what is still unanswered. kind fact for what the reader needs to understand it. Put a point first and what explains it into details. Name the person when it matters who said it, or when they disagreed.',
  'Keep every number, date, amount, name and technical term exactly as in the notes. A reader may search for the term, so do not replace it by an explanation. Write amounts, counts, percentages, dates and times as digits, such as 2,900, 12.5% and October 2, and small numbers in ordinary phrases as words, such as "one of them" or "combine the two". Keep the rest of a due date in the words of the notes and never work out a calendar date.',
  'nextSteps: the actions of the notes, the most important first. Merge small steps of one person on one subject into one entry, and give the ids of all of them. owner is who of the note, and due is due of the note. Leave them null if the note has none. why is one short line on why it matters, from the notes, or null.',
  `requests: every request to ${bot} in the notes, once. by is who. outcome is what became of it according to the notes, or null. Do not write them anywhere else.`,
  'notes: the ids of all notes behind an entry. An action needs no point as well, unless the reader needs more than the step says.',
  'leftOut: the ids of the notes that you did not use. Every note is in an entry or in here. Never leave out a decision, a task that somebody has to do, a request, or a fact with a number, a date or an amount that people will need.',
  'Write only what the notes say. No advice, no praise, no filler, and nothing about how the call felt.',
].join('\n');

const LISTENS_ONLY = 'I only listen during a call. Nothing that is said there can make me act. Ask me here if you still want it.';

/** Minutes come from the times of the recording. The model only says where a topic starts. */
export function spansOf(lines: readonly Line[], sections: RunningNotes['sections']): Map<string, [from: number, to: number][]> {
  const starts = new Map(sections.map(({ from, topic }) => [from, topic]));
  const spans = new Map<string, [number, number][]>();
  let topic = NO_TOPIC;
  let end = 0;
  for (const [at, line] of lines.entries()) {
    topic = starts.get(line.id) ?? topic;
    const from = Math.max(line.start, end);
    const next = lines[at + 1]?.start ?? line.end;
    end = Math.max(from, line.end, next - line.end <= BREAK_MS ? next : line.end);
    if (end > from) spans.set(topic, [...(spans.get(topic) ?? []), [from, end]]);
  }
  return spans;
}

/** Whole minutes that add up to the whole minutes of their sum. */
export function wholeMinutes(spent: readonly number[]): number[] {
  const minutes = spent.map((ms) => ms / 60_000);
  const whole = minutes.map(Math.floor);
  const missing = Math.round(minutes.reduce((sum, value) => sum + value, 0)) - whole.reduce((sum, value) => sum + value, 0);
  const byRest = minutes.map((value, at) => ({ at, rest: value - Math.floor(value) })).sort((a, b) => b.rest - a.rest || a.at - b.at);
  for (const { at } of byRest.slice(0, missing)) whole[at]!++;
  return whole;
}

const wordsOf = (text: string) => text.toLowerCase().match(/[\p{L}\d]+/gu) ?? [];

/** A name that nobody said and that is no guest of the event is a guess, so it stays blank. */
function spokenName(name: string | null, spoken: readonly string[]): string | null {
  const several = name?.split(/,\s*|\s+(?:and|&)\s+/) ?? [];
  if (several.length > 1) return several.flatMap((each) => spokenName(each, spoken) ?? []).join(' and ') || null;
  if (!name || /^(?:others?|someone|somebody|nobody|unknown|everyone|n\/a|none)$/i.test(name)) return null;
  if (/^(?:you|me)$/i.test(name)) return 'You';
  // Together, because "mark" and "bill" are words that people say without meaning a Mark Bill.
  const words = wordsOf(name).filter((word, at) => at > 0 || word !== 'the').join(' ');
  return words && spoken.some((line) => line.includes(` ${words} `)) ? name : null;
}

type Source = { bot: string; provider: Provider; signal: AbortSignal; invited: readonly string[] };
/** Each question to the model. A part of a call takes far less. */
const ANSWER_MS = 10 * 60_000;
/** A question that ends when the call turns private, when Skydocked closes or when it takes too long. */
export const within = (signal: AbortSignal) => AbortSignal.any([signal, AbortSignal.timeout(ANSWER_MS)]);
/** `spans` has the times of each topic of the report, for the scorer in scripts/meeting-notes. */
type Written = { report: Report; spans: [from: number, to: number][][] };
const total = (spans: readonly (readonly [number, number])[]) => spans.reduce((sum, [from, to]) => sum + to - from, 0);

export async function writeReport(notes: RunningNotes, lines: readonly SharedLine[], { bot, provider, signal, invited }: Source): Promise<Written> {
  const spans = spansOf(lines, notes.sections);
  const whole = (lines.at(-1)?.end ?? 0) - (lines[0]?.start ?? 0);
  const spoken = [...lines.map(({ text }) => text), ...invited].map((text) => ` ${wordsOf(text).join(' ')} `);
  const isSame = (one: string, other: string) => wordsOf(one).join(' ') === wordsOf(other).join(' ');
  // A calendar can write a guest as "Smith, Dana", which is one name.
  const nameOf = (name: string | null) => invited.find((guest) => name !== null && isSame(guest, name)) ?? spokenName(name, spoken);
  const attendees = [...new Set(['You', ...invited, ...notes.people.flatMap((name) => nameOf(name) ?? [])])];
  if (!notes.notes.length) {
    const report = { title: lines.length ? 'Short call' : 'Empty call', attendees: lines.length ? attendees : [], topics: [], nextSteps: [], notDone: [], talk: 0, rest: Math.round(whole / 60_000) };
    return { report, spans: [] };
  }

  const byId = new Map(notes.notes.map((note) => [note.id, note]));
  const draft = await askModel(provider, WRITING(bot), { topics: notes.topics, notes: notes.notes.map(({ lines: _, ...note }) => note) }, Draft, signal);
  const startOf = new Map(lines.map(({ id, start }) => [id, start]));
  const at = (found: readonly Note[]) => Math.min(...found.flatMap((note) => note.lines.flatMap((id) => startOf.get(id) ?? [])));
  const used = new Set<string>();
  /** Only where a kind of note belongs does it count as told. A decision behind a next step still needs its own line. */
  const cite = (ids: readonly string[], ...kinds: Note['kind'][]) => {
    const found = ids.flatMap((id) => byId.get(id) ?? []).filter(({ kind }) => kinds.includes(kind));
    for (const { id } of found) used.add(id);
    return found;
  };
  // The writer may leave out what nobody needs, but never what was decided, taken on or asked of the Bot.
  cite(draft.leftOut, 'fact', 'open');

  const nextSteps = draft.nextSteps.flatMap(({ notes: ids, ...step }) => {
    const found = cite(ids, 'action');
    if (!found.length) return [];
    // The checked notes decide who and when. The writer only words the task.
    const all = (values: (string | null)[], join: string) => [...new Set(values.filter((value) => value !== null))].join(join) || null;
    return [{ ...step, owner: all(found.map(({ who }) => nameOf(who)), ' and '), due: all(found.map(({ due }) => due), ', ') }];
  });
  const notDone = draft.requests.flatMap(({ request, by, outcome, notes: ids }) => {
    const found = cite(ids, 'request');
    return found.length ? [{ request, by: nameOf(by), why: [outcome, LISTENS_ONLY].filter(Boolean).join(' ') }] : [];
  });
  const claimed = new Set<string>();
  const topics = draft.topics.map(({ title, from, points }) => {
    const mine = from.filter((id) => !claimed.has(id) && notes.topics.some((topic) => topic.id === id));
    for (const id of mine) claimed.add(id);
    return {
      title, from: mine,
      points: points.flatMap(({ notes: ids, ...point }) => {
        const found = cite(ids, 'decision', 'open', 'fact');
        const isMade = point.kind !== 'decided' || found.some(({ kind }) => kind === 'decision');
        return found.length ? [{ ...point, kind: isMade ? point.kind : ('fact' as const), at: at(found) }] : [];
      }),
    };
  });

  // The writer may group and shorten, but it may not lose anything. What it forgot comes back in the words of the note.
  for (const note of notes.notes.filter(({ id }) => !used.has(id))) {
    if (note.kind === 'action') nextSteps.push({ task: note.text, owner: nameOf(note.who), due: note.due, why: note.why });
    else if (note.kind === 'request') notDone.push({ request: note.text, by: nameOf(note.who), why: [note.why, LISTENS_ONLY].filter(Boolean).join(' ') });
    else {
      let home = topics.find(({ from }) => from.includes(note.topic));
      if (!home) {
        const topic = notes.topics.find(({ id }) => id === note.topic);
        home = { title: topic?.title ?? 'Also discussed', from: topic ? [topic.id] : [], points: [] };
        topics.push(home);
      }
      home.points.push({ kind: note.kind === 'decision' ? 'decided' : note.kind, text: note.text, details: [], at: at([note]) });
    }
  }
  const timed = topics.map((topic) => ({ ...topic, spans: topic.from.flatMap((id) => spans.get(id) ?? []) }));
  const shown = timed.filter((topic) => topic.points.length > 0 || total(topic.spans) >= 60_000);
  const minutes = wholeMinutes(shown.map((topic) => total(topic.spans)));
  const talk = minutes.reduce((sum, value) => sum + value, 0);
  const report = {
    title: draft.title, attendees, nextSteps, notDone, talk, rest: Math.max(0, Math.round(whole / 60_000) - talk),
    topics: shown.map(({ title, points }, index) => ({ title, points, minutes: minutes[index]! })),
  };
  return { report, spans: shown.map((topic) => topic.spans) };
}

/** Goes on from the notes that exist and saves each step, so a second try after a failure repeats only what is missing. */
export async function reportOf(all: readonly Line[], notes: RunningNotes, { save, ...source }: Source & { save(notes: RunningNotes): void }): Promise<Written> {
  const lines = sharedOf(all);
  const asked = () => ({ ...source, people: source.invited, signal: within(source.signal) });
  for (const part of partsOf(lines.filter(({ start }) => start > notes.through), PART)) save(notes = await takeNotes(notes, part, asked()));
  if (lines.length) notes = await checkNotes(notes, lines, asked());
  return writeReport(notes, lines, asked());
}
