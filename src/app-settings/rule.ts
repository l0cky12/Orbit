import { z } from 'zod';
import type { PermissionStore } from '../permissions.js';
import { defineTool } from '../tools.js';

export const PROPOSE_RULE = 'propose_permission_rule';
const names = { askFirst: 'Ask first', neverAsk: 'Never ask', neverAllow: 'Never allow' };
const proposal = z.strictObject({ list: z.enum(['askFirst', 'neverAsk', 'neverAllow']), rule: z.string().trim().min(1).max(1000) });

// Only a direct request can open this card. Neither the tool nor its arguments can approve it.
export function requestedRule(request: string, input: unknown, previous?: string) {
  const { list, rule } = proposal.parse(input);
  const lead = request.replace(/^please\s+/i, '');
  const scope = (value: string) => value.toLowerCase().replace(/^(?:always ask|ask first|ask me|ask|never allow|always block|never ask|always allow|allow)\s+/, '').replace(/[.!?]$/, '');
  if (/^allow this from now on[.!]?$/i.test(lead)) return list === 'neverAsk' && !!previous && rule === previous.trim();
  if (scope(lead) !== scope(rule)) return false;
  if (list === 'askFirst') return /^(always ask|ask first|ask me before)\b/i.test(lead);
  if (list === 'neverAllow') return /^(never allow|always block)\b/i.test(lead);
  return /^(never ask|always allow|allow .+ from now on)\b/i.test(lead);
}

export const ruleTool = (store: PermissionStore) => defineTool({
  name: PROPOSE_RULE,
  description: 'Propose one exact permission rule only on a direct request such as always ask before restarting anything or allow this from now on. Copy the user wording exactly. For “allow this from now on”, copy the previous direct user request verbatim as the rule only if it names the precise action and destination. Ask a question if ambiguous. Only the user can save it by approving the card.',
  schema: proposal,
  access: 'needs_approval',
  approvalReason: 'adds a standing permission',
  card: 'always',
  userOnly: true,
  reasonFor: ({ list, rule }) => `Save “${rule}” under ${names[list]} in Permissions for all Bots? This affects future actions.`,
  run: async ({ list, rule }) => {
    const current = store.current;
    if (!current[list].includes(rule)) store.save({ ...current, [list]: [...current[list], rule] });
    return { status: 'ok', output: 'The user saved the rule.' };
  },
});
