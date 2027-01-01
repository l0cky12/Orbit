import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { matchesGlob } from 'node:path';
import { pathToFileURL } from 'node:url';

export const readRules = file => JSON.parse(readFileSync(file, 'utf8')).map(rule => ({ ...rule, names: rule.names.map(name => new RegExp(name, 'g')) }));

export function classify(text, file, rules) {
  const spans = rules.flatMap(rule => !rule.files || rule.files.some(glob => matchesGlob(file, glob))
    ? rule.names.flatMap(name => [...text.matchAll(name)].map(match => ({ rule, start: match.index, end: match.index + match[0].length })))
    : []);
  return [...text.matchAll(/orbit/gi)].map(({ index }) => ({ index, rule: spans.find(span => span.start <= index && span.end >= index + 5)?.rule }));
}

export function scan(root, rules) {
  const listed = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard'], { cwd: root, encoding: 'utf8', maxBuffer: 1 << 26 });
  const found = [];
  for (const file of new Set(listed.split('\0').filter(Boolean))) {
    for (const match of classify(file, file, rules)) found.push({ ...match, file, line: 0, text: file });
    let body;
    try {
      body = readFileSync(`${root}/${file}`);
    } catch (error) {
      if (error.code === 'ENOENT' || error.code === 'EISDIR') continue;
      throw error;
    }
    if (body.includes(0) || !/orbit/i.test(body)) continue;
    body.toString().split('\n').forEach((text, at) => {
      if (/orbit/i.test(text)) for (const match of classify(text, file, rules)) found.push({ ...match, file, line: at + 1, text });
    });
  }
  return found;
}

if (import.meta.url === pathToFileURL(process.argv[1]).href) {
  const rules = readRules(new URL('./old-name.json', import.meta.url));
  const found = scan(process.cwd(), rules);
  const bad = found.filter(match => !match.rule);
  const unused = rules.filter(rule => !found.some(match => match.rule === rule));
  if (process.argv.includes('--report')) for (const rule of rules) console.log(`${rule.group}\t${found.filter(match => match.rule === rule).length}\t${rule.why}`);
  for (const { file, line, text, index } of bad) console.error(`${file}${line ? `:${line}` : ' (file name)'}: ${text.slice(Math.max(0, index - 40), index + 40).trim()}`);
  for (const rule of unused) console.error(`scripts/old-name.json: no match is left for "${rule.why}". Delete the rule.`);
  if (bad.length) console.error(`\n${bad.length} new uses of the old name. The app is called Skydocked. Rename them, or add a rule with a reason to scripts/old-name.json when a saved file, a link or a deployed service needs the old name.`);
  process.exitCode = bad.length || unused.length ? 1 : 0;
}
