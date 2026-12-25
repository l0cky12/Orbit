import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

globalThis.location = new URL("http://orbit.test/");

const { citedUrls, domainOf } = await load("/src/core/links.ts");
const { markdown } = await load("/src/components/markdown.ts");
const { LinkCardList } = await load("/src/components/chat/LinkCards.tsx");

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
  const html = renderToStaticMarkup(
    createElement(LinkCardList, {
      previews: [
        { url: "https://example.com/a", domain: "example.com", title: "<script>alert(1)</script>", description: "Fish & <i>chips</i>" },
        { url: "https://example.org/", domain: "example.org", title: "No snippet", description: "" },
      ],
    }),
  );
  assert.equal(
    html,
    '<div class="link-cards">' +
      '<a class="link-card" href="https://example.com/a" title="https://example.com/a" rel="noreferrer noopener" target="_blank">' +
      '<span class="link-card-domain">example.com</span><span class="link-card-title">&lt;script&gt;alert(1)&lt;/script&gt;</span>' +
      '<span class="link-card-snippet">Fish &amp; &lt;i&gt;chips&lt;/i&gt;</span></a>' +
      '<a class="link-card" href="https://example.org/" title="https://example.org/" rel="noreferrer noopener" target="_blank">' +
      '<span class="link-card-domain">example.org</span><span class="link-card-title">No snippet</span></a></div>',
  );
  assert.equal(renderToStaticMarkup(createElement(LinkCardList, { previews: [] })), "");
});
