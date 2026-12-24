import { z } from 'zod';

export const MEMORY_CATEGORIES = ['user_profile', 'world', 'behavior', 'workstream'] as const;
export type MemoryCategory = (typeof MEMORY_CATEGORIES)[number];

export const FactText = z.string().trim().min(1).max(500);
export const Category = z.enum(MEMORY_CATEGORIES);
export const Subject = z.string().trim().min(1).max(80);

export const oneLine = (text: string) => text.replace(/\s+/g, ' ').trim();

export const normalized = (text: string) =>
  oneLine(text.normalize('NFKC').toLowerCase()).replace(/[\s.,;!]+$/, '');

export const factKey = (text: string, subject: string | null) => `${normalized(subject ?? '')}\n${normalized(text)}`;

const LABELS = String.raw`pass(?:word|wd|phrase|code)s?|pwd|pin(?: (?:code|number))?|api[ _-]?keys?|(?:secret|private|access|encryption)[ _-]?keys?|(?:client|app)[ _-]secrets?|(?:(?:access|auth|api|bearer|refresh|session)[ _-]?)?tokens?|recovery codes?|cvv2?|cvc|security code`;
const ALREADY_HIDDEN = String.raw`\[redacted:|\{\{secret:`;
const NOT_A_VALUE = String.raw`(?:in|on|at|by|with|from|under|inside|behind|stored|kept|saved|managed|handled|shared|written|not|never|always|only|no|the|a|an|to|too|needed|required|changed|rotated|reset|expired|different|unknown|hidden|protected|set|due|valid|also|now|still)\b`;

const SECRET_SHAPES: ReadonlyArray<[what: string, shape: RegExp]> = [
  ['a private key', /-----BEGIN [A-Z ]*PRIVATE KEY/],
  ['an API key or token', /\b(?:[sr]k[-_](?=[\w-]*\d)|gh[opsur]_|github_pat_|glpat-|xox[a-z]-|xai-|npm_|hf_|ya29\.)[\w-]{12,}/],
  ['an API key or token', /\b(?:(?:AKIA|ASIA)[0-9A-Z]{16}\b|AIza[\w-]{30,})/],
  ['an API key or token', /\beyJ[\w-]{8,}\.eyJ[\w-]{8,}/],
  ['an API key or token', /\bbearer\s+(?=\S*\d)[\w.~+/-]{16,}/i],
  ['an API key or token', /(?<![\w/=-])(?=[\w-]*[a-z])(?=[\w-]*[A-Z])(?=[\w-]*\d)[\w-]{32,}/],
  ['a password', new RegExp(String.raw`\b[a-z][a-z0-9+.-]*://[^\s/:@]+:(?!${ALREADY_HIDDEN})[^\s/@]+@`, 'i')],
  [
    'a password, key or token',
    new RegExp(String.raw`\b(?:${LABELS})\b['")]*(?:\s+(?:for|to|of|on)\s+[^.;:=]{1,60}?)?(?:\s*[:=]+\s*|\s+(?:is|was|are)\s*:?\s+)(?!['"]?(?:${ALREADY_HIDDEN}|${NOT_A_VALUE}))\S`, 'i'),
  ],
  ['a password, key or token', new RegExp(String.raw`\b(?:${LABELS})\s+(?!${ALREADY_HIDDEN})(?=\S*\d)(?=\S*[a-z])\S{6,}`, 'i')],
  ['a PIN', /\bpin(?: (?:code|number))?\s+\d{4,8}\b/i],
];

const CARD = /(?<!\d)(?=([2-6](?:\d{12,18}|\d{3}(?:[\s.-]{1,3}\d{4}){2}[\s.-]{1,3}\d{1,7}|\d{3}[\s.-]{1,3}\d{6}[\s.-]{1,3}\d{4,5}))(?!\d))/g;

function passesLuhn(digits: string): boolean {
  const sum = [...digits].reverse().reduce((total, digit, index) => {
    const value = Number(digit) * (index % 2 === 0 ? 1 : 2);
    return total + (value > 9 ? value - 9 : value);
  }, 0);
  return sum % 10 === 0;
}

export function secretIn(text: string): string | null {
  const plain = text.normalize('NFKC').replace(/\p{Cf}/gu, '');
  if ([...plain.matchAll(CARD)].some(([, digits = '']) => passesLuhn(digits.replace(/\D/g, '')))) return 'a payment card number';
  return SECRET_SHAPES.find(([, shape]) => shape.test(plain))?.[0] ?? null;
}
