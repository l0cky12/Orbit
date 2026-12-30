import assert from "node:assert/strict";
import { readdir, readFile } from "node:fs/promises";
import { test } from "node:test";

const src = new URL("../src/", import.meta.url);
const sheets = (await readdir(src, { recursive: true })).filter((file) => file.endsWith(".css"));

/** Splits `text` at top-level occurrences of the characters in `at`, outside parentheses and brackets. */
function topLevel(text, at) {
  const parts = [""];
  let depth = 0;
  for (const char of text) {
    if ("([".includes(char)) depth++;
    if (")]".includes(char)) depth--;
    if (!depth && at.includes(char)) parts.push("");
    else parts[parts.length - 1] += char;
  }
  return parts.map((part) => part.trim());
}

function selectors(css) {
  const preludes = [...css.replace(/\/\*[\s\S]*?\*\//g, "").matchAll(/([^{};]+)\{/g)].map(([, prelude]) => prelude.trim());
  return preludes.filter((prelude) => !prelude.startsWith("@") && !/^(from|to|[\d.]+%)\b/.test(prelude)).flatMap((prelude) => topLevel(prelude, ","));
}

/** Compounds and the combinators between them, at the top level of one selector. */
function parts(selector) {
  const out = [""];
  let depth = 0;
  for (const char of selector.trim()) {
    if ("([".includes(char)) depth++;
    if (")]".includes(char)) depth--;
    if (depth || !" >+~".includes(char)) {
      if (out.length % 2 === 0) out.push("");
      out[out.length - 1] += char;
    } else if (out.length % 2) out.push(char);
    else if (char !== " ") out[out.length - 1] = char;
  }
  return out;
}

/** Whether a compound names something `kinds` matches; `:is()` and `:where()` count by their arguments. */
const names = (compound, kinds) => kinds.test(compound
  .replace(/:(?:not|has)\((?:[^()]|\([^()]*\))*\)/g, "")
  .replace(/:(?:is|where)\(/g, "(")
  .replace(/::?[\w-]+(\((?:[^()]|\([^()]*\))*\))?/g, "")
  .replace(/[*()\s,]/g, ""));

/* Chromium keeps a sibling rule to the elements it could match only through a class, id or attribute
   before the `+` or `~`, or something named in the last compound. Without either, adding or removing
   any child restyles everything inside its parent. */
const restylesWholeLists = (selector) => {
  const list = parts(selector);
  const subject = list.at(-1);
  return !names(subject, /[\w.#[]/) && list.some((part, i) => "+~".includes(part) && i % 2 && !names(list[i - 1], /[.#[]/));
};

const found = (css) => selectors(css).filter(restylesWholeLists);

test("no rule makes Chromium restyle a whole list when a row is added", async () => {
  const rules = [];
  for (const file of sheets) rules.push(...found(await readFile(new URL(file, src), "utf8")).map((selector) => `${file}: ${selector}`));
  assert.deepEqual(rules, [], "While a rule like `.x > * + *` or `.x > h4 + *` exists, Chromium restyles every row of a list each time one is added or removed, so scrolling the Library slows down with every row it keeps. Name the element after the `+`, or space children with `.x > :where(:not(:first-child))`.");
});

test("the check finds rules that match any element after an unnamed sibling", () => {
  assert.deepEqual(found(".a > * + * { margin: 0 } .b h4 + * {} h2 + :is(*) {} p ~ :not(.e) {} .f > *+* {}"), [".a > * + *", ".b h4 + *", "h2 + :is(*)", "p ~ :not(.e)", ".f > *+*"]);
  assert.deepEqual(found(".a > :where(:not(:first-child)) {} .b li + li {} .c + * {} .d > * + :is(.e, .f) {} :nth-child(n + 2) {} p + [data-x] {} @media (a) { .g ~ p {} }"), []);
});
