import { z } from 'zod';

export const CLI_KINDS = ['claude-cli', 'codex-cli', 'grok-cli', 'opencode-cli'] as const;
export type CliKind = (typeof CLI_KINDS)[number];

export const EFFORTS = ['low', 'medium', 'high', 'extra_high', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export type NativeEffort = Exclude<Effort, 'extra_high'> | 'xhigh';

export const nativeEffort = (effort: Effort): NativeEffort => (effort === 'extra_high' ? 'xhigh' : effort);
export const publicEffort = (native: string | null | undefined): Effort | undefined => EFFORTS.find((effort) => nativeEffort(effort) === native);
export const publicEfforts = (natives: string[]): Effort[] => EFFORTS.filter((effort) => natives.includes(nativeEffort(effort)));

export type ListedModel = { rates?: { input: number; output: number }; id: string; name: string; efforts: Effort[]; defaultEffort: Effort | null };
export const ModelName = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][\w.:/@[\]-]*$/, 'must be a model name that starts with a letter or a digit');

export const PlanName = z.string().trim().regex(/^[\w .+-]{1,60}$/);
export const AccountId = z.union([z.literal('primary'), z.uuid()]);
export type Selection = { provider: string; account?: string | undefined; model?: string | undefined; effort?: Effort | undefined };
export const selectionSchema = (isKnown: (kind: string) => boolean): z.ZodType<Selection> =>
  z.strictObject({ provider: z.string().refine(isKnown, 'is not a provider that agentd knows'), account: AccountId.optional(), model: ModelName.optional(), effort: z.enum(EFFORTS).optional() });
