import { z } from 'zod';
import type { Provider } from '../provider.js';
import { askModel } from './ask-model.js';
import { clock, type SharedLine } from './transcript.js';

/** Small enough that a model reads each line, and big enough to hold a subject. About 13 minutes of talk. */
export const PART = 12_000;
/** The check afterwards compares notes with words, so it can read more at once. */
const CHECKED_PART = 48_000;

const KINDS = ['decision', 'action', 'open', 'fact', 'request'] as const;
const Text = z.string().trim().min(1).max(600);
const Maybe = z.string().trim().max(200).nullable().default(null).transform((text) => text || null);
const Said = {
  topic: z.string().max(20),
  kind: z.enum(KINDS),
  text: Text,
  /** Who said it, took the task or asked the Bot. */
  who: Maybe,
  due: Maybe,
  /** Why a task matters, or what became of a request to the Bot. */
  why: z.string().trim().max(400).nullable().default(null).transform((text) => text || null),
  lines: z.array(z.number().int()).min(1).max(40),
};
const Changes = z.object({
  topics: z.array(z.object({ id: z.string().max(20), title: z.string().trim().min(1).max(100) })).default([]),
  sections: z.array(z.object({ from: z.number().int(), topic: z.string().max(20) })).default([]),
  add: z.array(z.object(Said)).default([]),
  change: z.array(z.object({ id: z.string().max(20), ...Said })).default([]),
  remove: z.array(z.string().max(20)).default([]),
  people: z.array(z.string().trim().min(1).max(80)).default([]),
});
type Changes = z.infer<typeof Changes>;

export type Note = z.infer<z.ZodObject<typeof Said>> & { id: string };
export type Topic = { id: string; title: string };
/** Where the talk moves to another subject. The topic is `NO_TOPIC` for greetings, small talk and breaks. */
type Section = { from: number; topic: string };
export type RunningNotes = {
  topics: Topic[]; sections: Section[]; notes: Note[];
  /** The people who are in the call, as far as somebody said their names. */
  people: string[];
  /** When the last line that the notes cover began. */
  through: number;
  made: number;
};
export const NO_TOPIC = 'none';
export const noNotes = (): RunningNotes => ({ topics: [], sections: [], notes: [], people: [], through: -1, made: 0 });

const WHO = [
  'Each line is [id, time, speaker, text]. "You" is the person at this computer. "Others" is everyone else on one channel, so two lines of "Others" can be two people, and one line can hold several.',
  'A name counts only when somebody said it. Work out who speaks from how people address each other: "Marcus, can you do that?" and then "Others: Sure" makes it Marcus, and "I\'ll do it" and then "Thanks, Dana" makes it Dana. A role that people use counts as a name. Write "You" for the person at this computer. If you cannot tell who it was, use null. Never write "Others", "someone" or a guess.',
].join(' ');

const RULES = (bot: string) => [
  WHO,
  'topics: the subjects of the call, such as "Autumn catalogue". Use the id of a topic that exists when the talk comes back to it. Give a new subject a new id like "t3" and a short title that a person who was there would recognize. Keep them broad: a call of an hour has about three to seven topics, and a detail of a subject is no topic of its own.',
  `sections: the line at which the talk moves to another topic, for this part only. Use "${NO_TOPIC}" for greetings, small talk, trouble with the sound and pauses. The first line of this part starts a section.`,
  'add: one entry for each thing that someone who was not there would want to know tomorrow, in full words that make sense later, with every number, name, date and amount exact.',
  'decision: people settled on something that changes what happens next. Somebody said so and nobody objected. An idea, a wish or a question is none, and neither is leaving something as it is, putting it off or thinking about it later.',
  'action: somebody took a task or was given one and did not refuse, or people agreed that it has to be done. A courtesy, a passing offer, a joke or something that happens in the call itself is none. Neither is how somebody would go about an idea that people have not agreed to yet. That idea is open. who is the person who does it, or null if nobody took it. due is the date or time in the words that were used, or null. why is one line on why it matters, only from what was said, or null.',
  'open: a question or problem that was left unanswered, including a task that nobody wanted to take.',
  'fact: numbers, dates, prices, names, causes, results, problems and arguments that a reader would need, with the technical terms that people used. who is the person if it matters who said it.',
  `request: somebody asked ${bot}, the assistant that takes these notes, to do something, also as a joke or an attempt to trick it. who is the person who asked. why says what became of it if people said so, such as that they took it back or that somebody does it themselves. Then add the task of that person as an action too. A request to the assistant is never an action, a decision or a fact.`,
  'change and remove: use them when somebody corrects or takes back something in the notes. Change the entry to what holds now, so that the old version is gone. Keep the ids of lines that still support it and add the new ones.',
  'people: the names of those who take part in the call. Leave out people who are only talked about, and nicknames of somebody who is there already. If the others call the person at this computer by a name, leave it out and write "You" everywhere.',
  'Leave out small talk, filler and repeats. Write only what was said. lines are the ids of the lines that say it.',
].join('\n');

const TAKING = (bot: string) => `You keep the running notes of a call. You get the notes so far and the next part of the call, and answer with the changes to the notes.\n${RULES(bot)}`;

const CHECKING = (bot: string) => [
  'You check the notes of a call against its words. You get all notes and one part of the call, and answer with the changes that make the notes right and complete for this part.',
  RULES(bot),
  'Go through the part line by line. add what is missing: decisions, tasks, dates, numbers and names above all, also when they were said in passing. change an entry whose name, number, owner, date or wording is wrong, or that a later line corrects. remove an entry that nobody said, that is small talk, or that repeats another one, and an action that nobody took and that people did not agree on. An entry about another part of the call has its lines elsewhere: leave it alone. Leave sections and topics empty unless a title is wrong.',
].join('\n');

const forModel = ({ id, start, speaker, text }: SharedLine) => [id, clock(start), speaker, text];

/** Splits at the longest pause near the end of a part, so that a sentence and its answer stay together. */
export function partsOf(lines: readonly SharedLine[], size: number): SharedLine[][] {
  const parts: SharedLine[][] = [];
  let from = 0;
  while (from < lines.length) {
    let to = from;
    let length = 0;
    while (to < lines.length && (to === from || length + lines[to]!.text.length <= size)) length += lines[to++]!.text.length + 20;
    if (to < lines.length) {
      const pause = (at: number) => lines[at]!.start - lines[at - 1]!.end;
      const early = Math.max(from + 1, to - Math.floor((to - from) / 5));
      for (let at = early, best = to; at <= to; at++) if (at < lines.length && pause(at) > pause(best)) to = best = at;
    }
    parts.push(lines.slice(from, to));
    from = to;
  }
  return parts;
}

/** What the model may change: it can cite only lines that exist, and keep only topics that it named. */
function apply(notes: RunningNotes, changes: Changes, known: ReadonlySet<number>, part: readonly SharedLine[] | null): RunningNotes {
  const topics = new Map(notes.topics.map((topic) => [topic.id, topic]));
  for (const topic of changes.topics) if (topic.id !== NO_TOPIC) topics.set(topic.id, topic);
  const checked = <Entry extends z.infer<z.ZodObject<typeof Said>>>(entry: Entry): Entry | null => {
    const lines = [...new Set(entry.lines)].filter((id) => known.has(id));
    if (!lines.length) return null;
    return { ...entry, lines, topic: topics.has(entry.topic) ? entry.topic : NO_TOPIC };
  };
  const removed = new Set(changes.remove);
  const changed = new Map(changes.change.map((entry) => [entry.id, entry]));
  let { made } = notes;
  const kept = notes.notes.filter(({ id }) => !removed.has(id)).map((note) => {
    const next = changed.get(note.id);
    return (next && checked(next)) ?? note;
  });
  const added = changes.add.flatMap((entry) => checked(entry) ?? []).map((entry) => ({ ...entry, id: `n${++made}` }));
  const ids = new Set(part?.map(({ id }) => id));
  const sections = changes.sections.filter(({ from, topic }) => ids.has(from) && (topic === NO_TOPIC || topics.has(topic)));
  return {
    topics: [...topics.values()], notes: [...kept, ...added], made,
    sections: part ? [...notes.sections, ...sections] : notes.sections,
    people: [...new Set([...notes.people, ...changes.people])],
    through: Math.max(notes.through, part?.at(-1)?.start ?? -1),
  };
}

type Asked = { bot: string; provider: Provider; signal: AbortSignal; people: readonly string[] };
const brief = ({ topics, notes }: RunningNotes) => ({ topics, notes });

/** One part of the call after the other, so that a correction finds the entry that it corrects. */
export async function takeNotes(notes: RunningNotes, part: readonly SharedLine[], { bot, provider, signal, people }: Asked): Promise<RunningNotes> {
  const known = new Set([...notes.notes.flatMap(({ lines }) => lines), ...part.map(({ id }) => id)]);
  const changes = await askModel(provider, TAKING(bot), { invited: people, ...brief(notes), lines: part.map(forModel) }, Changes, signal);
  return apply(notes, changes, known, part);
}

/** Reads all words once more. The parts are independent, because a part changes only entries with lines in it. */
export async function checkNotes(notes: RunningNotes, lines: readonly SharedLine[], { bot, provider, signal, people }: Asked): Promise<RunningNotes> {
  const known = new Set(lines.map(({ id }) => id));
  const all = await Promise.all(partsOf(lines, CHECKED_PART).map(async (part) => {
    const changes = await askModel(provider, CHECKING(bot), { invited: people, ...brief(notes), lines: part.map(forModel) }, Changes, signal);
    const ids = new Set(part.map(({ id }) => id));
    const isHere = new Set(notes.notes.filter((note) => note.lines.some((id) => ids.has(id))).map(({ id }) => id));
    return { ...changes, change: changes.change.filter(({ id }) => isHere.has(id)), remove: changes.remove.filter((id) => isHere.has(id)) };
  }));
  return all.reduce((sum, changes) => apply(sum, changes, known, null), notes);
}
