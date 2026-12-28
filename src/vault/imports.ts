import { isDeepStrictEqual } from 'node:util';
import { z } from 'zod';
import { parseCsv } from './csv.js';
import { Fields, hostOf, identityOf, looksLikeSetting } from './entries.js';
import { VaultProblem } from './problem.js';
import { providerNamed } from './providers.js';
import { TotpText } from './totp.js';

export const MAX_IMPORT_CHARS = 8_000_000;
export const ImportText = z.string().min(1, 'must not be empty').max(MAX_IMPORT_CHARS, 'is too large');

type Source = 'env' | '1password' | 'bitwarden' | 'chrome';
type Found = { title: string; detail: string; fields: Fields | null; note: string };
export type ImportRow = {
  index: number;
  title: string;
  detail: string;
  /** `changed` has another secret than the entry, or the row above, that it is the same thing as. */
  status: 'new' | 'changed' | 'duplicate' | 'skipped';
  note: string;
  /** Whether the preview starts with this row ticked. */
  isSuggested: boolean;
};
export type ReadRow = ImportRow & { fields: Fields | null };
export type ImportRead = { source: Source; rows: ReadRow[] };

const ESCAPES: Record<string, string> = { n: '\n', r: '\r', t: '\t', '"': '"', '\\': '\\' };
const ENV_LINE = /^[ \t]*(?:export[ \t]+)?([^\s=#]+)[ \t]*=[ \t]*(?:"((?:\\[^]|[^"\\])*)"|'([^']*)'|`([^`]*)`|([^\n]*?))[ \t]*(?:(?<=[\s=])#[^\n]*)?$/gm;

/* Not `parseEnv` of Node, which cuts an unquoted value at every `#`, so it would save half of a key without a word. */
function readEnv(text: string): Found[] {
  const source = text.replace(/^\uFEFF/, '').replace(/\r\n?/g, '\n');
  return [...source.matchAll(ENV_LINE)].map(([, name = '', double, single, back, bare]) => {
    const value = double?.replace(/\\(.)/g, (mark, letter: string) => ESCAPES[letter] ?? mark) ?? single ?? back ?? bare ?? '';
    const skipped = (note: string): Found => ({ title: name, detail: '', fields: null, note });
    if (value.trim() === '') return skipped('No value');
    const fields = Fields.safeParse({ category: 'api_key', name, value, provider: providerNamed(name) });
    if (!fields.success) return skipped('The name can have only letters, digits and underscores');
    const isSetting = value.length < 8 || looksLikeSetting(value);
    return { title: name, detail: '', fields: fields.data, note: isSetting ? 'Looks like a setting, not a secret' : '' };
  });
}

type Column = 'title' | 'url' | 'username' | 'password' | 'totp' | 'type';
type CsvLayout = { source: Source; has: string[]; columns: Partial<Record<Column, string>> };

/* 1Password comes last, because its names are the plain ones that other exports also use. */
const LAYOUTS: CsvLayout[] = [
  {
    source: 'bitwarden',
    has: ['login_password'],
    columns: { title: 'name', url: 'login_uri', username: 'login_username', password: 'login_password', totp: 'login_totp', type: 'type' },
  },
  { source: 'chrome', has: ['name', 'url', 'password'], columns: { title: 'name', url: 'url', username: 'username', password: 'password' } },
  { source: '1password', has: ['title', 'password'], columns: { title: 'title', url: 'url', username: 'username', password: 'password', totp: 'otpauth' } },
];
const SAME_COLUMN: Record<string, string> = { website: 'url', urls: 'url', 'one-time password': 'otpauth' };

type Table = { layout: CsvLayout; names: string[]; rows: string[][] };

function tableIn(text: string): Table | null {
  const [header = [], ...rows] = parseCsv(text);
  const names = header.map((name) => name.trim().toLowerCase()).map((name) => SAME_COLUMN[name] ?? name);
  const layout = LAYOUTS.find(({ has }) => has.every((name) => names.includes(name)));
  return layout ? { layout, names, rows } : null;
}

function readLogins({ layout, names, rows }: Table): Found[] {
  return rows.map((row): Found => {
    const cell = (column: Column) => row[names.indexOf(layout.columns[column] ?? '')] ?? '';
    const url = layout.source === 'bitwarden' ? (cell('url').split(/,(?=[a-z][a-z0-9+.-]*:)/i)[0] ?? '') : cell('url');
    const username = cell('username').trim();
    const title = cell('title').trim() || hostOf(url) || username;
    const detail = [username, hostOf(url)].filter(Boolean).join(' · ');
    const skipped = (note: string): Found => ({ title: title || 'Untitled', detail, fields: null, note });
    if (layout.source === 'bitwarden' && cell('type') !== 'login') return skipped('Not a login');
    if (cell('password') === '') return skipped('No password');
    const totp = cell('totp').trim() === '' ? null : TotpText.safeParse(cell('totp'));
    const fields = Fields.safeParse({ category: 'login', title, url, username, password: cell('password'), totp: totp?.data ?? null });
    if (!fields.success) return skipped('Some of its text is too long, or has line breaks');
    return { title, detail, fields: fields.data, note: totp?.success === false ? 'Its 2FA key could not be read, so add it again later' : '' };
  });
}

function read(text: string): { source: Source; found: Found[] } {
  const table = tableIn(text);
  if (table) return { source: table.layout.source, found: readLogins(table) };
  const found = readEnv(text);
  if (found.every(({ title }) => !/^\w+$/.test(title))) throw new VaultProblem('invalid', "Skydocked can't read this. Use a .env file, or a CSV export from 1Password, Bitwarden or Chrome.");
  return { source: 'env', found };
}

/** Reads a .env file or a CSV export, and compares each row with what is saved and with the rows above it. */
export function readImport(text: string, saved: Fields[]): ImportRead {
  const { source, found } = read(text);
  const inVault = new Map(saved.map((fields) => [identityOf(fields), fields]));
  const above = new Map<string, Fields>();
  const lastLine = new Map(found.map(({ title }, index) => [title, index]));
  const has = (before: Fields | undefined, fields: Fields) => before !== undefined && isDeepStrictEqual(before, mergedInto(before, fields));
  const rows = found.map(({ title, detail, fields, note }, index): ReadRow => {
    const row = { index, title, detail, fields, note, isSuggested: false };
    const duplicate = (why: string): ReadRow => ({ ...row, fields: null, status: 'duplicate', note: why });
    if (!fields) return { ...row, status: 'skipped' };
    if (source === 'env' && lastLine.get(title) !== index) return duplicate('A later line sets it again');
    const id = identityOf(fields);
    const [before, twin] = [inVault.get(id), above.get(id)];
    if (has(before, fields)) return duplicate('Already saved');
    if (has(twin, fields)) return duplicate('Same as a row above');
    if (!twin) above.set(id, fields);
    if (before) return { ...row, status: 'changed', note: 'Replaces the one that is saved' };
    if (twin) return { ...row, status: 'changed', note: 'Replaces the row above' };
    return { ...row, status: 'new', isSuggested: source !== 'env' || note === '' };
  });
  return { source, rows };
}

/** An export can lack what the user added in Skydocked, so an empty field never erases a saved one. The title and the address stay as they are, because the identity already matches. */
export function mergedInto(before: Fields, after: Fields): Fields {
  const kept = Object.entries(after).filter(([name, value]) => value !== null && value !== '' && name !== 'title' && name !== 'url');
  return Fields.parse({ ...before, ...Object.fromEntries(kept) });
}
