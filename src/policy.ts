import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { PermissionStore } from './permissions.js';
import { writePrivateJson } from './config.js';
import { VAULT_FORM_TOOL } from './cards/vault-form/form.js';
import type { SessionOrigin } from './events.js';
import type { Tool, ToolRegistry } from './tools.js';

export const Rule = z.enum(['allow', 'ask', 'deny']);
export type Rule = z.infer<typeof Rule>;
export const ToolName = z.string().regex(/^[A-Za-z0-9_-]{1,128}$/, 'must be a tool name');

export type ToolRules = { permissions?: PermissionStore; ruleFor(tool: string): Rule | null };
export const NO_RULES: ToolRules = { ruleFor: () => null };

const ALLOW_REFUSALS: Record<string, string> = {
  run_command_with_network:
    'Network commands can send workspace files. Auto-review asks before a command uses a saved secret.',
  browser_sign_in: 'Asks by default. The call uses a password that you saved.',
  [VAULT_FORM_TOOL]: 'Always asks. Only you can fill in the form.',
};

export const allowRefusal = (tool: string): string | null => ALLOW_REFUSALS[tool] ?? null;

const RulesFile = z.strictObject({ rules: z.record(ToolName, Rule) }).superRefine(({ rules }, context) => {
  for (const [tool, rule] of Object.entries(rules)) {
    const refusal = rule === 'allow' ? allowRefusal(tool) : null;
    if (refusal !== null) context.addIssue({ code: 'custom', path: ['rules', tool], message: `${tool} cannot be set to allow. ${refusal}` });
  }
});

export const ASKED_BY_RULE = 'your rule asks before this tool runs';
export const allowedByRule = (tool: string) => `Allowed without asking by your rule for ${tool}`;
export const deniedByRule = (tool: string) =>
  `Not run: the user set a rule that never runs ${tool}. Do not try to get the same effect another way. Tell the user, and they can change the rule in Settings.`;

/** The policy has already checked secret use and exceptions. */
export function approvalReason(rule: Rule | null, tool: Pick<Tool, 'access' | 'approvalReason'>): string | null {
  if (rule === 'allow') return null;
  if (tool.access === 'needs_approval') return tool.approvalReason;
  return rule === 'ask' ? ASKED_BY_RULE : null;
}

export type Gated = { tool: Tool | null; rule: Rule | null };

const EVENT_READS = new Set(['read_file', 'list_files', 'memory_recall', 'skill_list', 'skill_load', 'list_teammates', 'read_transcript', 'check_subagent', 'read_page', 'list_pages']);
const STARTED_BY_EVENT = 'an outside event started this run';

export function gateFor(origin: SessionOrigin, { tool, rule }: Gated, builtInName: string | undefined): Gated {
  if (origin.kind !== 'trigger') return { tool, rule };
  const canRead = tool?.access === 'safe' && builtInName !== undefined && EVENT_READS.has(builtInName);
  return {
    tool: !tool || canRead ? tool : { ...tool, access: 'needs_approval', approvalReason: [tool.approvalReason, STARTED_BY_EVENT].filter(Boolean).join('; ') },
    rule: rule === 'allow' ? null : rule,
  };
}

export class ToolPolicy implements ToolRules {
  readonly permissions: PermissionStore;
  readonly #path: string;
  #rules: ReadonlyMap<string, Rule>;

  constructor(home: string) {
    this.permissions = new PermissionStore(home);
    this.#path = join(home, 'tool-rules.json');
    this.#rules = new Map(existsSync(this.#path) ? Object.entries(this.#read()).filter(([, rule]) => rule === 'deny') : []);
  }

  ruleFor = (tool: string): Rule | null => this.#rules.get(tool) ?? null;
  entries = (): [string, Rule][] => [...this.#rules];

  set(tool: string, rule: Rule | null): boolean {
    const next = new Map(this.#rules);
    const had = next.delete(tool);
    if (rule !== null) next.set(tool, rule);
    const content = RulesFile.parse({ rules: Object.fromEntries(next) });
    writePrivateJson(this.#path, content);
    this.#rules = next;
    return had;
  }

  #read(): Record<string, Rule> {
    const parsed = RulesFile.safeParse(JSON.parse(readFileSync(this.#path, 'utf8')));
    if (!parsed.success) throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again:\n${z.prettifyError(parsed.error)}`);
    return parsed.data.rules;
  }
}

export type ToolRuleView = {
  name: string;
  description: string;
  available: boolean;
  readOnly?: boolean;
  default: 'allow' | 'ask';
  reason: string;
  rule: Rule | null;
  allowRefused: string | null;
};

const viewOf = (name: string, description: string, tool: Tool | null, rule: Rule | null): ToolRuleView => ({
  name,
  description,
  available: tool !== null,
  ...(tool?.readOnly !== undefined && { readOnly: tool.readOnly }),
  default: tool?.access === 'safe' || name === 'run_command_with_network' ? 'allow' : 'ask',
  reason: tool?.approvalReason ?? '',
  rule,
  allowRefused: allowRefusal(name),
});

export async function toolRules(tools: ToolRegistry, policy: ToolPolicy): Promise<ToolRuleView[]> {
  const offered = (await tools.specs()).map(({ name, description }) => viewOf(name, description, tools.find(name), policy.ruleFor(name)));
  const names = new Set(offered.map(({ name }) => name));
  const elsewhere = policy.entries().filter(([name]) => !names.has(name)).map(([name, rule]) => viewOf(name, '', tools.find(name), rule));
  return [...offered, ...elsewhere];
}
