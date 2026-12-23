import { z } from 'zod';

export const CLI_KINDS = ['claude-cli', 'codex-cli'] as const;
export type CliKind = (typeof CLI_KINDS)[number];

export const EFFORTS = ['low', 'medium', 'high', 'extra_high', 'max'] as const;
export type Effort = (typeof EFFORTS)[number];
export type NativeEffort = Exclude<Effort, 'extra_high'> | 'xhigh';

export const nativeEffort = (effort: Effort): NativeEffort => (effort === 'extra_high' ? 'xhigh' : effort);
export const publicEffort = (native: string | null | undefined): Effort | undefined => EFFORTS.find((effort) => nativeEffort(effort) === native);

export const ModelName = z
  .string()
  .max(200)
  .regex(/^[A-Za-z0-9][\w.:/@[\]-]*$/, 'must be a model name that starts with a letter or a digit');

export type Selection = { provider: string; model?: string | undefined; effort?: Effort | undefined };
export const selectionSchema = (kinds: string[]): z.ZodType<Selection> =>
  z.strictObject({ provider: z.enum(kinds), model: ModelName.optional(), effort: z.enum(EFFORTS).optional() });
