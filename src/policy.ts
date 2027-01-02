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

export type ToolRules = { permissions?: PermissionStore; ruleFor(tool: string, current?: Tool | null): Rule | null };
export const NO_RULES: ToolRules = { ruleFor: () => null };

const ALLOW_REFUSALS: Record<string, string> = {
  run_command_with_network:
    'Network commands can send workspace files. Auto-review asks before a command uses a saved secret.',
  browser_sign_in: 'Asks by default. The call uses a password that you saved.',
  [VAULT_FORM_TOOL]: 'Always asks. Only you can fill in the form.',
};

export const allowRefusal = (tool: string): string | null => ALLOW_REFUSALS[tool] ?? null;

const AppTool = ToolName.regex(/^mcp__[A-Za-z0-9-]+__[A-Za-z0-9_-]+$/);
export const AppToolChange = z.strictObject({
  actions: z.array(z.strictObject({ name: AppTool, readOnly: z.boolean(), previous: Rule.nullable() })).min(1),
  rule: z.enum(['allow', 'deny']).nullable(),
});
// Older files may contain obsolete allow rules. Never revive them on upgrade.
const RulesFile = z.strictObject({ rules: z.record(ToolName, Rule), appAllows: z.record(AppTool, z.enum(['read', 'write'])).default({}) });

export const ASKED_BY_RULE = 'your rule asks before this tool runs';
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
  #denied: Set<string>;
  #allowed: Map<string, boolean>;

  constructor(home: string) {
    this.permissions = new PermissionStore(home);
    this.#path = join(home, 'tool-rules.json');
    const { rules, appAllows } = existsSync(this.#path) ? this.#read() : { rules: {}, appAllows: {} };
    this.#denied = new Set(Object.entries(rules).filter(([, value]) => value === 'deny').map(([name]) => name));
    this.#allowed = new Map(Object.entries(appAllows).map(([name, kind]) => [name, kind === 'read']));
    for (const name of this.#denied) this.#allowed.delete(name);
  }

  ruleFor(tool: string, current?: Tool | null): Rule | null {
    if (this.#denied.has(tool)) return 'deny';
    // Only a listed action of the same access class can use a saved grant.
    if (current?.hints && this.#allowed.get(tool) === current.readOnly && current.readOnly !== undefined) return 'allow';
    return null;
  }

  entries(): [string, Rule][] {
    return [...Array.from(this.#denied, (name): [string, Rule] => [name, 'deny']),
      ...Array.from(this.#allowed.keys(), (name): [string, Rule] => [name, 'allow'])];
  }

  set(tool: string, rule: 'deny' | null): boolean {
    const had = this.#denied.has(tool) || this.#allowed.has(tool);
    this.setMany([{ name: tool, readOnly: false }], rule);
    return had;
  }

  clearAppAllows(server: string, keep?: ReadonlyMap<string, boolean>) {
    const actions = [...this.#allowed].filter(([name, readOnly]) => name.startsWith(`mcp__${server}__`) && keep?.get(name) !== readOnly);
    if (actions.length) this.setMany(actions.map(([name, readOnly]) => ({ name, readOnly })), null);
  }

  setMany(actions: { name: string; readOnly: boolean }[], rule: 'allow' | 'deny' | null) {
    const denied = new Set(this.#denied);
    const allowed = new Map(this.#allowed);
    for (const { name, readOnly } of actions) {
      denied.delete(name);
      allowed.delete(name);
      if (rule === 'deny') denied.add(name);
      if (rule === 'allow') allowed.set(name, readOnly);
    }
    const content = RulesFile.parse({
      rules: Object.fromEntries(Array.from(denied, name => [name, 'deny'])),
      appAllows: Object.fromEntries(Array.from(allowed, ([name, readOnly]) => [name, readOnly ? 'read' : 'write'])),
    });
    writePrivateJson(this.#path, content);
    this.#denied = denied;
    this.#allowed = allowed;
  }

  #read() {
    const parsed = RulesFile.safeParse(JSON.parse(readFileSync(this.#path, 'utf8')));
    if (!parsed.success) throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again:\n${z.prettifyError(parsed.error)}`);
    return parsed.data;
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
  default: tool?.access === 'safe' && !name.startsWith('mcp__') ? 'allow' : 'ask',
  reason: tool?.approvalReason ?? '',
  rule,
  allowRefused: allowRefusal(name),
});

export async function toolRules(tools: ToolRegistry, policy: ToolPolicy): Promise<ToolRuleView[]> {
  const names = new Map((await tools.specs()).map(({ name, description }) => [name, description]));
  const offered = Array.from(names, ([name, description]) => {
    const tool = tools.find(name);
    return viewOf(name, description, tool, tools.ruleFor(name, tool));
  });
  const elsewhere = policy.entries().filter(([name]) => !names.has(name)).map(([name, rule]) => viewOf(name, '', null, rule));
  return [...offered, ...elsewhere];
}
