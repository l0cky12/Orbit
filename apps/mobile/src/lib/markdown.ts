export type Span = { text: string; style?: 'strong' | 'emphasis' | 'code' | 'strike'; href?: string };
export type Block =
  | { kind: 'paragraph' | 'heading' | 'quote'; spans: Span[] }
  | { kind: 'item'; marker: string; depth: number; spans: Span[] }
  | { kind: 'code'; language: string; text: string }
  | { kind: 'rule' };

const INLINE = /`([^`]+)`|\*\*(.+?)\*\*|\[([^\]]+)\]\((https?:\/\/[^)\s]+)\)|~~(.+?)~~|(?<![\w*])\*([^*\s](?:[^*]*[^*\s])?)\*(?![\w*])/g;

export function parseInline(text: string): Span[] {
  const spans: Span[] = [];
  let last = 0;
  for (const match of text.matchAll(INLINE)) {
    if (match.index > last) spans.push({ text: text.slice(last, match.index) });
    const [whole, code, strong, label, href, strike, emphasis] = match;
    if (code !== undefined) spans.push({ text: code, style: 'code' });
    else if (strong !== undefined) spans.push({ text: strong, style: 'strong' });
    else if (label !== undefined && href !== undefined) spans.push({ text: label, href });
    else if (strike !== undefined) spans.push({ text: strike, style: 'strike' });
    else if (emphasis !== undefined) spans.push({ text: emphasis, style: 'emphasis' });
    last = match.index + whole.length;
  }
  if (last < text.length) spans.push({ text: text.slice(last) });
  return spans;
}

export function parseMarkdown(source: string): Block[] {
  const blocks: Block[] = [];
  const lines = source.replaceAll('\r\n', '\n').split('\n');
  let paragraph: string[] = [];
  const flush = () => {
    if (paragraph.length > 0) blocks.push({ kind: 'paragraph', spans: parseInline(paragraph.join('\n')) });
    paragraph = [];
  };
  for (let index = 0; index < lines.length; index += 1) {
    const line = lines[index] ?? '';
    const [, fence, language] = /^\s*(```+|~~~+)\s*(\S*)/.exec(line) ?? [];
    if (fence) {
      flush();
      const end = lines.findIndex((other, at) => at > index && other.trim() === fence);
      const stop = end === -1 ? lines.length : end;
      blocks.push({ kind: 'code', language: language ?? '', text: lines.slice(index + 1, stop).join('\n') });
      index = stop;
      continue;
    }
    const [, heading] = /^#{1,6}\s+(.+)$/.exec(line) ?? [];
    const [, quote] = /^>\s?(.*)$/.exec(line) ?? [];
    const [, indent = '', marker, item] = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.+)$/.exec(line) ?? [];
    if (/^\s*([-*_])(\s*\1){2,}\s*$/.test(line)) {
      flush();
      blocks.push({ kind: 'rule' });
    } else if (heading !== undefined) {
      flush();
      blocks.push({ kind: 'heading', spans: parseInline(heading) });
    } else if (quote !== undefined) {
      flush();
      blocks.push({ kind: 'quote', spans: parseInline(quote) });
    } else if (item !== undefined && marker !== undefined) {
      flush();
      blocks.push({ kind: 'item', marker: /\d/.test(marker) ? marker : '•', depth: Math.min(3, Math.floor(indent.length / 2)), spans: parseInline(item) });
    } else if (line.trim() === '') flush();
    else paragraph.push(line);
  }
  flush();
  return blocks;
}

/** The words as the app shows them, without the Markdown marks. */
export function plainTextOf(source: string): string {
  let text = '';
  let before: Block['kind'] | null = null;
  for (const block of parseMarkdown(source)) {
    if (before !== null) text += before === block.kind && (block.kind === 'item' || block.kind === 'quote') ? '\n' : '\n\n';
    if (block.kind === 'item') text += `${'  '.repeat(block.depth)}${block.marker} `;
    if (block.kind === 'rule') text += '---';
    else if (block.kind === 'code') text += block.text;
    else text += block.spans.map((span) => span.text).join('');
    before = block.kind;
  }
  return text;
}
