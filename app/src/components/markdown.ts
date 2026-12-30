import { BARE_URL, domainOf, isYouTube, LINKED_URL, trimUrl } from "../core/links";
import { escapeHtml as escape } from "../lib/html";
import { artifactKind } from "./chat/artifact";
import { iconMarkup } from "./Icon";

const KEYWORDS =
  "async await break case class const def do else enum export false fn for from function if impl import in let match mod mut new None null pub return self struct true type use var while with yield";
const TOKEN = new RegExp(
  `(//[^\\n]*|#[^\\n\\[!][^\\n]*)|("(?:[^"\\\\\\n]|\\\\.){0,1000}"|'(?:[^'\\\\\\n]|\\\\.){0,1000}'|\`[^\`]*\`)|\\b(${KEYWORDS.split(" ").join("|")})\\b|\\b(\\d[\\d_.]*)\\b|\\b([A-Za-z_]\\w*)(?=\\()`,
  "g",
);
const CLASSES = ["comment", "string", "keyword", "number", "call"];

function highlight(code: string) {
  let out = "";
  let last = 0;
  for (const m of code.matchAll(TOKEN)) {
    const kind = CLASSES[m.slice(1).findIndex((g) => g !== undefined)];
    out += `${escape(code.slice(last, m.index))}<span class="tok-${kind}">${escape(m[0])}</span>`;
    last = m.index + m[0].length;
  }
  return out + escape(code.slice(last));
}

function pill(url: string, label: string | null, standalone: boolean) {
  const domain = escape(domainOf(url) ?? url);
  const named = label !== null && label !== url;
  if (isYouTube(url)) {
    const host = escape(new URL(url).hostname);
    const title = named && label.trim() ? escape(label) : host;
    const content = standalone ? `<span>${title}<small>${host}</small></span>` : title;
    return `<a class="youtube${standalone ? " youtube-card" : ""}" href="${escape(url)}" title="${escape(url)}" rel="noreferrer noopener" target="_blank">${content}</a>`;
  }
  return `<a class="cite" href="${escape(url)}" title="${escape(url)}"${named ? ` data-domain="${domain}"` : ""} rel="noreferrer noopener" target="_blank">${named ? escape(label) : domain}</a>`;
}

function inline(text: string, message = "") {
  const held: string[] = [];
  const release = (html: string) => html.replace(/\uE000(\d+)\uE000/g, (_, i: string) => held[Number(i)] ?? "");
  const hold = (html: string) => `\uE000${held.push(release(html)) - 1}\uE000`;
  let s = text.replace(/\uE000/g, hold).replace(/`([^`]+)`/g, (_, c: string) => hold(`<code>${escape(c)}</code>`));
  s = s.replace(LINKED_URL, (match, label: string, url: string) => hold(pill(url, label, match === message)));
  s = s.replace(BARE_URL, (found: string) => {
    const url = trimUrl(found);
    return hold(pill(url, null, url === message)) + found.slice(url.length);
  });
  s = escape(s)
    .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
    .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
    .replace(/~~(.+?)~~/g, "<del>$1</del>")
    .replace(/(^|\s)@([A-Z]\w+)/g, '$1<span class="mention">@$2</span>');
  return release(s);
}

const copyButton = () => `<button class="code-copy" data-action="copy-code">${iconMarkup("copy", 14)}<span>Copy</span></button>`;
function previewButton(lang: string) {
  const kind = artifactKind(lang);
  return kind ? `<button class="code-copy" data-action="preview-code" data-kind="${kind}">${iconMarkup("expand", 14)}<span>Preview</span></button>` : "";
}

function codeBlock(lang: string, code: string, controls: boolean) {
  return `<figure class="code"><figcaption><span>${escape(lang || "text")}</span>
    ${controls ? `<span class="code-actions">${previewButton(lang)}${copyButton()}</span>` : ""}</figcaption>
    <pre><code>${highlight(code)}</code></pre></figure>`;
}

const cells = (row: string) => row.trimEnd().replace(/^\||\|$/g, "").split("|").map((c) => c.trim());

function startsTable(head: string, next: string) {
  if (!next.startsWith("|")) return false;
  const markers = cells(next);
  return markers.length === cells(head).length && markers.every((marker) => /^:?-+:?$/.test(marker));
}

function table(rows: readonly string[]) {
  const [head = "", , ...body] = rows;
  const line = (row: string, tag: "th" | "td") => `<tr>${cells(row).map((c) => `<${tag}>${inline(c)}</${tag}>`).join("")}</tr>`;
  return `<div class="table-wrap"><table><thead>${line(head, "th")}</thead><tbody>${body.map((r) => line(r, "td")).join("")}</tbody></table></div>`;
}

interface Block {
  readonly test: RegExp;
  readonly singleLine?: boolean;
  readonly starts?: (line: string, next: string) => boolean;
  readonly html: (lines: readonly string[]) => string;
}

const BLOCKS: readonly Block[] = [
  { test: /^#{1,3} /, singleLine: true, html: ([l = ""]) => `<h4>${inline(l.replace(/^#+ /, ""))}</h4>` },
  { test: /^\|/, starts: startsTable, html: table },
  { test: /^> /, html: (ls) => `<blockquote>${ls.map((l) => inline(l.slice(2))).join("<br>")}</blockquote>` },
  { test: /^- \[[ x]\] /, html: (ls) =>
    `<ul class="tasks">${ls.map((l) => `<li data-done="${l[3] === "x"}">${inline(l.slice(6))}</li>`).join("")}</ul>` },
  { test: /^- /, html: (ls) => `<ul>${ls.map((l) => `<li>${inline(l.slice(2))}</li>`).join("")}</ul>` },
  { test: /^\d+\. /, html: (ls) => `<ol>${ls.map((l) => `<li>${inline(l.replace(/^\d+\. /, ""))}</li>`).join("")}</ol>` },
];

/** Everything from `source` is escaped, so the result is safe to insert as HTML. */
export function markdown(source: string, { controls = true } = {}): string {
  const message = controls ? source.trim() : "";
  const lines = source.split("\n");
  const out: string[] = [];
  let i = 0;
  const at = (n: number) => lines[n] ?? "";
  const blockAt = (n: number) => BLOCKS.find((b) => b.test.test(at(n)) && (!b.starts || b.starts(at(n), at(n + 1))));
  while (i < lines.length) {
    const line = at(i);
    if (!line.trim()) {
      i++;
      continue;
    }
    if (line.startsWith("```")) {
      const start = ++i;
      while (i < lines.length && !at(i).startsWith("```")) i++;
      out.push(codeBlock(line.slice(3).trim(), lines.slice(start, i).join("\n"), controls));
      i++;
      continue;
    }
    const start = i;
    const block = blockAt(i);
    if (block) {
      i++;
      while (!block.singleLine && i < lines.length && block.test.test(at(i))) i++;
      out.push(block.html(lines.slice(start, i)));
      continue;
    }
    while (i < lines.length && at(i).trim() && !at(i).startsWith("```") && !blockAt(i)) i++;
    out.push(`<p>${lines.slice(start, i).map((line) => inline(line, message)).join("<br>")}</p>`);
  }
  return out.join("");
}
