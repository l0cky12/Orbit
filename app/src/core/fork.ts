/** The longest name that the dialogs for a Bot accept. */
const LONGEST_NAME = 40;
const HALF_CHARACTER = /[\uD800-\uDBFF]$/;

/** The name of a fork: the name it came from, and a mark that no other Bot with that name has. */
export function forkName(name: string, taken: readonly string[]): string {
  const base = name.replace(/ \(fork(?: \d+)?\)$/, "");
  for (let count = 1; ; count++) {
    const mark = count === 1 ? " (fork)" : ` (fork ${count})`;
    const next = base.slice(0, LONGEST_NAME - mark.length).replace(HALF_CHARACTER, "").trimEnd() + mark;
    if (!taken.includes(next)) return next;
  }
}
