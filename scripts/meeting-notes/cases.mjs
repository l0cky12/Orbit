import { readdirSync, readFileSync } from 'node:fs';
import { load as loadAmi } from './ami.mjs';

const folder = new URL('made-up/', import.meta.url);
const WORDS_PER_SECOND = 2.5;
const LINE = /^(?:(\d+):)?(\d+):(\d\d) (You|Others)(?:\/(\w+))?: (.+)$/;

/**
 * A line of a made-up meeting is "0:35 Others/Marcus: Agreed." The recorder hears only You and Others, so the name after
 * the slash is part of the answer key and never reaches the notes.
 */
function transcript(name) {
  const lines = readFileSync(new URL(`${name}.txt`, folder), 'utf8').split('\n').filter(Boolean).map((line) => {
    const [, hours = 0, minutes, seconds, speaker, person = null, text] = LINE.exec(line) ?? [];
    if (!text) throw new Error(`${name}: cannot read "${line}"`);
    const start = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds);
    return { speaker, person, text, start, end: start + text.split(' ').length / WORDS_PER_SECOND };
  });
  return lines.map((line, index) => ({ id: index + 1, ...line, end: Math.min(line.end, lines[index + 1]?.start ?? Infinity) }));
}

export const madeUp = readdirSync(folder).filter((name) => name.endsWith('.json')).map((name) => name.slice(0, -5));

export function load(id) {
  if (!madeUp.includes(id)) return loadAmi(id);
  const { topics, ...key } = JSON.parse(readFileSync(new URL(`${id}.json`, folder), 'utf8'));
  const minutes = (spans) => spans.reduce((sum, [from, to]) => sum + to - from, 0) / 60;
  return { id, bot: 'Pip', startedAt: '2027-01-05T15:00:00.000Z', captions: transcript(id), key: { ...key, topics: topics.map((topic) => ({ ...topic, minutes: minutes(topic.spans) })) } };
}
