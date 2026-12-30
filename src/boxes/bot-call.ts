import { z } from 'zod';
import { BotKey } from './types.js';

/** The tools that act on the computer of a Bot. Every other tool stays with the agentd that holds the conversation. */
export const ComputerTool = z.enum([
  'read_file', 'list_files', 'write_file', 'run_command', 'run_command_with_network',
  'browser_open', 'browser_read', 'browser_click', 'browser_type', 'browser_sign_in', 'browser_screenshot',
]);
export type ComputerTool = z.infer<typeof ComputerTool>;
export const isComputerTool = (name: string): name is ComputerTool => ComputerTool.safeParse(name).success;

export const SentFile = z.string().regex(/^attachments\/[0-9a-f]{8}\/[^/\0]{1,255}$/).refine((path) => !path.endsWith('/..') && !path.endsWith('/.'));
export const MAX_SENT_FILE_BYTES = 50_000_000;
export const MAX_CALL_BYTES = 20_000_000;

/** One call that the user or a rule already allowed. `login` is there only for a sign-in, because a box has no vault. */
export const BotCall = z.strictObject({
  bot: BotKey,
  session: z.string().min(1).max(200),
  callId: z.string().min(1).max(200),
  tool: ComputerTool,
  input: z.unknown(),
  revision: z.string().max(200).optional(),
  login: z.strictObject({ username: z.string(), password: z.string() }).optional(),
});
export type BotCall = z.infer<typeof BotCall>;

export const BotAnswer = z.object({ status: z.enum(['ok', 'error']), output: z.string(), picture: z.object({ name: z.string(), data: z.base64() }).optional() });
export type BotAnswer = z.infer<typeof BotAnswer>;
export const FileVersion = z.object({ revision: z.string().optional() });
