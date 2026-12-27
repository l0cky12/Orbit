import * as z from 'zod';
import { hasHiddenCharacters } from '../../../app/src/core/bug-report';
import { RequestError } from './errors';

const VERSION = /^\d{1,5}\.\d{1,5}\.\d{1,5}$/;

const Diagnostics = z.strictObject({
  version: z.string().regex(VERSION).optional(),
  node: z.string().regex(VERSION).optional(),
  platform: z.enum(['linux', 'darwin', 'win32']).optional(),
  arch: z.enum(['x64', 'arm64', 'ia32', 'arm']).optional(),
  daemon: z.enum(['running', 'stopped', 'unknown']).optional(),
  config: z.enum(['readable', 'missing', 'invalid']).optional(),
  sandbox: z.boolean().optional(),
  errors: z.int().min(0).max(100).optional(),
});

const Report = z.strictObject({
  id: z.uuidv4().transform((id) => id.toLowerCase()),
  description: z
    .string()
    .transform((text) => text.replace(/\r\n?/g, '\n').trim())
    .pipe(z.string().min(1).max(4000).refine((text) => !hasHiddenCharacters(text))),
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

export async function payloadHash({ description, diagnostics }: Report): Promise<string> {
  const canonical = JSON.stringify([description, Object.entries(diagnostics ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))]);
  const digest = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonical));
  return Array.from(new Uint8Array(digest), (byte) => byte.toString(16).padStart(2, '0')).join('');
}
