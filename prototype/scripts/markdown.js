(function () {
  const escape = (s) =>
    String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);

  const KEYWORDS =
    "async await break case class const def do else enum export false fn for from function if impl import in let match mod mut new None null pub return self struct true type use var while with yield";
  const TOKEN = new RegExp(
    `(//[^\\n]*|#[^\\n\\[!][^\\n]*)|("(?:[^"\\\\\\n]|\\\\.)*"|'(?:[^'\\\\\\n]|\\\\.)*'|\`[^\`]*\`)|\\b(${KEYWORDS.split(" ").join("|")})\\b|\\b(\\d[\\d_.]*)\\b|\\b([A-Za-z_]\\w*)(?=\\()`,
    "g",
  );
  const CLASSES = ["comment", "string", "keyword", "number", "call"];

  function highlight(code) {
    let out = "";
    let last = 0;
    for (const m of code.matchAll(TOKEN)) {
      const kind = CLASSES[m.slice(1).findIndex((g) => g !== undefined)];
      out += `${escape(code.slice(last, m.index))}<span class="tok-${kind}">${escape(m[0])}</span>`;
      last = m.index + m[0].length;
    }
    return out + escape(code.slice(last));
  }

  function inline(text) {
    const held = [];
    const hold = (html) => `\u0000${held.push(html) - 1}\u0000`;
    let s = text.replace(/`([^`]+)`/g, (_, c) => hold(`<code>${escape(c)}</code>`));
    s = s.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, (_, label, url) =>
      hold(`<a href="${escape(url)}" rel="noreferrer noopener" target="_blank">${escape(label)}</a>`));
    s = escape(s)
      .replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>")
      .replace(/(^|[\s(])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>")
      .replace(/~~(.+?)~~/g, "<del>$1</del>")
      .replace(/(^|\s)@([A-Z]\w+)/g, '$1<span class="mention">@$2</span>');
    return s.replace(/\u0000(\d+)\u0000/g, (_, i) => held[i]);
  }

  function codeBlock(lang, code) {
    return `<figure class="code"><figcaption><span>${escape(lang || "text")}</span>
      <button class="code-copy" data-action="copy-code">${Skydocked.icon("copy", 14)}<span>Copy</span></button></figcaption>
      <pre><code>${highlight(code)}</code></pre></figure>`;
  }

  function table(rows) {
    const cells = (row) => row.replace(/^\||\|$/g, "").split("|").map((c) => inline(c.trim()));
    const [head, , ...body] = rows;
    const line = (row, tag) => `<tr>${cells(row).map((c) => `<${tag}>${c}</${tag}>`).join("")}</tr>`;
    return `<div class="table-wrap"><table><thead>${line(head, "th")}</thead><tbody>${body.map((r) => line(r, "td")).join("")}</tbody></table></div>`;
  }

  const BLOCKS = [
    { test: /^#{1,3} /, take: /^#{1,3} /, one: true, html: ([l]) => `<h4>${inline(l.replace(/^#+ /, ""))}</h4>` },
    { test: /^\|/, take: /^\|/, html: table },
    { test: /^> /, take: /^> /, html: (ls) => `<blockquote>${ls.map((l) => inline(l.slice(2))).join("<br>")}</blockquote>` },
    { test: /^- \[[ x]\] /, take: /^- \[[ x]\] /, html: (ls) =>
      `<ul class="tasks">${ls.map((l) => `<li data-done="${l[3] === "x"}">${inline(l.slice(6))}</li>`).join("")}</ul>` },
    { test: /^- /, take: /^- /, html: (ls) => `<ul>${ls.map((l) => `<li>${inline(l.slice(2))}</li>`).join("")}</ul>` },
    { test: /^\d+\. /, take: /^\d+\. /, html: (ls) => `<ol>${ls.map((l) => `<li>${inline(l.replace(/^\d+\. /, ""))}</li>`).join("")}</ol>` },
  ];

  Skydocked.markdown = function (source) {
    const lines = source.split("\n");
    const out = [];
    let i = 0;
    while (i < lines.length) {
      const line = lines[i];
      if (!line.trim()) {
        i++;
        continue;
      }
      if (line.startsWith("```")) {
        const start = ++i;
        while (i < lines.length && !lines[i].startsWith("```")) i++;
        out.push(codeBlock(line.slice(3).trim(), lines.slice(start, i).join("\n")));
        i++;
        continue;
      }
      const start = i;
      const block = BLOCKS.find((b) => b.test.test(line));
      if (block) {
        i++;
        while (!block.one && i < lines.length && block.take.test(lines[i])) i++;
        out.push(block.html(lines.slice(start, i)));
        continue;
      }
      while (i < lines.length && lines[i].trim() && !lines[i].startsWith("```") && !BLOCKS.some((b) => b.test.test(lines[i]))) i++;
      out.push(`<p>${lines.slice(start, i).map(inline).join("<br>")}</p>`);
    }
    return out.join("");
  };
  Skydocked.escape = escape;
})();
