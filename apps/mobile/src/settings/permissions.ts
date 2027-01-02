import { z } from 'zod';

const Rules = z.array(z.string()).default([]);
/** A save sends the whole answer back, so every field that this app does not know must stay in it. */
export const Permissions = z.looseObject({
  mode: z.enum(['auto', 'run']),
  askFirst: Rules,
  neverAsk: Rules,
  neverAllow: Rules,
  reviewer: z.looseObject({ provider: z.string(), model: z.string() }).nullish(),
  computer: z.string().optional(),
  groups: z.record(z.string(), z.string()).optional(),
  routeThroughComputer: z.boolean().optional(),
  routeActive: z.boolean().optional(),
  cloud: z.boolean().optional(),
});
export type Permissions = z.infer<typeof Permissions>;

export const RULE_LISTS = [
  { key: 'askFirst', title: 'Ask first', note: 'Wait for my approval.' },
  { key: 'neverAsk', title: 'Never ask', note: 'Pre-approve only what the rule covers.' },
  { key: 'neverAllow', title: 'Never allow', note: 'Block these actions.' },
] as const;
export type RuleList = (typeof RULE_LISTS)[number]['key'];

/** Changes one rule by its text, because its place can move while the editor is open. Null takes it away. */
export function withRule(rules: readonly string[], old: string | null, next: string | null): string[] {
  const text = next?.trim();
  const at = old === null ? -1 : rules.indexOf(old);
  const changed = at < 0 ? [...rules, ...(text ? [text] : [])] : rules.flatMap((rule, index) => (index === at ? (text ? [text] : []) : [rule]));
  return changed.filter((rule, index) => changed.indexOf(rule) === index);
}
