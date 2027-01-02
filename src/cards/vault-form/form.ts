import { z } from 'zod';
import { MIN_SECRET_LENGTH, Secrets } from '../../secrets.js';

export const VAULT_FORM_TOOL = 'request_secret_form';
const MAX_SAVED_FORM_BYTES = 4_079;
const SOUNDS_SECRET = /pass(word|phrase|code)|secret|token|credential|\b(api|access|private)[ _-]?key|\b(pin|otp|cvv|cvc)\b|(security|recovery|backup|verification|2fa)[ _-]?code/i;

const Field = z
  .strictObject({
    name: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/, 'must be lowercase letters, digits and underscores').describe('Such as api_key, username or password'),
    label: z.string().trim().min(1).max(60).describe('What the user reads above the field'),
    kind: z.enum(['secret', 'username', 'email', 'url', 'text']).default('secret').describe('secret is masked and kept out of the chat. Use it for every password, key, token and code.'),
    optional: z.boolean().default(false),
  })
  .refine(({ kind, name, label }) => kind === 'secret' || !SOUNDS_SECRET.test(`${name} ${label}`), 'must be of the kind secret');

export const VaultForm = z
  .strictObject({
    name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/, 'must be uppercase letters, digits and underscores').describe('The Vault entry, such as GITHUB_LOGIN or OPENAI_API_KEY'),
    title: z.string().trim().min(1).max(100).describe('Such as "Sign in to GitHub"'),
    reason: z.string().trim().max(300).default('').describe('Why you need it, in one sentence'),
    fields: z.array(Field).min(1).max(6),
    replace: z.boolean().default(false).describe('Set it only when the user wants a new value for an entry that is already saved'),
  })
  .refine(({ fields }) => fields.some(({ kind, optional }) => kind === 'secret' && !optional), 'needs a required field of the kind secret')
  .refine(({ fields }) => new Set(fields.map(({ name }) => name)).size === fields.length, 'has two fields with the same name');
export type VaultForm = z.infer<typeof VaultForm>;

const Saved = z.object({
  savedBy: z.object({ sessionId: z.string(), callId: z.string() }),
  fields: z
    .array(z.object({ name: z.string().regex(/^[A-Z][A-Z0-9_]{0,96}$/), value: z.string().min(1), secret: z.boolean() }))
    .min(1)
    .max(6)
    .refine((fields) => fields.some((field) => field.secret) && fields.every((field) => !field.secret || field.value.length >= MIN_SECRET_LENGTH))
    .refine((fields) => new Set(fields.map(({ name }) => name)).size === fields.length),
});
export type Saved = z.infer<typeof Saved>;
export const VaultEntry = Saved.extend({ replaced: Saved.extend({ updatedAt: z.iso.datetime().optional() }).optional() });
export type VaultEntry = z.infer<typeof VaultEntry>;

export class VaultFormProblem extends Error {
  readonly kind: 'missing' | 'closed' | 'invalid' | 'unavailable';
  constructor(kind: VaultFormProblem['kind'], message: string, options?: ErrorOptions) {
    super(message, options);
    this.kind = kind;
  }
}

export const secretName = ({ name, fields }: VaultForm, field: string): string => (fields.length === 1 ? name : `${name}_${field.toUpperCase()}`);

/* Redaction replaces a secret wherever it appears, also in the names and types of saved events, so a secret that is one of these words would make a conversation unreadable. */
const WORDS_IN_EVENTS = [
  'requested reversible audience authority ruleIndex destructive production conditional remove_one authorized_secret',
  'session_created segment_started turn_started review_started limit_reached revision authorized_secret ordinary assistant_message tool_call waiting_approval approval_decided tool_started tool_result request_rejected turn_ended call_ended call_task call_result call_report call_closed startedAt endedAt',
  'sessionId turnId callId created_at stopReason stopDetail contextTokens outputTokens selection provider instructions decision inputSchema scheduledFor memory context content',
  'userStarted assisted restrictedRead summaryCall failedCall estimated revision',
  'completed cancelled interrupted needs_approval rejected max_tokens end_turn tool_use unsupported tool_use_id is_error thinking redacted_thinking signature',
  'description properties additionalProperties required minLength maxLength maximum exclusiveMinimum propertyNames',
  'password username passphrase optional remember redacted',
  'run_command run_command_with_network',
].join(' ');

export function savedFrom(form: VaultForm, values: Record<string, string>, savedBy: Saved['savedBy'], toolNames: string[]): Saved {
  const invalid = (message: string) => new VaultFormProblem('invalid', message);
  const given = new Map(Object.entries(values));
  if ([...given.keys()].some((name) => !form.fields.some((field) => field.name === name))) throw invalid('The form has no such field.');
  const kept = [WORDS_IN_EVENTS, savedBy.sessionId, savedBy.callId, ...toolNames, JSON.stringify(form), ...form.fields.map(({ name }) => secretName(form, name))].join('\n');
  const fields = form.fields.flatMap(({ name, label, kind, optional }) => {
    const secret = kind === 'secret';
    const value = secret ? (given.get(name) ?? '') : (given.get(name) ?? '').trim();
    if (value === '' && optional) return [];
    if (value === '') throw invalid(`${label} is empty.`);
    if (/\p{Cc}/u.test(value)) throw invalid(`${label} must be one line.`);
    if (secret && value.length < MIN_SECRET_LENGTH) throw invalid(`${label} must have at least ${MIN_SECRET_LENGTH} characters, so that Skydocked can keep it out of the chat.`);
    if (secret && new Secrets({}, { [name]: value }).redact(kept) !== kept) throw invalid(`${label} is too common a word for Skydocked to keep out of the chat.`);
    return [{ name: secretName(form, name), value, secret }];
  });
  const saved = { savedBy, fields };
  if (Buffer.byteLength(JSON.stringify(saved)) > MAX_SAVED_FORM_BYTES) throw invalid('This is too long to save.');
  return saved;
}
