const PLACEHOLDER = /\{\{secret:([A-Za-z0-9_]+)\}\}/g;
export const MIN_SECRET_LENGTH = 8;
const HEAD_LENGTH = 32;
const FORMS_PER_PATTERN = 16;
const MAX_OLD_HIDDEN = 10;
const BREAK = String.raw`(?:\s|\\+[nr])*`;
const BREAK_AT = /\s|\\+(?:[nr]|$)/y;

type Form = { name: string; text: string; wraps: boolean; borders: number[] };
type Match = { start: number; end: number; whole: boolean };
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

function search(text: string, from: number, { text: wanted, wraps, borders }: Form): Match | null {
  const places: number[] = [];
  let used = 0;
  let matched = 0;
  let at = from;
  const match = (whole: boolean): Match => ({ start: places[(used - matched) % wanted.length] ?? at, end: at, whole });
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
    if (matched === wanted.length) return match(true);
  }
  return matched > 0 ? match(false) : null;
}

function redactForms(text: string, { forms, heads }: FormGroup): string {
  const first = text.search(heads);
  if (first === -1) return text;
  let clean = '';
  let copied = 0;
  let found = forms.map((form) => ({ form, match: search(text, first, form) }));
  for (;;) {
    found = found.filter(({ match }) => match?.whole);
    const next = found.reduce<(typeof found)[number] | null>((best, one) => (best?.match && one.match && best.match.start <= one.match.start ? best : one), null);
    if (!next?.match) return clean + text.slice(copied);
    const { start, end } = next.match;
    clean += `${text.slice(copied, start)}[redacted:${next.form.name}]`;
    copied = end;
    found = found.map((one) => (one.match && one.match.start < end ? { form: one.form, match: search(text, end, one.form) } : one));
  }
}

export class Secrets {
  readonly #values: ReadonlyMap<string, string>;
  readonly #permanent = new Map<string, string>();
  readonly #rotating = new Map<string, string[]>();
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
    this.#rotating.set(name, [...new Set([...values, ...known])].slice(0, values.length + MAX_OLD_HIDDEN));
    if (values.some((value) => !known.includes(value))) this.#compile();
  }

  #compile(): void {
    const permanent = [...this.#permanent].flatMap(([value, name]) => formsOf(name, value));
    const rotating = [...this.#rotating].flatMap(([name, values]) => values.flatMap((value) => formsOf(name, value)));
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

  redact = (text: string): string => this.#groups.reduce(redactForms, text);

  redactDeep = <T>(value: T): T => mapStrings(value, this.redact);

  redactCut(text: string): { clean: string; unfinished: string } {
    const redacted = this.redact(text);
    const tail = Math.max(0, redacted.length - this.longestForm);
    const cut = Math.min(redacted.length, ...this.#forms.map((form) => search(redacted, tail, form)?.start ?? redacted.length));
    return { clean: redacted.slice(0, cut), unfinished: redacted.slice(cut) };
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
