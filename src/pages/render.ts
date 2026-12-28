import MarkdownIt from 'markdown-it';
import type { Secrets } from '../secrets.js';
import { blockOf, BlockProblem, type Block } from './blocks.js';
import { chartHtml, kpiHtml } from './chart.js';
import { Diagrams, TIME_LIMIT_MS, type Drawing } from './diagrams.js';
import { escapeHtml } from './html.js';
import { SAFE_LINK, safeMarkdown } from './markdown.js';
import { PageError, type Page } from './store.js';
import { STYLE } from './style.js';

export type Theme = 'light' | 'dark' | 'auto';

/** A Page has no script of its own, so the policy allows none. It holds even if some text gets past the escaping. */
export const PAGE_POLICY = "default-src 'none'; style-src 'unsafe-inline'; img-src data:; base-uri 'none'; form-action 'none'";

const MAX_BLOCKS = 40;

type Drawings = ReadonlyMap<string, Drawing>;
type Fence = { info: string; content: string; line: number };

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
  const block = readBlock(info, content);
  return block === null || block instanceof BlockProblem ? codeHtml(content) : blockHtml(block, drawings);
};

function readBlock(info: string, content: string): Block | BlockProblem | null {
  try {
    return blockOf(info, content);
  } catch (error) {
    if (error instanceof BlockProblem) return error;
    throw error;
  }
}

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

function parse(content: string) {
  const tokens = markdown.parse(content, {});
  const fences: Fence[] = tokens.filter(({ type }) => type === 'fence').map(({ info, content: source, map }) => ({ info: info.trim(), content: source, line: (map?.[0] ?? 0) + 1 }));
  const blocks = fences.map((fence) => ({ fence, block: readBlock(fence.info, fence.content) }));
  const diagrams = blocks.flatMap(({ block }) => (block !== null && !(block instanceof BlockProblem) && block.kind === 'mermaid' ? [block.source] : []));
  return { tokens, blocks, diagrams };
}

type Parsed = ReturnType<typeof parse>;

export class PageRenderer {
  readonly #diagrams = new Diagrams();
  readonly #secrets: Pick<Secrets, 'redact'>;

  constructor(secrets: Pick<Secrets, 'redact'>) {
    this.#secrets = secrets;
  }

  /** What a Bot must change before the Page can be saved, or null. */
  async problemWith(content: string): Promise<string | null> {
    const parsed = parse(content);
    for (const { fence, block } of parsed.blocks) if (block instanceof BlockProblem) return `the ${fence.info} block on line ${fence.line} ${block.message}`;
    if (parsed.blocks.filter(({ block }) => block !== null).length > MAX_BLOCKS) return `a Page holds at most ${MAX_BLOCKS} charts, KPI rows and diagrams`;
    const drawings = await this.#diagrams.draw(parsed.diagrams, TIME_LIMIT_MS.save);
    for (const { fence } of parsed.blocks) {
      const drawing = drawings.get(fence.content);
      if (drawing && 'problem' in drawing) return `the ${fence.info} block on line ${fence.line} cannot be drawn: ${drawing.problem}`;
    }
    return this.#hidesSecret(parsed, drawings) ? 'it holds a stored secret, written so that Skydocked cannot remove it' : null;
  }

  async html({ title, content, version, updatedAt }: Page, theme: Theme = 'auto'): Promise<string> {
    const repeated = `# ${title}\n`;
    const { tokens, diagrams } = parse(content.startsWith(repeated) ? content.slice(repeated.length) : content);
    const body = bodyOf(tokens, await this.#diagrams.draw(diagrams, TIME_LIMIT_MS.show));
    const day = new Date(updatedAt).toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
    return this.#secrets.redact(`<!doctype html>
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
`);
  }

  markdown({ content }: Page): string {
    if (this.#hidesSecret(parse(content), new Map())) throw new PageError('refused', 'this Page holds a stored secret, written so that Skydocked cannot remove it from the Markdown. Export it as HTML.');
    return safeMarkdown(content);
  }

  /** The store removes a secret that is written plainly. An escape in Markdown or JSON hides one from it until the Page is drawn. */
  #hidesSecret({ tokens }: Parsed, drawings: Drawings): boolean {
    const body = bodyOf(tokens, drawings);
    return this.#secrets.redact(body) !== body;
  }
}

const bodyOf = (tokens: Parsed['tokens'], drawings: Drawings) => markdown.renderer.render(tokens, markdown.options, drawings);
