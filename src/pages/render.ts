import MarkdownIt from 'markdown-it';
import { blockOf, BlockProblem, type Block } from './blocks.js';
import { chartHtml, escapeHtml, kpiHtml } from './chart.js';
import type { Diagrams, Drawing } from './diagrams.js';
import type { Page } from './store.js';
import { STYLE } from './style.js';

export type Theme = 'light' | 'dark' | 'auto';

/** A Page has no script of its own, so the policy allows none. It holds even if some text gets past the escaping. */
export const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

const MAX_BLOCKS = 40;
const SAFE_LINK = /^(?:https?:\/\/|mailto:)/i;

type Drawings = ReadonlyMap<string, Drawing>;

/** `html: false` turns every tag in a Page into text, so the only tags in the result are the ones made in this folder and by markdown-it. */
const markdown = new MarkdownIt({ html: false, linkify: true });
markdown.validateLink = (url) => SAFE_LINK.test(url.trim());

markdown.core.ruler.push('task_boxes', ({ tokens }) => {
  for (const [index, { children }] of tokens.entries()) {
    const first = children?.[0];
    if (first?.type === 'text' && tokens[index - 2]?.type === 'list_item_open') first.content = first.content.replace(/^\[([ x])\] /i, (_, mark: string) => (mark === ' ' ? '☐ ' : '☑ '));
  }
});

const { rules } = markdown.renderer;
rules.link_open = (tokens, index, options, _, self) => {
  tokens[index]?.attrSet('target', '_blank');
  tokens[index]?.attrSet('rel', 'noreferrer noopener');
  return self.renderToken(tokens, index, options);
};
rules.image = (tokens, index) => {
  const token = tokens[index];
  const url = String(token?.attrGet('src') ?? '');
  return `<a href="${escapeHtml(url)}" target="_blank" rel="noreferrer noopener">${escapeHtml(token?.content || url)}</a>`;
};
rules.table_open = () => '<div class="table"><table>\n';
rules.table_close = () => '</table></div>\n';
rules.fence = (tokens, index, _, drawings: Drawings) => {
  const { info = '', content = '' } = tokens[index] ?? {};
  try {
    const block = blockOf(info, content);
    return block ? blockHtml(block, drawings) : codeHtml(content);
  } catch (error) {
    if (!(error instanceof BlockProblem)) throw error;
    return codeHtml(content);
  }
};

const codeHtml = (code: string) => `<pre><code>${escapeHtml(code)}</code></pre>\n`;

function blockHtml(block: Block, drawings: Drawings): string {
  switch (block.kind) {
    case 'chart':
      return chartHtml(block.chart);
    case 'kpi':
      return kpiHtml(block.kpi);
    case 'mermaid':
      return drawingHtml(block.source, drawings.get(block.source));
  }
}

function drawingHtml(source: string, drawing: Drawing | undefined): string {
  if (!drawing || 'problem' in drawing) return `${codeHtml(source)}<p class="problem">This diagram cannot be drawn.</p>\n`;
  const image = (theme: 'light' | 'dark') => `<img class="in-${theme}" src="${drawing[theme]}" alt="Diagram. Its source is below.">`;
  return `<figure class="drawing"><div class="scroll">${image('light')}${image('dark')}</div><details><summary>Show source</summary>${codeHtml(source)}</details></figure>\n`;
}

const fencesIn = (content: string) => markdown.parse(content, {}).filter(({ type }) => type === 'fence');

const diagramsIn = (content: string) => fencesIn(content).flatMap(({ info, content: source }) => (/^\s*mermaid\b/i.test(info) ? [source] : []));

/** What a Bot must change before the Page can be saved, or null. */
export async function problemWith(content: string, diagrams: Diagrams): Promise<string | null> {
  const fences = fencesIn(content);
  const sources: string[] = [];
  let blocks = 0;
  for (const { info, content: source, map } of fences) {
    const place = `the ${info.trim()} block on line ${(map?.[0] ?? 0) + 1}`;
    try {
      const block = blockOf(info, source);
      if (block && ++blocks > MAX_BLOCKS) return `a Page holds at most ${MAX_BLOCKS} charts, KPI rows and diagrams`;
      if (block?.kind === 'mermaid') sources.push(source);
    } catch (error) {
      if (error instanceof BlockProblem) return `${place} ${error.message}`;
      throw error;
    }
  }
  for (const drawing of (await diagrams.draw(sources)).values()) {
    if ('problem' in drawing) return `a mermaid block cannot be drawn: ${drawing.problem}`;
  }
  return null;
}

export async function pageHtml({ title, content, version, updatedAt }: Page, diagrams: Diagrams, theme: Theme = 'auto'): Promise<string> {
  const repeated = `# ${title}\n`;
  const body = markdown.render(content.startsWith(repeated) ? content.slice(repeated.length) : content, await diagrams.draw(diagramsIn(content)));
  const day = new Date(updatedAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  return `<!doctype html>
<html lang="en" data-theme="${theme}">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${PAGE_POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="referrer" content="no-referrer">
<title>${escapeHtml(title)}</title>
<style>${STYLE}</style>
</head>
<body>
<main>
<header><h1>${escapeHtml(title)}</h1><p>Version ${version} · ${escapeHtml(day)}</p></header>
${body}</main>
</body>
</html>
`;
}

const TAG = String.raw`<(?!https?://[^\s<>]*>)(?=[a-z/!?])`;
const UNSAFE_LINK = /\](\(|:)(?=\s*(?!https?:\/\/|mailto:|\s))/gi;
const withoutUnsafeLinks = (text: string) => text.replace(UNSAFE_LINK, String.raw`]\$1`);

/** A viewer that runs HTML and follows every link. */
const trusting = new MarkdownIt({ html: true });
trusting.validateLink = () => true;

const isInert = (content: string) =>
  trusting
    .parse(content, {})
    .flatMap((token) => [token, ...(token.children ?? [])])
    .every((token) => !token.type.startsWith('html_') && SAFE_LINK.test(token.attrGet('href') ?? token.attrGet('src') ?? 'https://'));

/**
 * Another Markdown viewer may run the HTML that Orbit shows as text. This writes that HTML, and the links Orbit refuses, so
 * that every viewer shows them as text too. Code keeps its characters unless the result would then hold a tag or an unsafe link.
 */
export function safeMarkdown(content: string): string {
  const code = new Set<number>();
  const spans = new Set<string>();
  for (const { type, map, children } of markdown.parse(content, {})) {
    if (map && type === 'fence') for (let line = map[0]; line < map[1]; line++) code.add(line);
    for (const child of children ?? []) if (child.type === 'code_inline' && child.content.includes('<')) spans.add(`${child.markup}${child.content}${child.markup}`);
  }
  const kept = [...spans].sort((a, b) => b.length - a.length).map((span) => span.replace(/[.*+?^${}()|[\]\\]/g, String.raw`\$&`));
  const tagOutsideCode = new RegExp([...kept, TAG].join('|'), 'gi');
  const parts: { isCode: boolean; lines: string[] }[] = [];
  for (const [index, line] of content.split('\n').entries()) {
    const isCode = code.has(index);
    if (parts.at(-1)?.isCode === isCode) parts.at(-1)?.lines.push(line);
    else parts.push({ isCode, lines: [line] });
  }
  const safe = parts
    .map(({ isCode, lines }) => (isCode ? lines.join('\n') : withoutUnsafeLinks(lines.join('\n').replace(tagOutsideCode, (found) => (found === '<' ? '&lt;' : found)))))
    .join('\n');
  return isInert(safe) ? safe : withoutUnsafeLinks(content.replace(new RegExp(TAG, 'gi'), '&lt;'));
}
