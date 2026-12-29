// Run with Node 24 after building a reviewed checkout. No cloud or Docker access.
import { mkdtempSync, writeFileSync } from 'node:fs';
import { basename, join } from 'node:path';
import { stageHetznerService } from '../dist/boxes/hetzner-provider.js';

const files = stageHetznerService(process.argv[2] ?? '');
const directory = mkdtempSync('hetzner-service-');
for (const file of files) {
  writeFileSync(join(directory, basename(file.path)), file.content, { flag: 'wx', mode: Number.parseInt(file.permissions, 8) });
}
console.log(directory);
