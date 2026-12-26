import { createHmac } from 'node:crypto';
import { z } from 'zod';

const ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const NOT_A_KEY = 'is not a 2FA setup key. Paste the letters and numbers that the site shows under its QR code, or an otpauth:// link';

export const Totp = z.object({
  secret: z.string().regex(/^[A-Z2-7]{8,}$/),
  algorithm: z.enum(['sha1', 'sha256', 'sha512']),
  digits: z.number().int().min(6).max(8),
  period: z.number().int().min(10).max(300),
});
export type Totp = z.infer<typeof Totp>;

function fromBase32(text: string): Buffer {
  const bytes: number[] = [];
  let bits = 0;
  let held = 0;
  for (const letter of text) {
    held = (held << 5) | ALPHABET.indexOf(letter);
    bits += 5;
    if (bits < 8) continue;
    bits -= 8;
    bytes.push(held >>> bits);
    held &= (1 << bits) - 1;
  }
  return Buffer.from(bytes);
}

const normalSecret = (text: string) => text.toUpperCase().replace(/[\s-]/g, '').replace(/=+$/, '');

function fieldsOf(text: string): Record<string, unknown> | null {
  if (!/^otpauth:/i.test(text)) return { secret: normalSecret(text), algorithm: 'sha1', digits: 6, period: 30 };
  if (!URL.canParse(text)) return null;
  const { host, searchParams } = new URL(text);
  if (host.toLowerCase() !== 'totp') return null;
  return {
    secret: normalSecret(searchParams.get('secret') ?? ''),
    algorithm: (searchParams.get('algorithm') ?? 'sha1').toLowerCase().replace('-', ''),
    digits: Number(searchParams.get('digits') ?? 6),
    period: Number(searchParams.get('period') ?? 30),
  };
}

/** What a site or an export gives: a setup key in base32, or an otpauth:// link. */
export const TotpText = z
  .string()
  .max(2_000)
  .transform((text, context): Totp => {
    const parsed = Totp.safeParse(fieldsOf(text.trim()));
    if (parsed.success) return parsed.data;
    context.addIssue({ code: 'custom', message: NOT_A_KEY });
    return z.NEVER;
  });

export type TotpCode = { code: string; secondsLeft: number; period: number };

/** RFC 6238. */
export function totpCode({ secret, algorithm, digits, period }: Totp, now = Date.now()): TotpCode {
  const seconds = Math.floor(now / 1_000);
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(seconds / period)));
  const digest = createHmac(algorithm, fromBase32(secret)).update(counter).digest();
  const offset = digest.readUInt8(digest.length - 1) & 0xf;
  const number = (digest.readUInt32BE(offset) & 0x7fff_ffff) % 10 ** digits;
  return { code: String(number).padStart(digits, '0'), secondsLeft: period - (seconds % period), period };
}
