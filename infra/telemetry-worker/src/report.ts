import * as z from 'zod';
import { RequestError } from './errors';

const TEN_YEARS_SECONDS = 315_360_000;

const Frame = z.strictObject({
  function: z.string().min(1).max(256),
  file: z.string().min(1).max(256).optional(),
  line: z.int().min(1).max(10_000_000).optional(),
});
export type Frame = z.infer<typeof Frame>;

const common = {
  opted_in: z.literal(true),
  install_id: z.uuidv4(),
  // Other prerelease and build labels are free text, so only Skydocked's own labels pass.
  app_version: z.string().regex(/^\d{1,4}\.\d{1,4}\.\d{1,4}(?:-(?:alpha|beta|rc)\.\d{1,3})?$/),
  os: z.enum(['linux', 'macos', 'windows']),
  arch: z.enum(['x86_64', 'aarch64']),
  uptime_seconds: z.int().min(0).max(TEN_YEARS_SECONDS),
};

const Report = z.discriminatedUnion('event', [
  z.strictObject({ event: z.literal('health'), ...common }),
  z.strictObject({ event: z.literal('crash'), ...common, error_class: z.string().min(1).max(256), stack: z.array(Frame).max(16) }),
]);
export type Report = z.infer<typeof Report>;

// The error names a field of the schema and never quotes the report.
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
