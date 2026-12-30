import { constants } from 'node:os';
import { z } from 'zod';
import words from './log-words.json' with { type: 'json' };

/*
 * What a log line can hold. The desktop shell reads the same word list and has the same rules in src-tauri/src/journal.rs,
 * and test/fixtures/log-cleaning.json holds both to the same answers.
 */

const TECHNICAL = new Set(words.technical);
/** Words of any sentence. In an error text they stay only beside a technical word, so that nothing is left of a private one. */
const EVERYDAY = new Set(words.everyday);
/** Parts of the names of models. In an error text they could be anything. */
const MODELS = new Set(words.models);
const CODES = new Set([...Object.keys(constants.errno), ...words.codes]);
const CODE = /^(?:ERR|SQLITE|RTM|CERT|DEPTH)_[A-Z0-9_]{1,48}$/;
/** A number says something only after one of these words. Elsewhere it can be a part of a phone number or a code. */
const BEFORE_NUMBER = new Set(['http', 'status', 'code', 'exit', 'errno', 'signal', 'answered']);
const BEFORE_UNIT = new Set(['ms', 'seconds', 'minutes', 'bytes', 'mb']);
const TEXT_LENGTH = 1_000;
const HIDDEN = '…';
/** An email address, a link, or the path of a file, up to the next space. Its parts can be words that Skydocked knows. */
const ADDRESS = /\S*(?:@|:\/\/|[/\\]\S*[/\\])\S*|(?<!\S)["'(]?[~/\\]\S+/g;
/** An id in a route. */
const RANDOM = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;

const isTechnical = (word: string) => CODES.has(word) || CODE.test(word) || word.toLowerCase().split('_').every((part) => TECHNICAL.has(part));
const isKnown = (word: string) => isTechnical(word) || EVERYDAY.has(word.toLowerCase());

/**
 * Keeps only technical words. An error can quote a message, a file or a person, and no pattern finds every name.
 * So a word stays only if Skydocked knows it, and `…` stands for all others. Cleaning a clean text changes nothing.
 */
export function cleanText(text: string): string {
  const words = text.slice(0, TEXT_LENGTH).replace(ADDRESS, ` ${HIDDEN} `).match(/[\p{L}\p{N}_]+|…/gu) ?? [];
  const isKept = (word: string, index: number): boolean => {
    if (/^\d{1,6}$/.test(word)) return (word.length <= 3 && BEFORE_NUMBER.has(words[index - 1]?.toLowerCase() ?? '')) || BEFORE_UNIT.has(words[index + 1]?.toLowerCase() ?? '');
    if (isTechnical(word)) return true;
    // Reaches over up to two other everyday words, as in "check the internet connection".
    return EVERYDAY.has(word.toLowerCase()) && [-1, 1].some((step) => {
      for (let at = index + step; Math.abs(at - index) <= 3; at += step) {
        const other = words[at];
        if (other === undefined) return false;
        if (isTechnical(other)) return true;
        if (!EVERYDAY.has(other.toLowerCase())) return false;
      }
      return false;
    });
  };
  const kept: string[] = [];
  for (const [index, word] of words.entries()) {
    if (isKept(word, index)) kept.push(word);
    else if (kept.at(-1) !== HIDDEN) kept.push(HIDDEN);
  }
  return kept.join(' ');
}

/** For a name such as `run_command` or `claude-opus-5-6`. A part that Skydocked does not know is hidden. */
export const cleanCode = (code: string): string =>
  /^-?\d{1,5}$/.test(code) || CODES.has(code) || CODE.test(code) ? code
    : /^\d+(?:\.\d+){3}/.test(code) ? HIDDEN : code.slice(0, 160).replace(RANDOM, HIDDEN).replace(/[\p{L}\p{N}]+/gu, (part) => (isKnown(part) || MODELS.has(part.toLowerCase()) || /^[a-z]?\d{1,3}[a-z]?$/.test(part) ? part : HIDDEN));

const ID = /^(?:[0-9a-f]{8,64}|[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12})$/;
const PLACE = /^[\w./-]{1,80}:\d{1,6}(?::\d{1,7})?$/;

const id = z.string().regex(ID);
const code = z.string().transform(cleanCode);
const text = z.string().transform(cleanText);
/** Where agentd listens on this computer. */
const ownAddress = z.string().regex(/^http:\/\/(?:127\.0\.0\.1|localhost|\[::1\]):\d{1,5}$/);
/** The names of classes, which are fixed in the code. */
const kindOfError = z.string().regex(/^[A-Za-z]\w{1,40}(?:\/[A-Za-z]\w{1,40}){0,4}$/);
const count = z.number().finite();
const flag = z.boolean();

/** Every field that a log line can have. Add one here, and in the shell if it writes it too. */
const FIELDS = {
  // Which attempt, and how far it got.
  attempt: id, step: code, outcome: code, ms: count, tries: count, retryMs: count,
  // Why something failed. `error` keeps technical words only, and `at` names lines of Skydocked itself.
  error: text, reason: text, type: kindOfError, code, status: count, signal: code, at: z.array(z.string().regex(PLACE)).max(4),
  // Random ids that Skydocked made.
  sessionId: id, turnId: id, jobId: id, routineId: id, subagentId: id,
  // What it was about, in the words of Skydocked.
  provider: code, model: code, tool: code, server: code, service: code, channel: code, kind: code, method: code, route: code, engine: code, mode: code, version: code,
  url: ownAddress, homeUrl: ownAddress,
  // How much.
  count, tokens: count, bytes: count, tools: count, moved: count, left: count, asked: count, answered: count, attempts: count, repeated: count, lost: count,
  // What was so.
  signedIn: flag, replies: flag, useModel: flag, works: flag, worked: flag, enabled: flag, configured: flag, online: flag, debug: flag, chat: flag, captions: flag,
  // What a page of Google Meet has.
  host: code, fields: count, messages: count, frames: count, controls: count, width: count, people: count, isNamed: flag, hasChatButton: flag, buttons: count, hasNameField: flag, hasJoinButton: flag,
} as const;
export type LogFields = { readonly [Name in keyof typeof FIELDS]?: z.input<(typeof FIELDS)[Name]> | undefined };
export type CleanFields = { [Name in keyof typeof FIELDS]?: z.output<(typeof FIELDS)[Name]> };

/** Leaves out what no line may hold, and says how many fields that were. */
export function cleanFields(fields: Record<string, unknown>): { clean: CleanFields; refused: number } {
  const clean: Record<string, unknown> = {};
  let refused = 0;
  for (const [name, value] of Object.entries(fields)) {
    if (value === undefined) continue;
    const field = Object.hasOwn(FIELDS, name) ? FIELDS[name as keyof typeof FIELDS].safeParse(value) : undefined;
    if (field?.success) clean[name] = field.data;
    else refused++;
  }
  return { clean, refused };
}

const ErrorLike = z.object({ code: z.union([z.string(), z.number()]).optional().catch(undefined), status: z.number().optional().catch(undefined) });

/** `file:///…/dist/meet/tab.js:57:11` becomes `meet/tab.js:57`. Lines of packages and of Node.js say little. */
function placesIn(stack: string): string[] {
  return stack.split('\n').flatMap((line) => {
    // The last such folder is the one of Skydocked. Those above it are folders of the user.
    const [, file, number] = line.includes('node_modules') ? [] : (/.*[/\\](?:dist|src)[/\\]([\w./\\-]+\.[jt]s):(\d+)/.exec(line) ?? []);
    return file && number ? [`${file.replaceAll('\\', '/')}:${number}`] : [];
  }).slice(0, 4);
}

/** The error and what caused it. `fetch failed` or a friendly message alone does not say what failed. */
function chainOf(error: Error): Error[] {
  const chain = [error];
  for (let { cause } = error; cause instanceof Error && chain.length < 5; { cause } = cause) chain.push(cause);
  return chain;
}

/** What a log line says about an error. */
export function describeError(error: unknown): LogFields {
  if (!(error instanceof Error)) return { error: String(error) };
  const chain = chainOf(error);
  const details = chain.map((each) => ErrorLike.safeParse(each).data);
  const types = [...new Set(chain.map(({ constructor }) => constructor.name).filter((name) => name !== 'Error'))];
  const code = details.findLast((each) => each?.code !== undefined)?.code;
  const at = placesIn(chain.at(-1)?.stack ?? '');
  return {
    error: [...new Set(chain.map(({ message }) => message))].join(' < '),
    type: types.length > 0 ? types.join('/') : undefined,
    code: code === undefined ? undefined : String(code),
    status: details.findLast((each) => each?.status !== undefined)?.status,
    ...(at.length > 0 && { at }),
  };
}
