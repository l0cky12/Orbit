const PLACEHOLDER = /\{\{secret:([A-Za-z0-9_]+)\}\}/g;
const MIN_SECRET_LENGTH = 8;

function base64Cores(bytes: Buffer, encoding: 'base64' | 'base64url'): string[] {
  return [0, 1, 2].map((offset) => {
    const encoded = Buffer.concat([Buffer.alloc(offset), bytes]).toString(encoding);
    return encoded.slice(Math.ceil((offset * 8) / 6), Math.floor(((offset + bytes.length) * 8) / 6));
  });
}

function encodings(value: string): string[] {
  const bytes = Buffer.from(value);
  const hex = bytes.toString('hex');
  return [
    value,
    JSON.stringify(value).slice(1, -1),
    encodeURIComponent(value),
    ...base64Cores(bytes, 'base64'),
    ...base64Cores(bytes, 'base64url'),
    hex,
    hex.toUpperCase(),
  ];
}

const escapeRegExp = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

export class Secrets {
  readonly #values: ReadonlyMap<string, string>;
  readonly #nameByForm = new Map<string, string>();
  readonly #pattern: RegExp | null;
  readonly longestForm: number;

  constructor(injectable: Record<string, string>, redactOnly: Record<string, string> = {}) {
    this.#values = new Map(Object.entries(injectable));
    for (const [name, value] of [...Object.entries(injectable), ...Object.entries(redactOnly)]) {
      if (value.length < MIN_SECRET_LENGTH) throw new Error(`secret ${name} is shorter than ${MIN_SECRET_LENGTH} characters, so it cannot be redacted safely`);
      for (const form of encodings(value)) this.#nameByForm.set(form, name);
    }
    const forms = [...this.#nameByForm.keys()].sort((a, b) => b.length - a.length);
    this.#pattern = forms.length > 0 ? new RegExp(forms.map(escapeRegExp).join('|'), 'g') : null;
    this.longestForm = forms[0]?.length ?? 0;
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

  redact = (text: string): string => (this.#pattern ? text.replace(this.#pattern, (form) => `[redacted:${this.#nameByForm.get(form)}]`) : text);

  redactDeep<T>(value: T): T {
    return mapStrings(value, this.redact);
  }

  redactCut(text: string): string {
    const redacted = this.redact(text);
    let partial = 0;
    for (const form of this.#nameByForm.keys()) {
      for (let length = Math.min(form.length - 1, redacted.length); length > partial; length--) {
        if (redacted.endsWith(form.slice(0, length))) partial = length;
      }
    }
    return partial > 0 ? redacted.slice(0, -partial) : redacted;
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
