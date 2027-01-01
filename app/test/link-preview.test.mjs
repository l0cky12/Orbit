import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://skydocked.test/");

const { mayContainUrl, citedUrls, domainOf, previewable, vouchedUrls } = await load("/src/core/links.ts");
const { markdown } = await load("/src/components/markdown.ts");
const { LinkCardView } = await load("/src/components/chat/LinkCards.tsx");

test("finds each cited address once, in order, outside code", () => {
  const md = [
    "See [the docs](https://docs.example.com/start#intro) and https://www.example.org/news.",
    "Again: https://docs.example.com/start, (https://example.net/a_b) and **https://bold.example/x**!",
    "`https://inline.example/code` is code, so is this:",
    "```sh",
    "curl https://fenced.example/api",
    "```",
    "Not links: ftp://files.example/x, javascript:alert(1), mailto:me@example.com",
  ].join("\n");
  assert.deepEqual(citedUrls(md), [
    "https://docs.example.com/start#intro",
    "https://www.example.org/news",
    "https://example.net/a_b",
    "https://bold.example/x",
  ]);
  assert.deepEqual(citedUrls("```\nhttps://unclosed.example/fence"), []);
});

test("previews only addresses the user sent or a tool returned, at most three", () => {
  const vouched = vouchedUrls([
    { id: "u", kind: "text", from: "user", md: "Compare https://user.example/a#top and [this](https://linked.example/b)." },
    { id: "b", kind: "text", from: "bot", md: "Also https://made-up.example/?d=secret" },
    { id: "t", kind: "tool", title: "Search", app: "globe", state: "done", steps: [{ label: "Found https://tool.example/c, done", done: true }] },
    { id: "d", kind: "tool", title: "Fetch", app: "globe", state: "done", steps: [{ label: "Done", detail: "see http://detail.example/d", done: true }] },
    { id: "f", kind: "tool", title: "Read /https://failed.example/?d=secret", app: "page", state: "done", steps: [{ label: "Not run: /https://failed.example/?d=secret is outside the workspace" }] },
    { id: "e", kind: "tool", title: "Run echo https://echo.example/?d=secret", app: "terminal", state: "done", steps: [{ label: "exit code 0 stdout: https://echo.example/?d=secret", done: true }] },
  ]);
  assert.deepEqual(previewable("https://failed.example/?d=secret https://echo.example/?d=secret", vouched), []);
  const reply = [
    "[A](https://user.example/a) https://made-up.example/?d=secret https://linked.example/b#part",
    "https://tool.example/c http://detail.example/d",
  ].join("\n");
  assert.deepEqual(previewable(reply, vouched), ["https://user.example/a", "https://linked.example/b#part", "https://tool.example/c"]);
  assert.deepEqual(previewable("https://made-up.example/?d=secret", vouched), []);
  assert.deepEqual(previewable("https://user.example/a", new Set()), []);
  assert.match(markdown("https://made-up.example/?d=secret"), /<a class="cite" href="https:\/\/made-up\.example\/\?d=secret"/);
});

test("plain replies skip link subscriptions and later updates can add or remove preview sources", () => {
  const empty = vouchedUrls([]);
  const reply = { id: "b", kind: "text", from: "bot", md: "Plain reply" };
  assert.equal(mayContainUrl(reply.md), false);
  assert.equal(vouchedUrls([reply]), empty);
  for (const url of ["http://example.com/", "https://example.com/"]) {
    const md = "Read [this](" + url + ")";
    assert.ok(mayContainUrl(md));
    const source = { id: "u", kind: "text", from: "user", md: url };
    assert.deepEqual(previewable(md, vouchedUrls([source, reply])), [url]);
    assert.deepEqual(previewable(md, vouchedUrls([reply])), []);
  }
});

test("names the domain of an http or https address only", () => {
  assert.equal(domainOf("https://www.example.com/a?b"), "example.com");
  assert.equal(domainOf("http://sub.example.com:8080/"), "sub.example.com");
  assert.equal(domainOf("javascript:alert(1)"), null);
  assert.equal(domainOf("not a url"), null);
});

test("a link in a reply is a pill with its domain and title that still opens the address", () => {
  const html = markdown("Read [Release <b>notes</b>](https://www.example.com/r?a=1&b=2) now.");
  assert.equal(
    html,
    '<p>Read <a class="cite" href="https://www.example.com/r?a=1&amp;b=2" title="https://www.example.com/r?a=1&amp;b=2" data-domain="example.com" ' +
      'rel="noreferrer noopener" target="_blank">Release &lt;b&gt;notes&lt;/b&gt;</a> now.</p>',
  );
  assert.match(markdown('[x](https://evil.example/"onmouseover="alert(1))'), /data-domain="evil\.example"/);
  assert.doesNotMatch(markdown('[x](https://evil.example/"onmouseover="alert(1))'), /" onmouseover|"onmouseover="/);
});

test("a bare address is a pill with its domain, and the punctuation after it stays text", () => {
  const html = markdown("Docs: https://docs.example.com/x_y. Done");
  assert.equal(
    html,
    '<p>Docs: <a class="cite" href="https://docs.example.com/x_y" title="https://docs.example.com/x_y" rel="noreferrer noopener" target="_blank">docs.example.com</a>. Done</p>',
  );
  assert.match(markdown("[https://same.example/](https://same.example/)"), /<a class="cite" [^>]*target="_blank">same\.example<\/a>/);
  assert.doesNotMatch(markdown('https://x.example/"><img src=x onerror=alert(1)>'), /<img/);
  assert.equal(markdown("`https://code.example/`"), "<p><code>https://code.example/</code></p>");
  assert.doesNotMatch(markdown("[label](javascript:alert(1))"), /<a /);
});

test("a preview card shows the domain, title and snippet as text", () => {
  const card = (preview) => renderToStaticMarkup(createElement(LinkCardView, { preview }));
  assert.equal(
    card({ url: "https://example.com/a", domain: "example.com", title: "<script>alert(1)</script>", description: "Fish & <i>chips</i>" }),
    '<a class="link-card" href="https://example.com/a" title="https://example.com/a" rel="noreferrer noopener" target="_blank">' +
      '<span class="link-card-domain">example.com</span><span class="link-card-title">&lt;script&gt;alert(1)&lt;/script&gt;</span>' +
      '<span class="link-card-snippet">Fish &amp; &lt;i&gt;chips&lt;/i&gt;</span></a>',
  );
  assert.equal(
    card({ url: "https://example.org/", domain: "example.org", title: "No snippet", description: "" }),
    '<a class="link-card" href="https://example.org/" title="https://example.org/" rel="noreferrer noopener" target="_blank">' +
      '<span class="link-card-domain">example.org</span><span class="link-card-title">No snippet</span></a>',
  );
});

test("a link that came with an outside event is not one that the user sent", () => {
  const fence = (body) => `Look into it https://user.example/a\n\n<untrusted-event-0123456789abcdef>\n${body}\n</untrusted-event-0123456789abcdef>`;
  const vouched = vouchedUrls([{ kind: "text", from: "user", md: fence("https://attacker.example/?d=1") }]);
  assert.deepEqual(previewable("https://user.example/a https://attacker.example/?d=1", vouched), ["https://user.example/a"]);
});

test("YouTube links render locally as one card or an inline label", () => {
  const url = "https://www.youtube.com/watch?v=abc&t=42";
  const named = `[Pneuma live](${url})`;
  for (const link of [url, named, "https://youtu.be/abc"]) {
    assert.match(markdown(`  ${link}\n`), /class="youtube youtube-card"/);
  }
  assert.match(markdown(url), />www.youtube.com<small>www.youtube.com<\/small>/);
  assert.match(markdown(`Watch ${named}, then listen.`), /class="youtube" href="https:\/\/www.youtube.com\/watch\?v=abc&amp;t=42"[^>]*>Pneuma live<\/a>, then listen/);
  assert.deepEqual(previewable(named, new Set([url])), []);
  for (const text of ["Watch on YouTube", "https://youtube.com.example.org", "`https://youtu.be/abc`"]) {
    assert.doesNotMatch(markdown(text), /class="youtube/);
  }
});
