import { loadSecrets, saveSecrets } from './config.js';
import { openKeychain, type Keychain, type KeychainOptions } from './keychain.js';
import { errorMessage } from './logger.js';

const PLACEHOLDER = /\{\{secret:([A-Za-z0-9_]+)\}\}/g;
export const MIN_SECRET_LENGTH = 8;
const HEAD_LENGTH = 32;
const FORMS_PER_PATTERN = 16;
const SHORTEST_CLEANED = 4;
const MAX_OLD_HIDDEN = 10;
export const OLD_HIDDEN_MS = 2 * 60_000;
const BREAK = String.raw`(?:\s|\\+[nr])*`;
const BREAK_AT = /\s|\\+(?:[nr]|$)/y;

const BREAKS = /\s|\\+[nr]/g;
const CLUE_LENGTH = MIN_SECRET_LENGTH - 1;
const FEW_CLUES = 17;
const MOST_CLUES = 256;
const LONG_TEXT = 256;

type Form = { name: string; text: string; wraps: boolean; borders: number[] };
type Span = { start: number; end: number; name: string };
type FormGroup = { forms: Form[]; heads: RegExp };

export type LiveSecret = { value: string; isSecret: boolean };
/** Named values that change while the daemon runs. */
export interface LiveSecrets {
  /** Rejects while the values cannot be read. */
  ready(): Promise<void>;
  names(): string[];
  read(name: string): LiveSecret | null;
  used(names: string[], by: string): void;
}
export type Filled<T> = { input: T; names: string[]; clean(output: string): string };

function base64Cores(bytes: Buffer, encoding: 'base64' | 'base64url'): string[] {
  return [0, 1, 2].map((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString(encoding);
    return encoded.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
  });
}

function bordersOf(text: string): number[] {
  const borders = [0, 0];
  let length = 0;
  for (let at = 1; at < text.length; at++) {
    while (length > 0 && text[at] !== text[length]) length = borders[length] ?? 0;
    if (text[at] === text[length]) length++;
    borders.push(length);
  }
  return borders;
}

function formsOf(name: string, value: string): Form[] {
  const bytes = Buffer.from(value);
  const hex = bytes.toString('hex');
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length >= MIN_SECRET_LENGTH);
  const plain = [value, ...lines].flatMap((text) => [text, JSON.stringify(text).slice(1, -1), encodeURIComponent(text)]);
  const encoded = [...base64Cores(bytes, 'base64'), ...base64Cores(bytes, 'base64url'), hex, hex.toUpperCase()];
  const form = (wraps: boolean) => (text: string) => ({ name, text, wraps, borders: bordersOf(text) });
  return [...plain.map(form(false)), ...encoded.map(form(true))];
}

function assertLongEnough(name: string, value: string): void {
  if (value.length < MIN_SECRET_LENGTH) throw new Error(`secret ${name} is shorter than ${MIN_SECRET_LENGTH} characters, so it cannot be redacted safely`);
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const headOf = ({ text, wraps }: Form) => {
  const head = [...text].slice(0, HEAD_LENGTH).map(escapeRegExp);
  return head.join(wraps ? BREAK : '');
};

/* The first letter stays out, because a backslash before it can make it look like the end of a line break. */
const clueOf = ({ text }: Form) => text.slice(1, 1 + CLUE_LENGTH);

/** Every form is at least MIN_SECRET_LENGTH long, so each clue is exactly CLUE_LENGTH units and `any` finds what the loop below finds. */
function hasClue(text: string, clues: ReadonlySet<string>, any: RegExp | null): boolean {
  if (any !== null && text.length >= LONG_TEXT) {
    any.lastIndex = 1;
    return any.test(text);
  }
  if (clues.size <= FEW_CLUES && text.length >= 24) {
    for (const clue of clues) if (text.includes(clue, 1)) return true;
    return false;
  }
  for (let at = 1; at + CLUE_LENGTH <= text.length; at++) if (clues.has(text.slice(at, at + CLUE_LENGTH))) return true;
  return false;
}

function scan(text: string, from: number, { name, text: wanted, wraps, borders }: Form): { whole: Span[]; unfinished: number } {
  const whole: Span[] = [];
  const places: number[] = [];
  let used = 0;
  let matched = 0;
  let at = from;
  const start = () => (matched > 0 ? (places[(used - matched) % wanted.length] ?? at) : at);
  while (at < text.length) {
    if (wraps && matched > 0 && text[at] !== wanted[matched]) {
      BREAK_AT.lastIndex = at;
      const gap = BREAK_AT.exec(text);
      if (gap) {
        at += gap[0].length;
        continue;
      }
    }
    while (matched > 0 && text[at] !== wanted[matched]) matched = borders[matched] ?? 0;
    if (text[at] === wanted[matched]) {
      places[used++ % wanted.length] = at;
      matched++;
    }
    at++;
    if (matched === wanted.length) {
      addSpan(whole, { start: start(), end: at, name });
      matched = borders[matched] ?? 0;
    }
  }
  return { whole, unfinished: start() };
}

function addSpan(spans: Span[], span: Span): void {
  const last = spans.at(-1);
  if (last && span.start < last.end) last.end = Math.max(last.end, span.end);
  else spans.push(span);
}

function replaceSpans(text: string, spans: Span[]): string {
  let clean = '';
  let copied = 0;
  for (const { start, end, name } of spans) {
    clean += `${text.slice(copied, start)}[redacted:${name}]`;
    copied = end;
  }
  return clean + text.slice(copied);
}

export class Secrets {
  readonly #values: Map<string, string>;
  readonly #permanent = new Map<string, string>();
  readonly #rotating = new Map<string, { value: string; until: number }[]>();
  #forms: Form[] = [];
  #groups: FormGroup[] = [];
  #anyClue: RegExp | null = null;
  #clues: ReadonlySet<string> = new Set();
  #redactionVersion: object = {};
  #live: LiveSecrets | null = null;

  constructor(injectable: Record<string, string>, redactOnly: Record<string, string> = {}) {
    this.#values = new Map(Object.entries(injectable));
    this.hide(injectable);
    this.hide(redactOnly);
  }

  /** Lets tools use these values by name. A value that must also stay out of the chat needs `hide`. */
  offer(values: Record<string, string>): void {
    for (const [name, value] of Object.entries(values)) this.#values.set(name, value);
  }

  withdraw(names: string[]): void {
    for (const name of names) this.#values.delete(name);
  }

  hide(values: Record<string, string>): void {
    for (const [name, value] of Object.entries(values)) {
      assertLongEnough(name, value);
      if (!this.#permanent.has(value)) this.#permanent.set(value, name);
    }
    this.#compile();
  }

  hideAll(named: (readonly [name: string, value: string])[]): void {
    const added = named.filter(([, value]) => !this.#permanent.has(value));
    for (const [name, value] of added) {
      assertLongEnough(name, value);
      this.#permanent.set(value, name);
    }
    if (added.length > 0) this.#compile();
  }

  hideRotating(name: string, values: string[]): void {
    for (const value of values) assertLongEnough(name, value);
    const known = this.#rotating.get(name) ?? [];
    const now = performance.now();
    const old = known.filter(({ value }) => !values.includes(value)).map(({ value, until }) => ({ value, until: Math.min(until, now + OLD_HIDDEN_MS) }));
    const current = [...new Set(values)].map((value) => ({ value, until: Infinity }));
    this.#rotating.set(name, [...current, ...old.filter(({ until }, index) => index < MAX_OLD_HIDDEN || until > now)]);
    if (values.some((value) => !known.some((other) => other.value === value))) this.#compile();
  }

  #compile(): void {
    this.#redactionVersion = {};
    const permanent = [...this.#permanent].flatMap(([value, name]) => formsOf(name, value));
    const rotating = [...this.#rotating].flatMap(([name, values]) => values.flatMap(({ value }) => formsOf(name, value)));
    const byText = new Map<string, Form>();
    for (const form of [...permanent, ...rotating]) {
      if (!byText.has(form.text)) byText.set(form.text, form);
    }
    const forms = [...byText.values()].sort((a, b) => b.text.length - a.text.length);
    this.#forms = forms;
    this.#clues = new Set(forms.map(clueOf));
    this.#anyClue = this.#clues.size > FEW_CLUES && this.#clues.size <= MOST_CLUES ? new RegExp([...this.#clues].map(escapeRegExp).join('|'), 'g') : null;
    this.#groups = Array.from({ length: Math.ceil(forms.length / FORMS_PER_PATTERN) }, (_, index) => {
      const group = forms.slice(index * FORMS_PER_PATTERN, (index + 1) * FORMS_PER_PATTERN);
      return { forms: group, heads: new RegExp(group.map(headOf).join('|')) };
    });
  }

  get longestForm(): number {
    return 2 * (this.#forms[0]?.text.length ?? 0);
  }

  /** Changes whenever the patterns used by redact are rebuilt. */
  get redactionVersion(): object {
    return this.#redactionVersion;
  }

  get names(): string[] {
    return [...new Set([...this.#values.keys(), ...(this.#live?.names() ?? [])])];
  }

  attach(live: LiveSecrets): void {
    this.#live = live;
  }

  ready = async (): Promise<void> => this.#live?.ready();

  used = (names: string[], by: string): void => this.#live?.used(names, by);

  mentionedIn(value: unknown): string[] {
    return [...new Set([...JSON.stringify(value ?? null).matchAll(PLACEHOLDER)].map((match) => match[1] ?? ''))];
  }

  inject<T>(value: T): T {
    return this.fill(value).input;
  }

  /** `clean` also takes out the values that are too short to look for everywhere, such as a 2FA code. */
  fill<T>(value: T): Filled<T> {
    const filled = new Map<string, LiveSecret>();
    const input = mapStrings(value, (text) =>
      text.replace(PLACEHOLDER, (_, name: string) => {
        const saved = this.#values.get(name);
        const secret = filled.get(name) ?? this.#live?.read(name) ?? (saved === undefined ? null : { value: saved, isSecret: true });
        if (secret === null) throw new Error(`unknown secret ${name}`);
        filled.set(name, secret);
        return secret.value;
      }),
    );
    const short = [...filled].filter(([, { value: text, isSecret }]) => isSecret && text.length >= SHORTEST_CLEANED).sort(([, a], [, b]) => b.value.length - a.value.length);
    const clean = (output: string) => short.reduce((text, [name, secret]) => text.replaceAll(secret.value, `[redacted:${name}]`), output);
    return { input, names: [...filled.keys()], clean };
  }

  redact = (text: string): string => replaceSpans(text, this.#spansIn(text));

  redactDeep = <T>(value: T): T => mapStrings(value, this.redact);

  /** Only for freshly parsed events. Unchanged branches belong to this read. */
  redactStoredEvents<T>(value: T): T {
    const seen = new Map<string, string>();
    return redactStored(value, (text) => {
      if (text.length > 2048) return this.redact(text);
      const clean = seen.get(text);
      if (clean !== undefined) return clean;
      const redacted = this.redact(text);
      if (seen.size < 256) seen.set(text, redacted);
      return redacted;
    }) as T;
  }

  redactCut(text: string): { clean: string; unfinished: string } {
    const tail = Math.max(0, text.length - this.longestForm);
    const unfinished = this.#forms.reduce((first, form) => Math.min(first, scan(text, tail, form).unfinished), text.length);
    const spans = this.#spansIn(text);
    const cut = spans.find(({ start, end }) => start < unfinished && unfinished < end)?.start ?? unfinished;
    return { clean: replaceSpans(text.slice(0, cut), spans.filter(({ end }) => end <= cut)), unfinished: text.slice(cut) };
  }

  #canHoldSecret = (text: string): boolean => hasClue(text, this.#clues, this.#anyClue) || hasClue(text.replace(BREAKS, ''), this.#clues, this.#anyClue);

  #spansIn(text: string): Span[] {
    if (!this.#canHoldSecret(text)) return [];
    const found = this.#groups.flatMap(({ forms, heads }) => {
      const first = text.search(heads);
      return first === -1 ? [] : forms.flatMap((form) => scan(text, first, form).whole);
    });
    const spans: Span[] = [];
    for (const span of found.sort((a, b) => a.start - b.start || b.end - a.end)) addSpan(spans, span);
    return spans;
  }
}

export class SecretStore {
  readonly #home: string;
  readonly #keychain: Keychain;
  readonly #values = new Map<string, string>();
  readonly #problems: string[] = [];
  #lastChange: Promise<void> = Promise.resolve();

  private constructor(home: string, keychain: Keychain) {
    this.#home = home;
    this.#keychain = keychain;
  }

  static async open(options: KeychainOptions): Promise<SecretStore> {
    const inFile = loadSecrets(options.home);
    const store = new SecretStore(options.home, await openKeychain(options));
    await store.#load();
    await store.#migrate(inFile);
    return store;
  }

  get values(): Record<string, string> {
    return Object.fromEntries(this.#values);
  }

  get problems(): readonly string[] {
    return this.#problems;
  }

  set(name: string, value: string): Promise<void> {
    return this.#change(`cannot save secret ${name}`, async () => {
      assertLongEnough(name, value);
      await this.#keychain.set(name, value);
      this.#dropFromFile((other) => other === name);
      this.#values.set(name, value);
    });
  }

  delete(name: string): Promise<void> {
    return this.#change(`cannot delete secret ${name}`, async () => {
      await this.#keychain.delete(name);
      this.#dropFromFile((other) => other === name);
      this.#values.delete(name);
    });
  }

  #change(failure: string, change: () => Promise<void>): Promise<void> {
    const done = this.#lastChange.then(change).catch((error: unknown) => {
      throw new Error(`${failure} (${this.#keychain.kind} keychain): ${errorMessage(error)}`);
    });
    this.#lastChange = done.catch(() => {});
    return done;
  }

  async #load(): Promise<void> {
    for (const name of await this.#keychain.list()) {
      const value = await this.#keychain.get(name);
      if (value === null) throw new Error(`the ${this.#keychain.kind} keychain lists secret ${name} but does not return it`);
      this.#values.set(name, value);
    }
  }

  // The file wins over the keychain: it has a value only if a move did not finish or the user edited the file later.
  async #migrate(inFile: Record<string, string>): Promise<void> {
    const moved = new Map<string, string>();
    for (const [name, value] of Object.entries(inFile)) {
      try {
        assertLongEnough(name, value);
        if (this.#values.get(name) !== value) await this.#keychain.set(name, value);
        if ((await this.#keychain.get(name)) !== value) throw new Error('the keychain did not return the same value');
        moved.set(name, value);
      } catch (error) {
        this.#problems.push(`secret ${name} stays in secrets.json: ${errorMessage(error)}`);
      }
      this.#values.set(name, value);
    }
    try {
      this.#dropFromFile((name, value) => moved.get(name) === value);
    } catch (error) {
      this.#problems.push(`cannot remove the moved secrets from secrets.json: ${errorMessage(error)}`);
    }
  }

  #dropFromFile(isObsolete: (name: string, value: string) => boolean): void {
    const inFile = Object.entries(loadSecrets(this.#home));
    const kept = inFile.filter(([name, value]) => !isObsolete(name, value));
    if (kept.length < inFile.length) saveSecrets(this.#home, Object.fromEntries(kept));
  }
}

function redactStored(node: unknown, redact: (text: string) => string): unknown {
  if (typeof node === 'string') return redact(node);
  if (node === null || typeof node !== 'object') return node;
  if (Array.isArray(node)) {
    let copy: unknown[] | undefined;
    for (let i = 0; i < node.length; i++) {
      const clean = redactStored(node[i], redact);
      if (clean !== node[i]) (copy ??= node.slice())[i] = clean;
    }
    return copy ?? node;
  }

  const record = node as Record<string, unknown>;
  const keys = Object.keys(record);
  let entries: [string, unknown][] | undefined;
  for (let i = 0; i < keys.length; i++) {
    const key = keys[i]!;
    const name = redact(key);
    const clean = redactStored(record[key], redact);
    if (name !== key || clean !== record[key]) {
      entries ??= Object.entries(record);
      entries[i] = [name, clean];
    }
  }
  // Rebuild in source order so later keys win collisions and __proto__ stays a data property.
  return entries ? Object.fromEntries(entries) : node;
}

function mapStrings<T>(value: T, map: (text: string) => string): T {
  const walk = (node: unknown): unknown => {
    if (typeof node === 'string') return map(node);
    if (Array.isArray(node)) return node.map(walk);
    if (node !== null && typeof node === 'object') return Object.fromEntries(Object.entries(node).map(([key, child]) => [map(key), walk(child)]));
    return node;
  };
  return walk(value) as T;
}
