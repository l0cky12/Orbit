// Offline comparison. The learned classifier never authorizes input in the app.
import { readFileSync } from "node:fs";
import { desktopRoute } from "../../src/core/desktop-intent.ts";

export function corpus(file) {
  let label;
  const rows = [];
  for (const line of readFileSync(new URL(file, import.meta.url), "utf8").split(/\r?\n/)) {
    if (line.startsWith("# ")) label = line.slice(2);
    else if (line) rows.push([line, label]);
  }
  return rows;
}

const tokens = text => {
  const words = text.toLowerCase().match(/[a-z0-9]+/g) ?? [];
  return [...words, ...words.map((word, i) => (words[i - 1] ?? "^") + " " + word)];
};

// Multinomial naive Bayes with add-one smoothing.
const groups = new Map();
const vocabulary = new Set();
for (const [text, label] of corpus("examples.txt")) {
  const group = groups.get(label) ?? { label, counts: new Map(), total: 0, rows: 0 };
  group.rows++;
  for (const token of tokens(text)) {
    vocabulary.add(token);
    group.total++;
    group.counts.set(token, (group.counts.get(token) ?? 0) + 1);
  }
  groups.set(label, group);
}

function predict(text) {
  const words = tokens(text).filter(token => vocabulary.has(token));
  let best = -Infinity;
  let winner = "chat";
  for (const { label, counts, total, rows } of groups.values()) {
    const score = words.reduce((n, word) => n + Math.log(((counts.get(word) ?? 0) + 1) / (total + vocabulary.size)), Math.log(rows));
    if (score > best) { best = score; winner = label; }
  }
  return winner;
}

if (import.meta.main) {
  const rules = text => desktopRoute(text).kind;
  const hybrid = text => {
    const route = rules(text);
    return route === "chat" || predict(text) === "chat" ? "chat" : route;
  };
  for (const file of ["examples.txt", "held-out.txt"]) {
    const rows = corpus(file);
    for (const classify of [rules, predict, hybrid]) {
      const wrong = rows.filter(([text, label]) => classify(text) !== label);
      const fp = wrong.filter(([, label]) => label === "chat").length;
      const fn = wrong.filter(([text]) => classify(text) === "chat").length;
      const start = performance.now();
      for (let i = 0; i < 100; i++) for (const [text] of rows) classify(text);
      const us = (performance.now() - start) * 10 / rows.length;
      console.log(file, classify.name, rows.length - wrong.length, "/", rows.length, { fp, fn, us });
      if (classify === rules) console.log(wrong);
    }
  }
}
