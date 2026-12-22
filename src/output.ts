import type { Captured } from './process.js';
import type { Secrets } from './secrets.js';

export function clip(text: string, limitBytes: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= limitBytes) return text;
  let end = limitBytes;
  while (end > 0 && (bytes.readUInt8(end) & 0xc0) === 0x80) end--;
  return bytes.toString('utf8', 0, end);
}

export function render(captured: Captured, limitBytes: number, secrets: Secrets): string {
  const text = captured.bytes.toString('utf8');
  const clean = captured.truncated ? secrets.redactCut(text.replace(/\uFFFD+$/, '')) : secrets.redact(text);
  const shown = clip(clean, limitBytes);
  return captured.truncated || shown !== clean ? `${shown}\n[output cut]` : shown;
}
