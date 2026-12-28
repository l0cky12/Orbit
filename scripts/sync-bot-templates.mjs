// Refreshes the bundled Bot templates from the published catalog. Review the diff before you commit it: Skydocked trusts this file.
// Usage: node scripts/sync-bot-templates.mjs [catalog origin]
import { writeFileSync } from 'node:fs';

const origin = process.argv[2] ?? 'https://orbital-bot-templates.vercel.app';
const answer = await fetch(new URL('/v1/bots.json', origin));
if (!answer.ok) throw new Error(`the catalog answered ${answer.status}`);
const templates = (await answer.json()).map(({ id, version, name, about, shape, color, instructions, suggestions }) => ({ id, version, name, about, shape, color, instructions, suggestions }));
writeFileSync(new URL('../app/src/core/templates.json', import.meta.url), JSON.stringify(templates, null, 2) + '\n');
for (const { id, version } of templates) console.log(`${id} is at version ${version}`);
