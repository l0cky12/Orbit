/** One line of a Bot's instructions. `gap` holds the blank lines above it, so text written elsewhere keeps its shape. */
export interface Rule {
  readonly id: number;
  readonly gap: string;
  readonly text: string;
}

export function rulesOf(instructions: string): Rule[] {
  const rules: Rule[] = [];
  let gap = "";
  for (const text of instructions.split(/\r?\n/)) {
    if (text.trim()) {
      rules.push({ id: rules.length, gap, text });
      gap = "";
    } else gap += `${text}\n`;
  }
  return rules;
}

const longer = (one: string, other: string) => (one.length > other.length ? one : other);

/** An empty rule is not saved, but the blank lines above it still part its neighbors. */
export function instructionsOf(rules: readonly Rule[]): string {
  const lines: string[] = [];
  let above = "";
  for (const { gap, text } of rules) {
    above = longer(above, gap);
    if (!text.trim()) continue;
    lines.push(above + text);
    above = "";
  }
  return lines.join("\n").trim();
}

/** How long this rule can get before the instructions go over the limit. */
export const roomFor = (rules: readonly Rule[], id: number, limit: number) =>
  Math.max(0, limit + 1 - instructionsOf(rules.map((rule) => (rule.id === id ? { ...rule, text: "x" } : rule))).length);

const nextId = (rules: readonly Rule[]) => Math.max(-1, ...rules.map(({ id }) => id)) + 1;

export const addRule = (rules: readonly Rule[]): Rule[] => [...rules, { id: nextId(rules), gap: "", text: "" }];

/** A line break, typed or pasted, starts another rule. */
export function editRule(rules: readonly Rule[], id: number, value: string): Rule[] {
  const [first = "", ...lines] = value.split(/\r?\n/);
  const added: Rule[] = [];
  let gap = "";
  for (const [index, text] of lines.entries()) {
    if (text.trim() || index === lines.length - 1) {
      added.push({ id: nextId(rules) + added.length, gap, text });
      gap = "";
    } else gap += `${text}\n`;
  }
  return rules.flatMap((rule) => (rule.id === id ? [{ ...rule, text: first }, ...added] : [rule]));
}

export function removeRule(rules: readonly Rule[], id: number): Rule[] {
  const at = rules.findIndex((rule) => rule.id === id);
  const gap = rules[at]?.gap ?? "";
  return rules.flatMap((rule, index) => (index === at ? [] : index === at + 1 ? [{ ...rule, gap: longer(gap, rule.gap) }] : [rule]));
}
