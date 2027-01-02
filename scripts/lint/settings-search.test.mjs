import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const components = fileURLToPath(new URL('../../app/src/components/', import.meta.url));
const ROWS = new Set(['Row', 'Fact', 'ToggleRow', 'PickRow', 'SwatchRow']);

/** What a Settings page imports for a dialog, a form, a saved item or another page. Search leads to the place that opens them. */
const ELSEWHERE = [
  'artifacts/', 'boxes/', 'byo-boxes/', 'chat/', 'connectors/', 'details/', 'onboarding/', 'question-card/', 'routines/Routines', 'routines/events/',
  'sidebar/', 'skills/PackDetail', 'vault/EntryRow', 'dialogs/backup', 'dialogs/computer.tsx', 'dialogs/export-parts', 'dialogs/skills',
  'dialogs/setting-rows',
];

/** Text that is not a setting, or that only some accounts and moments show. Search finds the section or the page around it. */
const NOT_SETTINGS = new Set([
  'cloud-subscription/CloudPage.tsx: Plan', 'cloud-subscription/CloudPage.tsx: Boxes', 'cloud-subscription/CloudPage.tsx: New box',
  'cloud-subscription/CloudPage.tsx: Account',
  'dialogs/home-settings.tsx: Queued messages on this device', 'dialogs/home-settings.tsx: Skydocked Cloud',
  'dialogs/home-settings.tsx: Cannot read sync sign-in',
  "dialogs/memory.tsx: Don't save passwords, keys or card numbers", 'dialogs/memory.tsx: Keep the chosen fact',
  'dialogs/permissions.tsx: Tailscale',
  'dialogs/settings.tsx: Updates',
  'recordings/MeetingsPage.tsx: No meetings yet', 'recordings/MeetingsPage.tsx: Saved Google profiles',
  'dialogs/site-logins.tsx: No logins saved', 'dialogs/site-logins.tsx: Website logins need the desktop app',
  'dialogs/updates.tsx: Check for updates', 'dialogs/updates.tsx: Checking for updates…', 'dialogs/updates.tsx: Skydocked is up to date',
  'dialogs/updates.tsx: Look for a newer update', 'dialogs/updates.tsx: Verifying and restarting…', 'dialogs/updates.tsx: Revision',
  'dialogs/usage-limits.tsx: Loading limits…', 'dialogs/usage-limits.tsx: Couldn’t load limits',
  'dialogs/voice-microphones.tsx: No microphone was found',
  'dialogs/voice-models.tsx: Spoken language', 'dialogs/voice-models.tsx: No model matches',
  'dialogs/voice-read-aloud.tsx: API key', 'dialogs/voice-read-aloud.tsx: Offline voices are unavailable',
  'dialogs/voice-settings.tsx: Needs the desktop app',
]);

/** Names that the code chooses between. The catalog has those that are settings. */
const CHOSEN = new Set([
  'cloud-subscription/CloudPage.tsx: account.standing === "ended" ? "Your plan has ended" : "Choose a plan"',
  'cloud-subscription/CloudPage.tsx: planOf(account)?.name ?? "Your plan"',
  'dialogs/home-settings.tsx: account ? syncLabels[phase] : "Sync settings"',
  'dialogs/home-settings.tsx: remote ? "Which version should win when both changed?" : "Upload settings from this device?"',
  'dialogs/voice-models.tsx: name ?? "No model chosen"',
]);

/** Notes that say nothing about the setting. */
const EMPTY_NOTES = new Set(['Takes effect in the desktop build', 'Not available yet']);

const sourceOf = (path) => ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);

function* nodesIn(node) {
  yield node;
  for (const child of node.getChildren()) yield* nodesIn(child);
}

/** The text of a constant, from the nearest block that declares it. */
function constant(name, from) {
  for (let scope = from.parent; scope; scope = scope.parent) {
    if (!ts.isBlock(scope) && !ts.isSourceFile(scope)) continue;
    const declared = scope.statements.filter(ts.isVariableStatement).flatMap((each) => [...each.declarationList.declarations])
      .find((each) => each.name.getText() === name);
    if (declared) return declared.initializer && ts.isStringLiteralLike(declared.initializer) ? declared.initializer.text : null;
  }
  return null;
}

/** The text of an attribute, or null when the code computes it, such as the name of a Bot. */
function textOf(attribute) {
  const value = attribute.initializer;
  if (!value) return null;
  if (ts.isStringLiteral(value)) return value.text;
  const { expression } = value;
  if (expression && ts.isStringLiteralLike(expression)) return expression.text;
  return expression && ts.isIdentifier(expression) ? constant(expression.text, attribute) : null;
}

/** An expression that picks a fixed name, such as `on ? "Stop" : "Start"`. The name of a Bot or a model is not one. */
function choice(expression) {
  const isFixed = (node) => ts.isStringLiteralLike(node);
  const picks = ts.isConditionalExpression(expression) ? isFixed(expression.whenTrue) || isFixed(expression.whenFalse)
    : ts.isBinaryExpression(expression) && isFixed(expression.right);
  return picks && expression.getText();
}

/** The title of the section around a row, when the same component has it. */
function sectionAround(row) {
  for (let node = row.parent; node; node = node.parent) {
    if (!ts.isJsxElement(node) || node.openingElement.tagName.getText() !== 'Section') continue;
    const title = node.openingElement.attributes.properties.find((each) => each.name?.getText() === 'title');
    return title ? textOf(title) ?? undefined : undefined;
  }
  return undefined;
}

/** Each section and row with a fixed name. Takes a source so that a test can plant one. */
function settingsIn(file, source) {
  return [...nodesIn(source)].filter((node) => ts.isJsxSelfClosingElement(node) || ts.isJsxOpeningElement(node)).flatMap((node) => {
    const isRow = ROWS.has(node.tagName.getText());
    if (!isRow && node.tagName.getText() !== 'Section') return [];
    const attributes = new Map(node.attributes.properties.filter(ts.isJsxAttribute).map((each) => [each.name.getText(), each]));
    const named = attributes.get(isRow ? 'label' : 'title');
    if (!named) return [];
    const label = textOf(named);
    const note = attributes.get('note');
    const chosen = label === null && choice(named.initializer.expression);
    if (chosen) return [{ file, isRow, chosen }];
    return label === null ? [] : [{ file, isRow, label, under: isRow ? sectionAround(node) : undefined, note: note && textOf(note) }];
  });
}

function pagesOfSettings() {
  const seen = new Set();
  const queue = [join(components, 'dialogs/settings.tsx')];
  for (const path of queue) {
    if (seen.has(path)) continue;
    seen.add(path);
    for (const [, from] of readFileSync(path, 'utf8').matchAll(/(?:from|import\()\s*"(\.[^"]+)"/g)) {
      const next = `${join(dirname(path), from)}.tsx`;
      if (next.startsWith(components) && existsSync(next)) queue.push(next);
    }
  }
  return [...seen].map((path) => [relative(components, path), path]);
}

/** The catalog is a literal, so its text is enough. Code in `app` must not be imported here. */
function literal(node) {
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isArrayLiteralExpression(node)) return node.elements.map(literal);
  if (!ts.isObjectLiteralExpression(node)) return undefined;
  return Object.fromEntries(node.properties.map((each) => [each.name.getText(), literal(each.initializer ?? each.name)]));
}
const groups = literal([...nodesIn(sourceOf(join(components, 'dialogs/settings-search.ts')))]
  .find((node) => ts.isVariableDeclaration(node) && node.name.getText() === 'GROUPS').initializer);
const catalog = groups.flatMap(({ path, rows = [], note }) => [
  ...(path.length ? [{ label: path.at(-1), note, isRow: false }] : []),
  ...rows.map((row) => ({ ...row, isRow: true, under: path.at(-1) })),
]);

/** What search misses or words in another way. */
function problemsWith({ file, label, note, isRow, under, chosen }) {
  if (chosen) return CHOSEN.has(`${file}: ${chosen}`) ? [] : [`${file}: add each name of ${chosen} to settings-search.ts, and this line to CHOSEN.`];
  if (NOT_SETTINGS.has(`${file}: ${label}`)) return [];
  const entries = catalog.filter((entry) => entry.label === label && entry.isRow === isRow && (under === undefined || entry.under === under));
  if (!entries.length) return [`${file}: "${label}"${under ? ` in "${under}"` : ''} is missing from app/src/components/dialogs/settings-search.ts, so search cannot find it.`];
  return note && !EMPTY_NOTES.has(note) && !entries.some((entry) => entry.note === note) ? [`${file}: the note of "${label}" differs in settings-search.ts. The page says: ${note}`] : [];
}

const shown = pagesOfSettings().filter(([file]) => !ELSEWHERE.some((start) => file.startsWith(start)));
const found = shown.flatMap(([file, path]) => settingsIn(file, sourceOf(path)));

test('search knows each section and setting, and its note', () => {
  assert.ok(found.length > 80, `only ${found.length} rows and sections were read`);
  assert.deepEqual(found.flatMap(problemsWith), []);
});

test('each entry of search is in the code of Settings', () => {
  const code = shown.map(([, path]) => readFileSync(path, 'utf8')).join('\n') + readFileSync(join(components, '../ui/build.ts'), 'utf8')
    + readFileSync(join(components, 'boxes/BoxesPage.tsx'), 'utf8');
  assert.deepEqual(catalog.filter(({ label }) => !code.includes(label)).map(({ label }) => label), []);
  assert.deepEqual(catalog.filter(({ note }) => note && !code.includes(note)).map(({ label }) => label), []);
});

test('the lists of exceptions have no stale lines', () => {
  const used = new Set(found.map(({ file, label, chosen }) => `${file}: ${label ?? chosen}`));
  assert.deepEqual([...NOT_SETTINGS, ...CHOSEN].filter((line) => !used.has(line)), []);
});

test('a setting that search does not know fails', () => {
  const planted = ts.createSourceFile('new.tsx', 'const a = <Section title="Appearance"><Row label="Planted" /><PickRow label="Density" note="Other words" /><Row label="Play a sound" /><Row label={on ? "One" : "Two"} /></Section>;', ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const problems = settingsIn('new.tsx', planted).flatMap(problemsWith);
  assert.equal(problems.length, 4);
  assert.match(problems[0], /"Planted" in "Appearance" is missing/);
  assert.match(problems[1], /the note of "Density" differs/);
  assert.match(problems[2], /"Play a sound" in "Appearance" is missing/);
  assert.match(problems[3], /add each name of on \? "One" : "Two"/);
});
