import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtempSync, readdirSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { createServer } from "vite";
import { load } from "./vite.mjs";

const { artifactFile } = await load("/src/components/chat/artifact.ts");
const { markdown } = await load("/src/components/markdown.ts");

const actions = (md, options) =>
  [...markdown(md, options).matchAll(/data-action="([^"]+)"(?: data-kind="([^"]+)")?/g)].map(([, action, kind]) => (kind ? `${action} ${kind}` : action));
const fence = (lang, code) => `\`\`\`${lang}\n${code}\n\`\`\``;

test("HTML and SVG code blocks offer a preview next to Copy, other code only Copy", () => {
  assert.deepEqual(actions(fence("html", "<p>Hi</p>")), ["preview-code html", "copy-code"]);
  assert.deepEqual(actions(fence(" HTM ", "<p>Hi</p>")), ["preview-code html", "copy-code"]);
  assert.deepEqual(actions(fence("svg", "<svg></svg>")), ["preview-code svg", "copy-code"]);
  for (const lang of ["mermaid", "xml", "js", "", "constructor"]) assert.deepEqual(actions(fence(lang, "<svg></svg>")), ["copy-code"], lang);
  assert.deepEqual(actions(fence("html", "<p>Hi</p>"), { controls: false }), []);
});

test("a download is named after the artifact's title and saved with its type", () => {
  const now = new Date(2026, 11, 25, 9, 5, 7);
  const file = (kind, code) => artifactFile({ kind, code }, now);
  const page = "<!doctype html><title>Q4 &amp; Pricing</title><p>Hi</p>";
  assert.deepEqual(file("html", page), { name: "skydocked-q4-pricing-2026-12-25-090507.html", type: "text/html", text: page });
  assert.deepEqual(file("svg", "<svg><title>Logo</title></svg>").name, "skydocked-logo-2026-12-25-090507.svg");
  assert.equal(file("svg", "<svg></svg>").type, "image/svg+xml");
  assert.equal(file("html", "<p>No title</p>").name, "skydocked-artifact-2026-12-25-090507.html");
  assert.equal(file("html", "<title>!!!</title>").name, "skydocked-artifact-2026-12-25-090507.html");
  for (const kind of ["html", "svg"]) {
    const { name } = file(kind, `<title>${"𠀀".repeat(60)}</title>`);
    assert.ok(Buffer.byteLength(name) <= 255, name);
    assert.ok(name.isWellFormed() && name.endsWith(`-2026-12-25-090507.${kind}`));
  }
});

function chromium() {
  if (process.env.SKYDOCKED_CHROMIUM) return process.env.SKYDOCKED_CHROMIUM;
  const cache = join(homedir(), ".cache/ms-playwright");
  const build = readdirSync(cache).filter((dir) => dir.startsWith("chromium_headless_shell-")).sort().at(-1);
  return join(cache, build, "chrome-headless-shell-linux64/chrome-headless-shell");
}

const DANGEROUS = [
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10" onload="parent.postMessage('onload', '*')">
    <script>parent.postMessage('script', '*')</script>
    <defs><circle id="dot" r="2"/></defs>
    <use href="#dot" x="5" y="5" fill="url(#paint)"/>
    <use href="http://127.0.0.1/sprite.svg#dot"/>
    <image xlink:href="http://127.0.0.1/beacon" width="1" height="1"/>
    <a href="javascript:parent.postMessage('link', '*')"><rect width="1" height="1" onclick="alert(1)"/></a>
    <foreignObject><div>outside</div></foreignObject>
    <rect width="2" height="2" style="fill: url(http://127.0.0.1/beacon)"/>
    <style>@import url(http://127.0.0.1/beacon); rect { fill: red }</style>
  </svg>`,
  "<p>Not a drawing</p>",
];


async function serveChecks() {
  const hits = [];
  let finish;
  const finished = new Promise((resolve) => (finish = resolve));
  const routes = {
    "/check": (_, response) => response.setHeader("Content-Type", "text/html").end(`<!doctype html><div id="root"></div><pre id="report"></pre>
      <img id="hold" src="/hold" alt=""><script type="module" src="/test/artifact-page.mjs"></script>`),
    "/cases": (_, response) => response.setHeader("Content-Type", "application/json").end(JSON.stringify(checks.cases)),
    "/done": (_, response) => response.writeHead(204).end(finish()),
    "/hold": (_, response) => finished.then(() => setTimeout(() => response.writeHead(204).end(), 800)),
    "/beacon": (request, response) => response.writeHead(204).end(hits.push(request.url)),
  };
  const server = await createServer({
    root: fileURLToPath(new URL("..", import.meta.url)),
    cacheDir: mkdtempSync(join(tmpdir(), "skydocked-artifact-vite-")),
    appType: "custom",
    logLevel: "error",
    server: { host: "127.0.0.1", port: 0, hmr: false, ws: false },
    plugins: [{
      name: "artifact-checks",
      configureServer: ({ middlewares }) => void middlewares.use((request, response, next) => {
        const route = routes[new URL(request.url, "http://skydocked.test").pathname];
        if (route) route(request, response);
        else next();
      }),
    }],
  });
  await server.listen();
  const checks = { origin: `http://127.0.0.1:${server.httpServer.address().port}`, cases: null, hits, close: () => server.close() };
  return checks;
}

async function dumpReport(url) {
  const profile = mkdtempSync(join(tmpdir(), "skydocked-artifact-"));
  const { stdout } = await promisify(execFile)(chromium(), ["--headless", "--no-sandbox", "--disable-gpu", `--user-data-dir=${profile}`, "--dump-dom", url], { timeout: 60_000 });
  const report = /<pre id="report">([^<]*)<\/pre>/.exec(stdout)?.[1];
  assert.ok(report, `the page did not report:\n${stdout.slice(0, 2000)}`);
  return JSON.parse(report.replaceAll("&lt;", "<").replaceAll("&gt;", ">").replaceAll("&amp;", "&"));
}

test("in a browser, the preview panel sanitizes SVG and isolates HTML from Skydocked and the network", { timeout: 120_000 }, async () => {
  const checks = await serveChecks();
  const html = `<title>Plan</title><meta http-equiv="refresh" content="0; url=${checks.origin}/beacon"><h1>Plan</h1>
    <script>parent.postMessage("script", "*"); document.title = localStorage.length;</script>
    <img src="${checks.origin}/beacon" onerror="parent.postMessage('handler', '*')">
    <link rel="stylesheet" href="${checks.origin}/beacon"><form action="${checks.origin}/beacon"></form>`;
  checks.cases = { svgs: DANGEROUS, md: [fence("svg", DANGEROUS[0]), fence("html", html), fence("svg", DANGEROUS[1]), fence("html", DANGEROUS[1])].join("\n\n") };
  try {
    const report = await dumpReport(`${checks.origin}/check`);
    const [drawing, notDrawing] = report.sanitized;

    assert.equal(notDrawing, null);
    assert.match(drawing, /^<svg[^>]*viewBox="0 0 10 10"/);
    assert.match(drawing, /<use [^>]*href="#dot"/);
    assert.match(drawing, /<use [^>]*fill="url\(#paint\)"/);
    assert.match(drawing, /<rect width="2" height="2">/);
    for (const banned of [/<script/i, /\son\w+=/i, /foreignObject/i, /javascript:/i, /https?:\/\/127/, /@import/]) assert.doesNotMatch(drawing, banned);

    assert.equal(report.svg.frame.sandbox, "");
    assert.ok(report.svg.frame.srcdoc.includes(drawing), "the SVG preview shows the sanitized drawing");
    assert.equal(report.svgSource.frame, null);
    assert.equal(report.svgSource.source, DANGEROUS[0]);
    assert.deepEqual(report.svgAgain, report.svg);
    assert.equal(report.drawingsAfterToggle, 1);
    assert.equal(report.drawingsAfterReopen, 2);
    assert.equal(report.notDrawing.frame, null);
    assert.deepEqual(report.rejectedAgain, report.notDrawing);
    assert.ok(report.sameCodeAsHtml.frame.srcdoc.endsWith(DANGEROUS[1]));
    assert.equal(report.notDrawing.empty, "This SVG has no drawing Skydocked can show.");

    assert.equal(report.html.frame.sandbox, "", "no scripts, same origin, forms, popups or top navigation");
    assert.match(report.html.frame.srcdoc, /^<meta http-equiv="Content-Security-Policy" content="default-src 'none';[^"]*">/);
    assert.ok(report.html.frame.srcdoc.endsWith(html));
    assert.equal(report.source.frame, null);
    assert.equal(report.source.source, html);
    assert.deepEqual(report.htmlAgain, report.html);
    assert.deepEqual(report.copied, [html]);
    assert.match(report.saved[0], /^skydocked-plan-\d{4}-\d\d-\d\d-\d{6}\.html$/);
    assert.equal(report.closed.open, false);
    assert.equal(report.otherBot.open, false, "switching Bots closes the preview");

    assert.deepEqual(report.messages, [], "no script in an artifact ran");
    assert.deepEqual(checks.hits, [], "no artifact reached the network");
  } finally {
    await checks.close();
  }
});

test("artifact names fit one UTF-8 path component across mixed-width title boundaries", () => {
  const now = new Date(2026, 11, 25, 9, 5, 7);
  for (const kind of ["html", "svg"]) {
    for (const prefix of ["", "a", "é", "字"]) {
      for (let count = 54; count <= 61; count++) {
        const title = prefix + "𠀀".repeat(count);
        const { name } = artifactFile({ kind, code: `<title>${title}</title>` }, now);
        const suffix = `-2026-12-25-090507.${kind}`;
        assert.ok(name.endsWith(suffix) && name.isWellFormed() && Buffer.byteLength(name) <= 255, name);
        const stem = name.slice("skydocked-".length, -suffix.length);
        assert.ok(stem && title.startsWith(stem), stem);
        if (Buffer.byteLength(`skydocked-${title}-2026-12-25-090507.html`) <= 255) assert.equal(stem, title);
      }
    }
  }
});
