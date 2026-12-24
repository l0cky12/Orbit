const PLACEHOLDER = /\{\{secret:([A-Za-z0-9_]+)\}\}/g;
export const MIN_SECRET_LENGTH = 8;
const HEAD_LENGTH = 32;
const FORMS_PER_PATTERN = 16;
const MAX_OLD_HIDDEN = 10;
export const OLD_HIDDEN_MS = 2 * 60_000;
const BREAK = String.raw`(?:\s|\\+[nr])*`;
const BREAK_AT = /\s|\\+(?:[nr]|$)/y;

type Form = { name: string; text: string; wraps: boolean; borders: number[] };
type Span = { start: number; end: number; name: string };
type FormGroup = { forms: Form[]; heads: RegExp };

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
  readonly #values: ReadonlyMap<string, string>;
  readonly #permanent = new Map<string, string>();
  readonly #rotating = new Map<string, { value: string; until: number }[]>();
  #forms: Form[] = [];
  #groups: FormGroup[] = [];

  constructor(injectable: Record<string, string>, redactOnly: Record<string, string> = {}) {
    this.#values = new Map(Object.entries(injectable));
    this.hide(injectable);
    this.hide(redactOnly);
  }

  hide(values: Record<string, string>): void {
    for (const [name, value] of Object.entries(values)) {
      assertLongEnough(name, value);
      if (!this.#permanent.has(value)) this.#permanent.set(value, name);
    }
    this.#compile();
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
    const permanent = [...this.#permanent].flatMap(([value, name]) => formsOf(name, value));
    const rotating = [...this.#rotating].flatMap(([name, values]) => values.flatMap(({ value }) => formsOf(name, value)));
    const byText = new Map<string, Form>();
    for (const form of [...permanent, ...rotating]) {
      if (!byText.has(form.text)) byText.set(form.text, form);
    }
    const forms = [...byText.values()].sort((a, b) => b.text.length - a.text.length);
    this.#forms = forms;
    this.#groups = Array.from({ length: Math.ceil(forms.length / FORMS_PER_PATTERN) }, (_, index) => {
      const group = forms.slice(index * FORMS_PER_PATTERN, (index + 1) * FORMS_PER_PATTERN);
      return { forms: group, heads: new RegExp(group.map(headOf).join('|')) };
    });
  }

  get longestForm(): number {
    return 2 * (this.#forms[0]?.text.length ?? 0);
  }

  get names(): string[] {
    return [...this.#values.keys()];
  }

  mentionedIn(value: unknown): string[] {
    return [...new Set([...JSON.stringify(value ?? null).matchAll(PLACEHOLDER)].map((match) => match[1] ?? ''))];
  }

  inject<T>(value: T): T {
    return mapStrings(value, (text) =>
      text.replace(PLACEHOLDER, (_, name: string) => {
        const secret = this.#values.get(name);
        if (secret === undefined) throw new Error(`unknown secret ${name}`);
        return secret;
      }),
    );
  }

  redact = (text: string): string => replaceSpans(text, this.#spansIn(text));

  redactDeep = <T>(value: T): T => mapStrings(value, this.redact);

  redactCut(text: string): { clean: string; unfinished: string } {
    const tail = Math.max(0, text.length - this.longestForm);
    const unfinished = this.#forms.reduce((first, form) => Math.min(first, scan(text, tail, form).unfinished), text.length);
    const spans = this.#spansIn(text);
    const cut = spans.find(({ start, end }) => start < unfinished && unfinished < end)?.start ?? unfinished;
    return { clean: replaceSpans(text.slice(0, cut), spans.filter(({ end }) => end <= cut)), unfinished: text.slice(cut) };
  }

  #spansIn(text: string): Span[] {
    const found = this.#groups.flatMap(({ forms, heads }) => {
      const first = text.search(heads);
      return first === -1 ? [] : forms.flatMap((form) => scan(text, first, form).whole);
    });
    const spans: Span[] = [];
    for (const span of found.sort((a, b) => a.start - b.start || b.end - a.end)) addSpan(spans, span);
    return spans;
  }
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
