// Refreshes the bundled Bot templates from the published catalog. Review the diff before you commit it: Skydocked trusts these files.
// Usage: node scripts/sync-bot-templates.mjs [catalog origin]
import { readdirSync, writeFileSync } from 'node:fs';

const folder = new URL('../app/src/core/templates/', import.meta.url);
const origin = process.argv[2] ?? 'https://orbital-bot-templates.vercel.app';

for (const file of readdirSync(folder)) {
  const answer = await fetch(new URL(`/v1/bots/${file}`, origin));
  if (!answer.ok) throw new Error(`${file}: the catalog answered ${answer.status}`);
  const { id, version, name, about, shape, color, instructions, suggestions } = await answer.json();
  writeFileSync(new URL(file, folder), JSON.stringify({ id, version, name, about, shape, color, instructions, suggestions }, null, 2) + '\n');
  console.log(`${id} is at version ${version}`);
}
