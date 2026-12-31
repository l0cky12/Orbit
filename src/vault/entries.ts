import { z } from 'zod';
import { VaultEntry } from '../cards/vault-form/form.js';
import { MIN_SECRET_LENGTH } from '../secrets.js';
import { VaultProblem } from './problem.js';
import { ProviderId } from './providers.js';
import { Totp, TotpText } from './totp.js';

const line = (max: number) => z.string().trim().max(max, `must have at most ${max} characters`).regex(/^\P{Cc}*$/u, 'must be one line');
const needed = (max: number) => line(max).min(1, 'must not be empty');
const secret = (max: number) => z.string().min(1, 'must not be empty').max(max, `must have at most ${max} characters`);

const Address = z.strictObject({
  street: line(200).default(''),
  street2: line(200).default(''),
  city: line(100).default(''),
  region: line(100).default(''),
  postalCode: line(20).default(''),
  country: line(100).default(''),
});

function passesLuhn(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, digit, index) => {
    const value = Number(digit) * (index % 2 === 1 ? 2 : 1);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0;
}

const CardNumber = z
  .string()
  .transform((text) => text.replace(/[\s-]/g, ''))
  .refine((digits) => /^\d{12,19}$/.test(digits) && passesLuhn(digits), 'is not a card number. Check the digits');
const Expiry = z.string().trim().regex(/^(0[1-9]|1[0-2])\/\d{2}$/, 'must look like 08/29');

const ApiKeyFields = z.strictObject({
  category: z.literal('api_key'),
  name: z.string().trim().regex(/^[A-Za-z0-9_]{1,100}$/, 'must have only letters, digits and underscores'),
  value: secret(60_000),
  provider: ProviderId.nullable().default(null),
});
const LoginFields = z.strictObject({
  category: z.literal('login'),
  title: needed(200),
  url: line(2_000).default(''),
  username: line(500).default(''),
  password: secret(2_000),
  totp: Totp.nullable().default(null),
});
const ContactFields = z.strictObject({
  category: z.literal('contact'),
  fullName: needed(200),
  email: line(320).default(''),
  phone: line(50).default(''),
  shipping: Address.nullable().default(null),
  billing: Address.nullable().default(null),
});
const CardFields = z.strictObject({ category: z.literal('card'), cardholder: needed(200), number: CardNumber, expiry: Expiry, billingZip: line(20).default('') });

const FormFields = VaultEntry.extend({ category: z.literal('form'), name: z.string().regex(/^[A-Z][A-Z0-9_]{0,63}$/) });

export const Fields = z.discriminatedUnion('category', [ApiKeyFields, LoginFields, ContactFields, CardFields, FormFields]);
export type Fields = z.infer<typeof Fields>;
type FieldsOf<Category extends Fields['category']> = Extract<Fields, { category: Category }>;

/** What a person types. Only the 2FA key differs from what the Vault keeps. */
export const Draft = z.discriminatedUnion('category', [ApiKeyFields, LoginFields.extend({ totp: TotpText.nullable().default(null) }), ContactFields, CardFields]);
export type Draft = z.infer<typeof Draft>;

const changeOf = <Shape extends z.ZodRawShape>(schema: z.ZodObject<Shape>) => z.strictObject(Object.fromEntries(Object.entries(schema.shape).map(([name, field]) => [name, unwrapped(field as z.ZodType).optional()])));
/* A default would write over the saved value of a field that the change leaves out. */
const unwrapped = (field: z.ZodType): z.ZodType => (field instanceof z.ZodDefault ? (field.unwrap() as z.ZodType) : field);
const CHANGES: Record<Draft['category'], z.ZodType<Record<string, unknown>>> = {
  api_key: changeOf(ApiKeyFields.omit({ category: true })),
  login: changeOf(LoginFields.omit({ category: true }).extend({ totp: TotpText.nullable() })),
  contact: changeOf(ContactFields.omit({ category: true })),
  card: changeOf(CardFields.omit({ category: true })),
};
export function withChange(fields: Fields, change: unknown): Fields {
  if (fields.category === 'form') throw new VaultProblem('invalid', 'Use a replacement form to change this entry.');
  return Fields.parse({ ...fields, ...CHANGES[fields.category].parse(change) });
}

const Use = z.object({ by: z.string(), at: z.iso.datetime() });
export const Entry = z.object({
  id: z.uuid(),
  /** The start of the names that Bots use. It stays the same when the user renames an entry, so saved routines keep working. */
  handle: z.string().regex(/^[A-Za-z0-9_]{1,100}$/),
  updatedAt: z.iso.datetime(),
  lastUsed: Use.nullable(),
  fields: Fields,
});
export type Entry = z.infer<typeof Entry>;

export type NamedValue = { name: string; value: () => string; isSecret: boolean };

const given = (values: (NamedValue & { has?: boolean })[]): NamedValue[] => values.filter(({ has }) => has !== false);

/** What a Bot can write in `{{secret:NAME}}`. */
export function valuesOf({ handle, fields }: Entry, codeOf: (totp: Totp) => string): NamedValue[] {
  switch (fields.category) {
    case 'form':
      return fields.fields.map(({ name, value, secret }) => ({ name, value: () => value, isSecret: secret }));
    case 'api_key':
      return [{ name: handle, value: () => fields.value, isSecret: true }];
    case 'login': {
      const { totp } = fields;
      return given([
        { name: `${handle}_USERNAME`, value: () => fields.username, isSecret: false, has: fields.username !== '' },
        { name: `${handle}_PASSWORD`, value: () => fields.password, isSecret: true },
        { name: `${handle}_TOTP`, value: () => (totp ? codeOf(totp) : ''), isSecret: true, has: totp !== null },
      ]);
    }
    case 'card':
      return given([
        { name: `${handle}_NUMBER`, value: () => fields.number, isSecret: true },
        { name: `${handle}_EXPIRY`, value: () => fields.expiry, isSecret: true },
        { name: `${handle}_ZIP`, value: () => fields.billingZip, isSecret: true, has: fields.billingZip !== '' },
      ]);
    case 'contact':
      return [];
  }
}

const SUFFIXES: Record<Draft['category'], string[]> = { api_key: [''], login: ['_USERNAME', '_PASSWORD', '_TOTP'], card: ['_NUMBER', '_EXPIRY', '_ZIP'], contact: [] };

/** Every name that an entry can answer to, also after the user adds a 2FA key or a ZIP. */
export const reservedNames = (handle: string, fields: Fields): string[] =>
  fields.category === 'form' ? fields.fields.map(({ name }) => name) : SUFFIXES[fields.category].map((suffix) => handle + suffix);

const slug = (text: string) =>
  text
    .normalize('NFKD')
    .replace(/\p{M}/gu, '')
    .toUpperCase()
    .replace(/[^A-Z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
    .slice(0, 40);

export const hostOf = (url: string) => {
  const text = /^[a-z][a-z0-9+.-]*:/i.test(url) ? url : `https://${url}`;
  return URL.canParse(text) ? new URL(text).hostname.replace(/^www\./, '') : '';
};

export function wantedHandle(fields: Fields): string {
  switch (fields.category) {
    case 'form':
    case 'api_key':
      return fields.name;
    case 'login':
      return slug(fields.title) || slug(hostOf(fields.url)) || 'LOGIN';
    case 'contact':
      return slug(fields.fullName) || 'CONTACT';
    case 'card':
      return `CARD_${fields.number.slice(-4)}`;
  }
}

/** Two entries with the same identity are the same thing, so an import or a backup updates one instead of adding a second. */
export function identityOf(fields: Fields): string {
  switch (fields.category) {
    case 'form':
    case 'api_key':
      return `${fields.category} ${fields.name}`;
    case 'login':
      return `login ${hostOf(fields.url) || fields.title.toLowerCase()} ${fields.username.toLowerCase()}`;
    case 'contact':
      return `contact ${fields.fullName.toLowerCase()} ${fields.email.toLowerCase()}`;
    case 'card':
      return `card ${fields.number}`;
  }
}

/* Redaction replaces a secret wherever it appears, also in the names and values that make up a saved event. */
const COMMON_WORDS = [
  'session_created segment_started turn_started review_started limit_reached revision authorized_secret ordinary assistant_message tool_call waiting_approval approval_decided tool_started tool_result request_rejected turn_ended call_ended call_task call_result call_report call_closed startedAt endedAt',
  'sessionId turnId callId created_at stopReason stopDetail contextTokens outputTokens selection provider instructions decision inputSchema scheduledFor jobId',
  'completed cancelled interrupted needs_approval rejected max_tokens end_turn tool_use unsupported tool_use_id is_error redacted_thinking signature thinking',
  'description properties additionalProperties required minLength maxLength maximum exclusiveMinimum propertyNames anyOf',
  'read_file list_files write_file run_command run_command_with_network memory_write memory_forget memory_recall remember skill_list skill_load skill_save skill_delete vault_list',
  'production development localhost password username passphrase optional redacted unknown approve persona anthropic openrouter openai-compatible',
].join(' ');

const IS_SETTING = [/^[a-z]+([ _-][a-z]+)*$/i, /^[\d.,:-]+$/, /^(https?:\/\/)?(localhost|[\w-]+(\.[\w-]+)+)(:\d+)?(\/[^@?#]*)?$/i, /^\.{0,2}\/[\w./-]*$/, /^[\w.+-]+@[\w-]+(\.[\w-]+)+$/];

/** A value such as `production` or `localhost:3000`, which an import leaves out at first. A real secret can look like this too, so nothing else may depend on it. */
export const looksLikeSetting = (value: string) => value.length < 40 && IS_SETTING.some((pattern) => pattern.test(value));

const canHide = (value: string) => value.length >= MIN_SECRET_LENGTH && !COMMON_WORDS.includes(value);

type Hidden = [name: string, value: string];

function secretsIn({ handle, fields }: Entry): Hidden[] {
  switch (fields.category) {
    case 'form':
      return [...fields.fields, ...(fields.replaced?.fields ?? [])].filter((field) => field.secret).map(({ name, value }) => [name, value]);
    case 'api_key':
      return [[handle, fields.value]];
    case 'login':
      return [[`${handle}_PASSWORD`, fields.password], ...(fields.totp ? [[`${handle}_TOTP_KEY`, fields.totp.secret] satisfies Hidden] : [])];
    case 'card':
      return ['', ' ', '-'].map((gap): Hidden => [`${handle}_NUMBER`, fields.number.replace(/(\d{4})(?=\d)/g, `$1${gap}`)]);
    case 'contact':
      return [];
  }
}

/** Values that Skydocked takes out of every chat, log and answer. */
export const hiddenValues = (entry: Entry): Hidden[] => entry.fields.category === 'form' ? secretsIn(entry) : secretsIn(entry).filter(([, value]) => canHide(value));
const isWeak = (entry: Entry) => secretsIn(entry).some(([, value]) => !canHide(value));

function brandOf(number: string): string {
  if (number.startsWith('4')) return 'Visa';
  if (/^(5[1-5]|2[2-7])/.test(number)) return 'Mastercard';
  if (/^3[47]/.test(number)) return 'American Express';
  if (/^6(011|5)/.test(number)) return 'Discover';
  return 'Card';
}

const shown = {
  api_key: ({ name, provider }: FieldsOf<'api_key'>) => ({ category: 'api_key' as const, title: name, provider }),
  login: ({ title, url, username, totp }: FieldsOf<'login'>) => ({ category: 'login' as const, title, url, username, hasTotp: totp !== null }),
  contact: ({ fullName, email, phone, shipping, billing }: FieldsOf<'contact'>) => ({ category: 'contact' as const, title: fullName, email, phone, shipping, billing }),
  card: ({ cardholder, number, expiry, billingZip }: FieldsOf<'card'>) => ({
    category: 'card' as const,
    title: `${brandOf(number)} ending in ${number.slice(-4)}`,
    last4: number.slice(-4),
    cardholder,
    expiry,
    billingZip,
  }),
};

function shownFields(fields: Fields) {
  switch (fields.category) {
    case 'form':
      return { category: 'api_key' as const, title: fields.name, provider: null };
    case 'api_key':
      return shown.api_key(fields);
    case 'login':
      return shown.login(fields);
    case 'contact':
      return shown.contact(fields);
    case 'card':
      return shown.card(fields);
  }
}

/** The only form of an entry that leaves the Vault. It names each field, so a new secret field stays out until someone adds it here. */
export const viewOf = (entry: Entry) => ({ id: entry.id, updatedAt: entry.updatedAt, lastUsed: entry.lastUsed, isWeak: isWeak(entry), ...shownFields(entry.fields) });
export type EntryView = ReturnType<typeof viewOf>;
