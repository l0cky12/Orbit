import type { Entry } from '../state/transcript';
import { oneLine } from '../lib/calls';

/** Who wrote a turn when it was not the user. Read leniently: a newer daemon may add kinds, and none of them is the user. */
export type Source = { kind: 'teammate'; name: string } | { kind: 'subagent'; title: string; status: string } | { kind: 'other' };

const text = (value: unknown, fallback: string): string => (typeof value === 'string' && value.trim() !== '' ? value : fallback);

export function sourceOf(from: unknown): Source | undefined {
  if (from === null || from === undefined) return undefined;
  if (typeof from !== 'object') return { kind: 'other' };
  const kind: unknown = Reflect.get(from, 'kind');
  if (kind === 'teammate') return { kind, name: text(Reflect.get(from, 'name'), 'A teammate') };
  if (kind === 'subagent') return { kind, title: text(Reflect.get(from, 'title'), 'a task'), status: text(Reflect.get(from, 'status'), 'finished') };
  return { kind: 'other' };
}

const ENDED: Record<string, string> = { completed: 'finished', failed: 'failed', stopped: 'stopped' };

/** The line that stands for a worker's report in a chat, which the user did not write. */
export const workerLine = ({ title, status }: Extract<Source, { kind: 'subagent' }>): string => `Worker ${ENDED[status] ?? status}: ${oneLine(title)}`;

export function entryFor(from: Source, id: string, words: string, at: number): Entry {
  if (from.kind === 'subagent') return { kind: 'note', id, text: workerLine(from), tone: 'quiet' };
  return { kind: 'teammate', id, name: from.kind === 'teammate' ? from.name : 'Another source', text: words, at };
}
