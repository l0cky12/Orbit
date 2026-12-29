import { WORKING_STYLE } from './memory.js';
import type { SessionState } from './session.js';

const QUOTED = /"([^"\n]+)"|“([^”\n]+)”/g;
const READ_FIRST = /^(?:please )?(?:read|open) \S+ and /i;
/* The request may use only these words around the file name and the two quotes. Any other word could ask for more. */
const WORDS = new Set('please in the file change replace update edit only just line text word phrase heading to with by from'.split(' '));
/** Skydocked adds this sentence for every Bot. More than that is the user's own. */
const ONLY_A_NAME = /^(?:The user calls you "(?:[^"\\]|\\.)*"\.)?$/;

/** The two quotes of a request that asks for one replacement in one file and for nothing else. */
function askedReplacement(request: string, path: string): { from: string; to: string } | undefined {
  const quotes = [...request.matchAll(QUOTED)].map((match) => match[1] ?? match[2] ?? '');
  const [from, to, ...others] = quotes;
  if (from === undefined || to === undefined || others.length > 0) return undefined;
  const around = request.replace(QUOTED, ' ').replace(READ_FIRST, (start) => (start.includes(` ${path} `) ? '' : start));
  const words = around.replaceAll(path, ' ').toLowerCase().split(/[\s,.:]+/).filter(Boolean);
  const names = around.split(path).length - 1 + (around === request.replace(QUOTED, ' ') ? 0 : 1);
  return names > 0 && words.every((word) => WORDS.has(word)) ? { from, to } : undefined;
}

/**
 * The confirmation of an edit that did exactly what the user quoted, so the model need not be asked for one.
 * The app writes it, because a model that writes it with the edit can claim work it has not done.
 */
export function quickEditReply({ turn, persona, memory }: SessionState): string | undefined {
  if (!turn?.request || turn.voiceCall || (turn.origin.kind !== 'chat' && turn.origin.kind !== 'task')) return undefined;
  if (!ONLY_A_NAME.test(persona?.instructions.trim() ?? '')) return undefined;
  if (memory?.includes(`\n${WORKING_STYLE}\n`) || memory?.includes('older facts did not fit')) return undefined;
  const edit = turn.calls.at(-1);
  if (edit?.tool !== 'write_file' || edit.status !== 'ok' || turn.calls.slice(0, -1).some(({ tool }) => tool !== 'read_file' && tool !== 'list_files')) return undefined;
  const { path, find, replace } = edit.input as { path: string; find?: string; replace?: string };
  const asked = askedReplacement(turn.request, path);
  if (!asked || find === undefined || find.split(asked.from).length !== 2 || find.replace(asked.from, () => asked.to) !== replace) return undefined;
  return `Changed “${asked.from}” to “${asked.to}” in ${path}.`;
}
