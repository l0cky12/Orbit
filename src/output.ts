import type { Captured } from './process.js';
import type { Secrets } from './secrets.js';

export const OUTPUT_CUT = '\n[output cut]';

function clip(text: string, limitBytes: number): string {
  const bytes = Buffer.from(text);
  if (bytes.length <= limitBytes) return text;
  let end = limitBytes;
  while (end > 0 && (bytes.readUInt8(end) & 0xc0) === 0x80) end--;
  return bytes.toString('utf8', 0, end);
}

export function cut(text: string, limitBytes: number, mark: string): string {
  if (Buffer.byteLength(text) <= limitBytes) return text;
  return clip(clip(text, Math.max(0, limitBytes - Buffer.byteLength(mark))) + mark, limitBytes);
}

export function render(captured: Captured, limitBytes: number, secrets: Secrets): string {
  const text = captured.bytes.toString('utf8');
  const clean = captured.truncated ? secrets.redactCut(text.replace(/\uFFFD+$/, '')) : secrets.redact(text);
  return cut(captured.truncated ? clean + OUTPUT_CUT : clean, limitBytes, OUTPUT_CUT);
}
