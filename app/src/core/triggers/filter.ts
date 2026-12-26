import type { Condition, Op } from "./types";

/** The well-known fields, as agentd reads them: the first place that has a value. */
const FIELDS: Readonly<Record<string, readonly string[]>> = {
  sender: ["sender.login", "sender", "from"],
  repository: ["repository.full_name", "repository", "repo"],
  branch: ["branch", "pull_request.head.ref", "workflow_run.head_branch", "check_suite.head_branch", "ref"],
  status: ["status", "workflow_run.conclusion", "check_suite.conclusion", "state", "action"],
};

export const PATH = /^(?:type|sender|repository|branch|status|\$(?:\.[\w-]+|\[\d+\])+)$/;
export const REPOSITORY = /^[\w.-]{1,100}\/(?!\.{1,2}$)[\w.-]{1,100}$/;
export const SHORTCUT_PATHS = ["type", "sender", "repository", "branch", "status"] as const;
const MAX_TESTED_CHARS = 20_000;
const MAX_SHOWN_CHARS = 80;

export type Verdict = { readonly matched: true } | { readonly matched: false; readonly reason: string };

function at(payload: unknown, path: string): unknown {
  let value = payload;
  for (const key of path.match(/[\w-]+/g) ?? []) {
    if (typeof value !== "object" || value === null || !Object.hasOwn(value, key)) return undefined;
    value = Reflect.get(value, key);
  }
  return value;
}

const textsIn = (value: unknown): string[] =>
  [value].flat().flatMap((each) => (typeof each === "string" || typeof each === "number" || typeof each === "boolean" ? [String(each)] : []));

function textsAt(event: { readonly type: string; readonly payload: unknown }, path: string): string[] {
  if (path === "type") return [event.type];
  const places = FIELDS[path];
  if (!places) return textsIn(at(event.payload, path.slice(1)));
  const found = places.map((place) => textsIn(at(event.payload, place))).find((texts) => texts.length > 0) ?? [];
  return path === "branch" ? found.map((text) => text.replace(/^refs\/heads\//, "")) : found;
}

const same = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

const TESTS: Readonly<Record<Op, { holds(texts: readonly string[], value: string): boolean; words: string }>> = {
  is: { holds: (texts, value) => texts.some((text) => same(text, value)), words: "is not" },
  is_not: { holds: (texts, value) => !texts.some((text) => same(text, value)), words: "is" },
  contains: { holds: (texts, value) => texts.some((text) => text.toLowerCase().includes(value.toLowerCase())), words: "does not contain" },
  matches: { holds: (texts, value) => texts.some((text) => new RegExp(value).test(text.slice(0, MAX_TESTED_CHARS))), words: "does not match" },
};

const shown = (texts: readonly string[]) => {
  const text = texts.join(", ");
  return text.length > MAX_SHOWN_CHARS ? `${text.slice(0, MAX_SHOWN_CHARS)}…` : text;
};

/** The same answer that agentd gives, for the offline demo. Every condition must hold. */
export function evaluate(filter: readonly Condition[], event: { readonly type: string; readonly payload: unknown }): Verdict {
  for (const { path, op, value } of filter) {
    const texts = textsAt(event, path);
    if (TESTS[op].holds(texts, value)) continue;
    return { matched: false, reason: texts.length === 0 ? `the event has no ${path}` : `${path} ${TESTS[op].words} ${value}: ${shown(texts)}` };
  }
  return { matched: true };
}
