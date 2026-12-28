import MarkdownIt from 'markdown-it';

export const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

const TAG = String.raw`<(?!https?://[^\s<>]*>)(?=[a-z/!?])`;
const IMAGE = String.raw`!+(?=\[)`;
const UNSAFE_LINK = String.raw`\][(:](?=\s*(?!https?://|mailto:|\s))`;
const UNSAFE = `${TAG}|${IMAGE}|${UNSAFE_LINK}`;

function inert(found: string): string {
  if (found === '<') return '&lt;';
  if (found === '](' || found === ']:') return `]\\${found[1]}`;
  /** An image becomes a link, because a viewer would load it and so tell its server that somebody reads the Page. */
  return /^!+$/.test(found) ? '' : found;
}

const reader = new MarkdownIt({ html: false, linkify: true });

/** A viewer that runs HTML and follows every link. */
const trusting = new MarkdownIt({ html: true });
trusting.validateLink = () => true;

const isInert = (content: string) =>
  trusting
    .parse(content, {})
    .flatMap((token) => [token, ...(token.children ?? [])])
    .every(({ type, ...token }) => !type.startsWith('html_') && type !== 'image' && SAFE_LINK.test(new Map(token.attrs).get('href') ?? 'https://'));

/**
 * Another Markdown viewer may run the HTML that Skydocked shows as text. This writes that HTML, and the links Skydocked refuses, so
 * that every viewer shows them as text too. Code keeps its characters unless the result would then hold something unsafe.
 */
export function safeMarkdown(content: string): string {
  const code = new Set<number>();
  const spans = new Set<string>();
  for (const { type, map, children } of reader.parse(content, {})) {
    if (map && type === 'fence') for (let line = map[0]; line < map[1]; line++) code.add(line);
    for (const child of children ?? []) if (child.type === 'code_inline' && /<|!\[|\][(:]/.test(child.content)) spans.add(`${child.markup}${child.content}${child.markup}`);
  }
  const kept = [...spans].sort((a, b) => b.length - a.length).map((span) => span.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
  const outsideCode = new RegExp([...kept, UNSAFE].join('|'), 'gi');
  const parts: { isCode: boolean; lines: string[] }[] = [];
  for (const [index, line] of content.split('\n').entries()) {
    const isCode = code.has(index);
    if (parts.at(-1)?.isCode === isCode) parts.at(-1)?.lines.push(line);
    else parts.push({ isCode, lines: [line] });
  }
  const safe = parts.map(({ isCode, lines }) => (isCode ? lines.join('\n') : lines.join('\n').replace(outsideCode, inert))).join('\n');
  return isInert(safe) ? safe : content.replace(new RegExp(UNSAFE, 'gi'), inert);
}
