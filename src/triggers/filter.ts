import { createContext, Script } from 'node:vm';
import { z } from 'zod';
import type { TriggerEvent } from './event.js';

/** Where each source keeps a well-known field. The pollers keep it under the name of the field, and GitHub's own webhooks use the other places. */
const FIELDS = {
  sender: ['sender.login', 'sender', 'from'],
  repository: ['repository.full_name', 'repository', 'repo'],
  branch: ['branch', 'pull_request.head.ref', 'workflow_run.head_branch', 'check_suite.head_branch', 'ref'],
  status: ['status', 'workflow_run.conclusion', 'check_suite.conclusion', 'state', 'action'],
};
type Field = keyof typeof FIELDS;

const PATH = /^(?:type|sender|repository|branch|status|\$(?:\.[\w-]+|\[\d+\])+)$/;
const REGEX_LIMIT_MS = 250;
const MAX_TESTED_CHARS = 20_000;
const MAX_SHOWN_CHARS = 80;

const Condition = z
  .strictObject({
    path: z.string().max(300).regex(PATH, 'must be type, sender, repository, branch, status, or a JSON path such as $.data.items[0].name'),
    op: z.enum(['is', 'is_not', 'contains', 'matches']),
    value: z.string().min(1).max(500),
  })
  .superRefine(({ op, value }, context) => {
    if (op !== 'matches') return;
    try {
      new RegExp(value);
    } catch {
      context.addIssue({ code: 'custom', path: ['value'], message: 'is not a valid regular expression' });
    }
  });
export type Condition = z.infer<typeof Condition>;
export const Filter = z.array(Condition).max(20);
export type Filter = z.infer<typeof Filter>;

export type Verdict = { matched: true } | { matched: false; reason: string };

const isField = (path: string): path is Field => Object.hasOwn(FIELDS, path);

function at(payload: unknown, path: string): unknown {
  let value = payload;
  for (const key of path.match(/[\w-]+/g) ?? []) {
    if (typeof value !== 'object' || value === null || !Object.hasOwn(value, key)) return undefined;
    value = (value as Record<string, unknown>)[key];
  }
  return value;
}

const textsIn = (value: unknown): string[] =>
  [value].flat().flatMap((each) => (['string', 'number', 'boolean'].includes(typeof each) ? [String(each)] : []));

function textsAt({ type, payload }: Pick<TriggerEvent, 'type' | 'payload'>, path: string): string[] {
  if (path === 'type') return [type];
  if (!isField(path)) return textsIn(at(payload, path.slice(1)));
  const found = FIELDS[path].map((place) => textsIn(at(payload, place))).find((texts) => texts.length > 0) ?? [];
  return path === 'branch' ? found.map((text) => text.replace(/^refs\/heads\//, '')) : found;
}

const sandbox = createContext(Object.create(null) as { pattern: string; texts: string[] });
const test = new Script('texts.some((text) => new RegExp(pattern).test(text))');

/** Other people choose the text, so a pattern that backtracks forever must not stop the daemon. Only `vm` can interrupt one. */
function matchesPattern(pattern: string, texts: string[], endsAt: number): boolean {
  Object.assign(sandbox, { pattern, texts: texts.map((text) => text.slice(0, MAX_TESTED_CHARS)) });
  return test.runInContext(sandbox, { timeout: Math.max(1, Math.ceil(endsAt - performance.now())) }) as boolean;
}

const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

const TESTS: Record<Condition['op'], { holds(texts: string[], value: string, endsAt: number): boolean; words: string }> = {
  is: { holds: (texts, value) => texts.some((text) => same(text, value)), words: 'is not' },
  is_not: { holds: (texts, value) => !texts.some((text) => same(text, value)), words: 'is' },
  contains: { holds: (texts, value) => texts.some((text) => text.toLowerCase().includes(value.toLowerCase())), words: 'does not contain' },
  matches: { holds: (texts, value, endsAt) => matchesPattern(value, texts, endsAt), words: 'does not match' },
};

const shown = (texts: string[]) => {
  const text = texts.join(', ');
  return text.length > MAX_SHOWN_CHARS ? `${text.slice(0, MAX_SHOWN_CHARS)}…` : text;
};

/** Every condition must hold. Runs on this computer and asks no model. */
export function evaluate(filter: Filter, event: Pick<TriggerEvent, 'type' | 'payload'>): Verdict {
  const endsAt = performance.now() + REGEX_LIMIT_MS;
  for (const { path, op, value } of filter) {
    const texts = textsAt(event, path);
    try {
      if (TESTS[op].holds(texts, value, endsAt)) continue;
    } catch {
      return { matched: false, reason: `${path}: the pattern ${value} took too long` };
    }
    return { matched: false, reason: texts.length === 0 ? `the event has no ${path}` : `${path} ${TESTS[op].words} ${value}: ${shown(texts)}` };
  }
  return { matched: true };
}
