// THROWAWAY prototype: node bundle.mjs <agentd folder> <out folder>
import { createRequire } from 'node:module'; import { readFileSync, cpSync, mkdirSync, rmSync, copyFileSync, existsSync } from 'node:fs'; import { join, relative, resolve } from 'node:path';
const { build } = createRequire(resolve('package.json'))('esbuild');
const [from, to] = process.argv.slice(2).map(p => resolve(p)); const dist = join(from, 'dist');
rmSync(join(to), { recursive: true, force: true }); mkdirSync(join(to, 'dist'), { recursive: true });
const paths = { name: 'paths', setup(b) { b.onLoad({ filter: /[\\/]dist[\\/].*\.js$/ }, ({ path }) => { if (!path.startsWith(dist) || path.includes('node_modules')) return; const rel = './' + relative(dist, path).replaceAll('\\', '/'); return { contents: readFileSync(path, 'utf8').replaceAll('import.meta.url', `new URL(${JSON.stringify(rel)}, import.meta.url).href`), loader: 'js' }; }); } };
const r = await build({ entryPoints: { main: join(dist, 'main.js'), cli: join(dist, 'cli.js'), daemon: join(dist, 'daemon.js'), 'pages/diagram-worker': join(dist, 'pages/diagram-worker.js') }, outdir: join(to, 'dist'), bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node24', external: ['better-sqlite3'], plugins: [paths], metafile: true, legalComments: 'none', chunkNames: 'chunk-[hash]',
 banner: { js: "import { createRequire as __cr } from 'node:module'; const require = __cr(import.meta.url);" } });
for (const f of ['orbit-storage.exe', 'orbit-tailnet.exe', 'google/desktop-client.json', 'mcp/github-app.json']) if (existsSync(join(dist, f))) cpSync(join(dist, f), join(to, 'dist', f));
copyFileSync(join(from, 'package.json'), join(to, 'package.json'));
for (const m of ['better-sqlite3', 'bindings', 'file-uri-to-path']) cpSync(join(from, 'node_modules', m), join(to, 'node_modules', m), { recursive: true });
for (const [f, o] of Object.entries(r.metafile.outputs)) console.log(f.split('/').slice(-2).join('/'), Math.round(o.bytes / 1024) + 'KB', Object.keys(o.inputs).length + ' inputs');
