import { fileTime } from '../backup/export';
import { relativeTime } from '../lib/when';
import type { Address, Category, Entry, ImportRow, Saved } from './api';

export const CATEGORIES: readonly { value: Category; label: string; add: string; empty: string }[] = [
  { value: 'api_key', label: 'API keys', add: 'Add API key', empty: 'Pick a service above to add its key, or import a .env file.' },
  { value: 'login', label: 'Logins', add: 'Add login', empty: 'Save a website login, and your Bots can sign in for you. You can also import them from a password manager.' },
  { value: 'contact', label: 'Contacts', add: 'Add contact', empty: 'Save a name and address, and your Bots can fill in forms and bookings.' },
  { value: 'card', label: 'Cards', add: 'Add card', empty: 'Save a payment card, and your Bots can use it to pay. Only its last 4 digits are ever shown.' },
];

export const usedText = ({ lastUsed }: Entry, now = Date.now()) => (lastUsed ? `Last used by ${lastUsed.by} · ${relativeTime(Date.parse(lastUsed.at), now)}` : 'Not used yet');

export const addressText = (address: Address) =>
  [address.street, address.street2, address.city, [address.region, address.postalCode].filter(Boolean).join(' '), address.country].filter(Boolean).join(', ');

/** What tells one entry from another. The daemon sends no secret, so none can be here. */
export function detailOf(entry: Entry, providers: ReadonlyMap<string, string> = new Map()): string {
  switch (entry.category) {
    case 'api_key':
      return (entry.provider && providers.get(entry.provider)) ?? '';
    case 'login':
      return [entry.username, entry.url.replace(/^https?:\/\/(www\.)?/, '').replace(/\/.*$/, '')].filter(Boolean).join(' · ');
    case 'contact':
      return [entry.email, entry.phone].filter(Boolean).join(' · ');
    case 'card':
      return [entry.cardholder, `expires ${entry.expiry}`, entry.billingZip && `ZIP ${entry.billingZip}`].filter(Boolean).join(' · ');
  }
}

export function findEntries(entries: readonly Entry[], query: string): Entry[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  return entries.filter((entry) => {
    const addresses = entry.category === 'contact' ? [entry.shipping, entry.billing].flatMap((address) => (address ? [addressText(address)] : [])) : [];
    const text = [entry.title, detailOf(entry), ...addresses].join(' ').toLowerCase();
    return words.every((word) => text.includes(word));
  });
}

export type FieldSpec = {
  key: string;
  label: string;
  placeholder?: string;
  isSecret?: boolean;
  isOptional?: boolean;
  keyboard?: 'email-address' | 'phone-pad' | 'url' | 'number-pad' | 'numbers-and-punctuation';
  /** Names and streets start with a capital letter. Everything else is typed as it is. */
  hasCapitals?: boolean;
};

const addressFields: readonly (FieldSpec & { key: keyof Address })[] = [
  { key: 'street', label: 'Street', hasCapitals: true },
  { key: 'street2', label: 'Apartment, suite or unit', hasCapitals: true },
  { key: 'city', label: 'City', hasCapitals: true },
  { key: 'region', label: 'State or region', hasCapitals: true },
  { key: 'postalCode', label: 'ZIP or postal code', keyboard: 'numbers-and-punctuation' },
  { key: 'country', label: 'Country', hasCapitals: true },
];
export const ADDRESSES = ['shipping', 'billing'] as const;
export const addressSpecs = (which: (typeof ADDRESSES)[number]): FieldSpec[] => addressFields.map((field) => ({ ...field, key: `${which}.${field.key}`, isOptional: true }));

export const FIELDS: Readonly<Record<Category, readonly FieldSpec[]>> = {
  api_key: [
    { key: 'name', label: 'Name', placeholder: 'SERVICE_API_KEY' },
    { key: 'value', label: 'Key', isSecret: true },
  ],
  login: [
    { key: 'title', label: 'Name', placeholder: 'GitHub', hasCapitals: true },
    { key: 'url', label: 'Website', placeholder: 'https://github.com', isOptional: true, keyboard: 'url' },
    { key: 'username', label: 'User name or email', isOptional: true, keyboard: 'email-address' },
    { key: 'password', label: 'Password', isSecret: true },
    { key: 'totp', label: '2FA setup key', isSecret: true, isOptional: true },
  ],
  contact: [
    { key: 'fullName', label: 'Full name', hasCapitals: true },
    { key: 'email', label: 'Email', isOptional: true, keyboard: 'email-address' },
    { key: 'phone', label: 'Phone', isOptional: true, keyboard: 'phone-pad' },
  ],
  card: [
    { key: 'cardholder', label: 'Name on the card', hasCapitals: true },
    { key: 'number', label: 'Card number', isSecret: true, keyboard: 'number-pad' },
    { key: 'expiry', label: 'Expires', placeholder: '08/29', keyboard: 'number-pad' },
    { key: 'billingZip', label: 'Billing ZIP or postal code', isOptional: true, keyboard: 'numbers-and-punctuation' },
  ],
};

export type Draft = { category: Category; provider: string | null; values: Readonly<Record<string, string>>; isBillingSame: boolean; dropsTotp: boolean };

const addressValues = (which: string, address: Address | null) => Object.fromEntries(Object.entries(address ?? {}).map(([key, value]) => [`${which}.${key}`, value]));

function savedValues(entry: Entry): Record<string, string> {
  switch (entry.category) {
    case 'api_key':
      return { name: entry.title };
    case 'login':
      return { title: entry.title, url: entry.url, username: entry.username };
    case 'contact':
      return { fullName: entry.title, email: entry.email, phone: entry.phone, ...addressValues('shipping', entry.shipping), ...addressValues('billing', entry.billing) };
    case 'card':
      return { cardholder: entry.cardholder, expiry: entry.expiry, billingZip: entry.billingZip };
  }
}

export const newDraft = (category: Category, preset: { id: string; keyName: string } | null = null): Draft => ({
  category,
  provider: preset?.id ?? null,
  values: preset ? { name: preset.keyName } : {},
  isBillingSame: true,
  dropsTotp: false,
});

export function draftOf(entry: Entry): Draft {
  const isBillingSame = entry.category === 'contact' && entry.shipping !== null && entry.billing !== null && addressFields.every(({ key }) => entry.shipping?.[key] === entry.billing?.[key]);
  return { category: entry.category, provider: entry.category === 'api_key' ? entry.provider : null, values: savedValues(entry), isBillingSame, dropsTotp: false };
}

export const valueIn = ({ values }: Draft, key: string) => values[key] ?? '';

const allSpecs = (category: Category) => [...FIELDS[category], ...(category === 'contact' ? ADDRESSES.flatMap(addressSpecs) : [])];

export const isChanged = (draft: Draft, before: Draft) =>
  draft.isBillingSame !== before.isBillingSame || draft.dropsTotp !== before.dropsTotp || allSpecs(draft.category).some(({ key }) => valueIn(draft, key) !== valueIn(before, key));

/** A saved entry has its secrets already, so an empty secret field is complete there. */
export const isComplete = (draft: Draft, isNew: boolean) => FIELDS[draft.category].every(({ key, isSecret, isOptional }) => isOptional || (isSecret && !isNew) || valueIn(draft, key).trim() !== '');

function addressIn(draft: Draft, which: (typeof ADDRESSES)[number]): Address | null {
  const address = Object.fromEntries(addressFields.map(({ key }) => [key, valueIn(draft, `${which}.${key}`).trim()])) as Address;
  return addressText(address) === '' ? null : address;
}

/** The body for the daemon. A secret that was left empty stays out, so the saved one is kept. */
export function bodyOf(draft: Draft, isNew: boolean): Record<string, unknown> {
  const fields = FIELDS[draft.category].flatMap(({ key, isSecret }) => {
    const value = valueIn(draft, key);
    return isSecret ? (value === '' ? [] : [[key, value]]) : [[key, value.trim()]];
  });
  const shipping = addressIn(draft, 'shipping');
  return {
    ...(isNew && { category: draft.category }),
    ...Object.fromEntries(fields),
    ...(isNew && draft.category === 'api_key' && { provider: draft.provider }),
    ...(draft.dropsTotp && { totp: null }),
    ...(draft.category === 'contact' && { shipping, billing: draft.isBillingSame ? shipping : addressIn(draft, 'billing') }),
  };
}

/** Adds the slash and the gaps of a card as it is typed. */
export function typed(key: string, text: string, before: string): string {
  const digits = text.replace(/\D/g, '');
  if (key === 'number') return digits.slice(0, 19).replace(/(\d{4})(?=\d)/g, '$1 ');
  if (key !== 'expiry') return text;
  const isDeleting = text.length < before.length;
  return digits.length > 2 || (digits.length === 2 && !isDeleting) ? `${digits.slice(0, 2)}/${digits.slice(2, 4)}` : digits;
}

export const codeText = (code: string) => code.replace(/^(\d{3})(\d{3})$/, '$1 $2');

export const SOURCES = { env: '.env file', '1password': '1Password', bitwarden: 'Bitwarden', chrome: 'Chrome' } as const;
export const canSave = ({ status }: ImportRow) => status === 'new' || status === 'changed';

export function importSummary(rows: readonly ImportRow[]): string {
  const count = (status: ImportRow['status']) => rows.filter((row) => row.status === status).length;
  const parts = [[count('new'), 'new'], [count('changed'), 'changed'], [count('duplicate'), 'already saved'], [count('skipped'), 'skipped']] as const;
  return parts.flatMap(([total, words]) => (total > 0 ? [`${total} ${words}`] : [])).join(' · ');
}

export function savedText({ added, updated, unchanged }: Saved): string {
  const parts = [added > 0 && `${added} added`, updated > 0 && `${updated} updated`, unchanged > 0 && `${unchanged} already there`].filter(Boolean);
  return parts.length > 0 ? `${parts.join(', ')}.` : 'Nothing to add.';
}

export const MIN_PASSPHRASE = 8;

/** What is wrong with a new passphrase that is typed twice. Nothing shows while the second one is still right so far. */
export function passphraseHint(first: string, second: string): string | null {
  if (first !== '' && first.length < MIN_PASSPHRASE) return `Use at least ${MIN_PASSPHRASE} characters.`;
  return second !== '' && !first.startsWith(second) ? 'The two are not the same.' : null;
}
export const backupName = (now = new Date()) => `skydocked-vault-${fileTime(now)}.json`;
