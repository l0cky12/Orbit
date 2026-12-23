const PLACEHOLDER = /\{\{secret:([A-Za-z0-9_]+)\}\}/g;
export const MIN_SECRET_LENGTH = 8;
const FORMS_PER_PATTERN = 16;
const BREAK = String.raw`(?:\s|\\+[nr])*`;
const BREAKS = new RegExp(BREAK, 'g');
const BREAK_AT = /\s|\\+(?:[nr]|$)/y;

type Form = { text: string; wraps: boolean };

function base64Cores(bytes: Buffer, encoding: 'base64' | 'base64url'): string[] {
  return [0, 1, 2].map((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString(encoding);
    return encoded.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
  });
}

function formsOf(value: string): Form[] {
  const bytes = Buffer.from(value);
  const hex = bytes.toString('hex');
  const lines = value.split(/\r?\n/).map((line) => line.trim()).filter((line) => line.length >= MIN_SECRET_LENGTH);
  const plain = [value, ...lines].flatMap((text) => [text, JSON.stringify(text).slice(1, -1), encodeURIComponent(text)]);
  const encoded = [...base64Cores(bytes, 'base64'), ...base64Cores(bytes, 'base64url'), hex, hex.toUpperCase()];
  return [...plain.map((text) => ({ text, wraps: false })), ...encoded.map((text) => ({ text, wraps: true }))];
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const patternOf = ({ text, wraps }: Form) => (wraps ? [...text].map(escapeRegExp).join(BREAK) : escapeRegExp(text));

function endsInside(text: string, start: number, form: Form): boolean {
  let matched = 0;
  for (let at = start; at < text.length; ) {
    if (text[at] === form.text[matched]) {
      matched++;
      at++;
      continue;
    }
    BREAK_AT.lastIndex = at;
    const gap = form.wraps && matched > 0 ? BREAK_AT.exec(text) : null;
    if (!gap) return false;
    at += gap[0].length;
  }
  return matched > 0;
}

export class Secrets {
  readonly #values: ReadonlyMap<string, string>;
  readonly #nameByForm = new Map<string, string>();
  readonly #forms: Form[] = [];
  #patterns: RegExp[] = [];

  constructor(injectable: Record<string, string>, redactOnly: Record<string, string> = {}) {
    this.#values = new Map(Object.entries(injectable));
    this.hide(injectable);
    this.hide(redactOnly);
  }

  hide(values: Record<string, string>): void {
    const forms = this.#forms;
    for (const [name, value] of Object.entries(values)) {
      if (value.length < MIN_SECRET_LENGTH) throw new Error(`secret ${name} is shorter than ${MIN_SECRET_LENGTH} characters, so it cannot be redacted safely`);
      for (const form of formsOf(value)) {
        if (this.#nameByForm.has(form.text)) continue;
        this.#nameByForm.set(form.text, name);
        forms.push(form);
      }
    }
    forms.sort((a, b) => b.text.length - a.text.length);
    this.#patterns = Array.from({ length: Math.ceil(forms.length / FORMS_PER_PATTERN) }, (_, index) => {
      const group = forms.slice(index * FORMS_PER_PATTERN, (index + 1) * FORMS_PER_PATTERN);
      return new RegExp(group.map(patternOf).join('|'), 'g');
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

  redact = (text: string): string =>
    this.#patterns.reduce((clean, pattern) => clean.replace(pattern, (match) => `[redacted:${this.#nameOf(match)}]`), text);

  #nameOf(match: string): string | undefined {
    return this.#nameByForm.get(match) ?? this.#nameByForm.get(match.replace(BREAKS, ''));
  }

  redactDeep = <T>(value: T): T => mapStrings(value, this.redact);

  redactCut(text: string): { clean: string; unfinished: string } {
    const redacted = this.redact(text);
    for (let start = Math.max(0, redacted.length - this.longestForm); start < redacted.length; start++) {
      if (this.#forms.some((form) => endsInside(redacted, start, form))) return { clean: redacted.slice(0, start), unfinished: redacted.slice(start) };
    }
    return { clean: redacted, unfinished: '' };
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
