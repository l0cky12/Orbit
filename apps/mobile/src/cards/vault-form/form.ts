import { z } from 'zod';
import type { AgentEvent } from '../../api/schema';
import { oneLine } from '../../lib/calls';

const TOOL = 'request_secret_form';
const shown = z.string().transform(oneLine);

const VaultField = z.object({
  name: z.string(),
  label: shown,
  kind: z.enum(['secret', 'username', 'email', 'url', 'text']).default('secret'),
  optional: z.boolean().default(false),
});
export type VaultField = z.infer<typeof VaultField>;

export const VaultForm = z.object({ name: shown, title: shown, reason: shown.default(''), fields: z.array(VaultField).min(1), replace: z.boolean().default(false) });
export type VaultForm = z.infer<typeof VaultForm>;

export const vaultFormOf = (tool: string, input: unknown): VaultForm | null => (tool === TOOL ? (VaultForm.safeParse(input).data ?? null) : null);

export const isFilledIn = ({ fields }: VaultForm, values: Readonly<Record<string, string>>): boolean => fields.every(({ name, optional }) => optional || Boolean(values[name]));

export type VaultRequest = { readonly sessionId: string; readonly form: VaultForm };

export function vaultRequestIn({ access, sessionId, tool, input }: Extract<AgentEvent, { kind: 'tool_call' }>): VaultRequest | null {
  const form = vaultFormOf(tool, input);
  return form && sessionId !== undefined && access === 'needs_approval' ? { sessionId, form } : null;
}
