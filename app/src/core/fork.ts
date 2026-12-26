import { BOT_NAME_LIMIT } from "./types";

const HALF_CHARACTER = /[\uD800-\uDBFF]$/;

/** The name of a fork: the name it came from, and a mark that no other Bot with that name has. */
export function forkName(name: string, taken: readonly string[]): string {
  const base = name.replace(/ \(fork(?: \d+)?\)$/, "");
  for (let count = 1; ; count++) {
    const mark = count === 1 ? " (fork)" : ` (fork ${count})`;
    const next = base.slice(0, BOT_NAME_LIMIT - mark.length).replace(HALF_CHARACTER, "").trimEnd() + mark;
    if (!taken.includes(next)) return next;
  }
}
