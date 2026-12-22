import type { Captured } from './process.js';
import type { Secrets } from './secrets.js';

const OUTPUT_CUT = '\n[output cut]';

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

export const renderText = (text: string, limitBytes: number, secrets: Secrets): string => cut(secrets.redact(text), limitBytes, OUTPUT_CUT);

export function render(captured: Captured, limitBytes: number, secrets: Secrets): string {
  const text = captured.bytes.toString('utf8');
  if (!captured.truncated) return renderText(text, limitBytes, secrets);
  return cut(secrets.redactCut(text.replace(/\uFFFD+$/, '')).clean + OUTPUT_CUT, limitBytes, OUTPUT_CUT);
}
