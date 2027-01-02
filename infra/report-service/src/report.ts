import * as z from 'zod';
import { hasHiddenCharacters, isEmail, LONGEST_LOG, PLAIN_NAME, PROVIDER, VERSION } from '../../../app/src/core/bug-report';
import { RequestError } from './errors';

const Name = z.string().regex(PLAIN_NAME);
const Diagnostics = z.strictObject({
  version: z.string().regex(VERSION).optional(),
  package: z.enum(['appimage', 'arch', 'deb', 'windows', 'other']).optional(),
  platform: z.enum(['linux', 'darwin', 'win32']).optional(),
  system: Name.optional(),
  desktop: Name.optional(),
  session: z.enum(['wayland', 'x11']).optional(),
  home: z.boolean().optional(),
  provider: z.string().regex(PROVIDER).optional(),
  daemon: z.enum(['running', 'stopped', 'unknown']).optional(),
  config: z.enum(['readable', 'missing', 'invalid']).optional(),
  sandbox: z.enum(['works', 'fails']).optional(),
});

const Words = z
  .string()
  .transform((text) => text.replace(/\r\n?/g, '\n').trim())
  .pipe(z.string().min(1).max(4000).refine((text) => !hasHiddenCharacters(text)));

const Report = z.strictObject({
  id: z.uuidv4().transform((id) => id.toLowerCase()),
  description: Words,
  steps: Words.optional(),
  email: z.string().refine(isEmail).optional(),
  log: z.string().min(1).max(LONGEST_LOG).optional(),
  diagnostics: Diagnostics.optional(),
});
export type Report = z.infer<typeof Report>;

function errorCode(issue: z.core.$ZodIssue | undefined): string {
  if (issue?.code === 'unrecognized_keys') return 'unknown_field';
  const field = issue?.path[0];
  return field === undefined ? 'invalid_report' : `invalid_${String(field)}`;
}

export function parseReport(body: unknown): Report {
  const result = Report.safeParse(body);
  if (!result.success) throw new RequestError(400, errorCode(result.error.issues[0]));
  return result.data;
}

export async function payloadHash({ description, steps, email, log, diagnostics }: Report): Promise<string> {
  const canonical = JSON.stringify([description, steps, email, log, Object.entries(diagnostics ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
