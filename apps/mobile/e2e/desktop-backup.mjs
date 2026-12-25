// Prints a backup of the sample chats, written by the export code of the desktop app.
import { fileURLToPath } from 'node:url';
import { createServer } from 'vite';

const root = fileURLToPath(new URL('../../../app', import.meta.url));
const vite = await createServer({ root, configFile: false, appType: 'custom', server: { middlewareMode: true, hmr: false, ws: false }, optimizeDeps: { noDiscovery: true }, logLevel: 'error' });
const [{ exportWorkspace }, { sample }] = await Promise.all([vite.ssrLoadModule('/src/core/export.ts'), vite.ssrLoadModule('/src/core/sample.ts')]);
const { bots, conversations } = sample();
const ready = Object.entries(conversations).map(([id, items]) => [id, { phase: 'ready', items }]);
process.stdout.write(exportWorkspace({ bots, conversations: Object.fromEntries(ready) }).text);
await vite.close();
