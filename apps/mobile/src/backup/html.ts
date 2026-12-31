import { parseMarkdown, type Block, type Span } from '../lib/markdown';
import { fileTime, safeName, type ExportFile } from './export';
import type { Conversation } from './items';
import { entryFor, type Entry, type Line, type Part } from './transcript';

const ENTITIES: Record<string, string> = { '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' };
const escapeHtml = (text: string): string => text.replace(/[&<>"']/g, (character) => ENTITIES[character] ?? character);

/** The page runs no script, loads nothing and sends no form, even if a message gets past the escaping. */
const POLICY = "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'";

const STYLE = `
:root { color-scheme: light dark; --soft: light-dark(#646464, #acacac); --line: light-dark(#e8e8e8, #2b2b2b); --code: light-dark(#f7f7f7, #161616); }
body { max-width: 760px; margin: 0 auto; padding: 40px 20px 80px; background: light-dark(#fff, #121212); color: light-dark(#1c1c1c, #f5f5f5); font: 15px/23px system-ui, sans-serif; overflow-wrap: anywhere; }
h1 { margin: 0; font-size: 26px; line-height: 34px; }
header { margin-bottom: 28px; }
header p::before {
  content: "";
  display: inline-block;
  width: 16px;
  height: 16px;
  vertical-align: -3px;
  margin-right: 4px;
  background: light-dark(#583ddd, #b7a8ff);
  clip-path: path("M12 2.2A7.04 7.04 0 1 0 15.04 8V4L12.48 6Q11.04 5.44 9.44 6L7 4.16V8Q7 10 8.8 11C4.16 12 3.2 7.84 4.96 5.12Q7.04 2.24 12 2.2Z");
}
h2, h3, p, ul, pre, blockquote { margin: 0; }
header p, .status, .aside, h2 { color: var(--soft); font-size: 13px; }
h2 { font-weight: 600; }
h3 { font-size: inherit; }
article { margin-top: 14px; padding: 12px 16px; border: 1px solid var(--line); border-radius: 14px; }
article[data-from="user"] { background: light-dark(#f5f5f5, #1f1f1f); }
article > * + * { margin-top: 8px; }
.aside { margin-top: 14px; text-align: center; }
ul { padding: 0; list-style: none; }
a { color: light-dark(#1a7bf0, #458dfa); }
blockquote { padding-left: 11px; border-left: 2px solid var(--line); color: var(--soft); }
pre, code { font: 13px/19px ui-monospace, monospace; }
pre { padding: 10px 12px; border: 1px solid var(--line); border-radius: 10px; background: var(--code); white-space: pre-wrap; }
hr { border: 0; border-top: 1px solid var(--line); }
`;

const TAGS = { strong: 'strong', emphasis: 'em', code: 'code', strike: 's' } as const;

function spanHtml({ text, style, href }: Span): string {
  const words = escapeHtml(text).replaceAll('\n', '<br>');
  const styled = style ? `<${TAGS[style]}>${words}</${TAGS[style]}>` : words;
  return href ? `<a href="${escapeHtml(href)}" rel="noreferrer noopener">${styled}</a>` : styled;
}

const spansHtml = (spans: readonly Span[]) => spans.map(spanHtml).join('');

function blockHtml(block: Block): string {
  switch (block.kind) {
    case 'paragraph':
      return `<p>${spansHtml(block.spans)}</p>`;
    case 'heading':
      return `<h3>${spansHtml(block.spans)}</h3>`;
    case 'quote':
      return `<blockquote>${spansHtml(block.spans)}</blockquote>`;
    case 'item':
      return `<p style="margin-left:${block.depth * 20}px">${escapeHtml(block.marker)} ${spansHtml(block.spans)}</p>`;
    case 'code':
      return `<pre>${escapeHtml(block.text)}</pre>`;
    case 'rule':
      return '<hr>';
  }
}

function lineHtml({ text, isDone, output }: Line): string {
  const box = isDone === undefined ? '' : `<span role="img" aria-label="${isDone ? 'Done' : 'Not done'}">${isDone ? '☑' : '☐'}</span> `;
  return `<li>${box}${escapeHtml(text)}${output ? `<pre>${escapeHtml(output)}</pre>` : ''}</li>`;
}

function partHtml(part: Part): string {
  switch (part.kind) {
    case 'markdown':
      return parseMarkdown(part.text).map(blockHtml).join('\n');
    case 'text':
      return `<p>${escapeHtml(part.text)}</p>`;
    case 'quote':
      return `<blockquote>${escapeHtml(part.text)}</blockquote>`;
    case 'code':
      return `<pre>${escapeHtml(part.text)}</pre>`;
    case 'status':
      return `<p class="status">${escapeHtml(part.text)}</p>`;
    case 'list':
      return `<ul>${part.lines.map(lineHtml).join('')}</ul>`;
  }
}

const entryHtml = (entry: Entry): string =>
  entry.kind === 'aside'
    ? `<p class="aside">${escapeHtml(entry.text)}</p>`
    : `<article data-from="${entry.from}"><h2>${escapeHtml(entry.heading)}</h2>\n${entry.parts.map(partHtml).join('\n')}</article>`;

/** One conversation as a page that needs no other file. Every text goes through `escapeHtml`. */
export function htmlFile({ bot, items }: Conversation, now = new Date()): ExportFile {
  const entry = entryFor(bot.name);
  const name = escapeHtml(bot.name);
  const day = now.toLocaleDateString('en-US', { month: 'long', day: 'numeric', year: 'numeric' });
  const text = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${POLICY}">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${name} · Skydocked conversation</title>
<style>${STYLE}</style>
</head>
<body>
<header><h1>${name}</h1><p>Exported from Skydocked on ${day}</p></header>
<main>
${items.map((item) => entryHtml(entry(item))).join('\n')}
</main>
</body>
</html>
`;
  return { name: `skydocked-${safeName(bot.name)}-${fileTime(now)}.html`, text };
}
