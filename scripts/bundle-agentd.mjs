// Puts agentd in a few files that are already compiled: node scripts/bundle-agentd.mjs <new folder>. Run `npm run build` first.
// Windows checks each file that agentd opens for viruses, one after another. More than a thousand of them took 8 to 16 seconds.
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { build } from 'esbuild';

const root = fileURLToPath(new URL('..', import.meta.url));
const from = join(root, 'dist');
const packages = join(root, 'node_modules');
const ENTRIES = ['main', 'cli', 'pages/diagram-worker'];
// better-sqlite3 loads its native library from its own folder.
const KEPT = {
  'better-sqlite3': ['package.json', 'LICENSE', 'lib', 'build/Release/better_sqlite3.node'],
  bindings: ['package.json', 'LICENSE.md', 'bindings.js'],
  'file-uri-to-path': ['package.json', 'LICENSE', 'index.js'],
};
const ASSETS = ['orbit-storage.exe', 'orbit-tailnet.exe', 'google/desktop-client.json', 'mcp/github-app.json'];

/** Bundled code runs from another file, so a path that a module names stays relative to where that module was. */
const keepModulePaths = {
  name: 'keep-module-paths',
  setup({ onLoad }) {
    onLoad({ filter: /\.js$/ }, ({ path }) => {
      if (!path.startsWith(from + sep)) return undefined;
      const module = JSON.stringify(`./${relative(from, path).replaceAll(sep, '/')}`);
      return { contents: readFileSync(path, 'utf8').replaceAll('import.meta.url', `new URL(${module}, import.meta.url).href`), loader: 'js' };
    });
  },
};

/** Asks each module for something that it does not have. Node compiles the module, finds that out, and never runs it. */
const COMPILE = `
import { createRequire, enableCompileCache } from 'node:module';
import { pathToFileURL } from 'node:url';
const [compiled, ...modules] = process.argv.slice(1);
enableCompileCache({ directory: compiled, portable: true });
// The first database loads the rest of better-sqlite3.
new (createRequire(compiled)('better-sqlite3'))(':memory:').close();
for (const path of modules) {
  const importer = 'import { nothingHasThisName } from ' + JSON.stringify(pathToFileURL(path).href);
  await import('data:text/javascript,' + encodeURIComponent(importer)).then(() => { throw new Error(path + ' ran'); }, (error) => { if (!(error instanceof SyntaxError)) throw error; });
}`;

/** The licence of each package whose code is in the bundle. */
function licences(inputs) {
  const folders = new Set(inputs.flatMap((input) => /^(?:.*\/)?node_modules\/(?:@[^/]+\/)?[^/]+/.exec(input)?.[0] ?? []));
  return [...folders].sort().map((folder) => {
    const { name, version, license } = JSON.parse(readFileSync(join(root, folder, 'package.json'), 'utf8'));
    const file = readdirSync(join(root, folder)).find((each) => /^licen[cs]e/i.test(each));
    return `${name} ${version} (${license})\n\n${file ? readFileSync(join(root, folder, file), 'utf8').trim() : ''}`;
  }).join(`\n\n${'-'.repeat(80)}\n\n`);
}

// `node` is the program that will run agentd. No other version can use what it compiled.
const [, , to, node = process.execPath] = process.argv;
assert(to, 'Name the new folder');
const folder = resolve(to);
const dist = join(folder, 'dist');
rmSync(folder, { recursive: true, force: true });
const { metafile } = await build({
  absWorkingDir: root,
  entryPoints: Object.fromEntries(ENTRIES.map((entry) => [entry, join(from, `${entry}.js`)])),
  outdir: dist,
  // Shared code goes in dist itself, because the paths of the modules are relative to it.
  chunkNames: 'chunk-[hash]',
  bundle: true, splitting: true, format: 'esm', platform: 'node', target: 'node24', external: Object.keys(KEPT), legalComments: 'none', minifyWhitespace: true,
  banner: { js: "import { createRequire as createRequireOfBundle } from 'node:module'; const require = createRequireOfBundle(import.meta.url);" },
  plugins: [keepModulePaths],
  metafile: true,
  logLevel: 'warning',
});
for (const asset of ASSETS) if (existsSync(join(from, asset))) cpSync(join(from, asset), join(dist, asset));
// Windows packages come from here, so a package without Tailscale fails its build.
if (process.platform === 'win32') execFileSync(join(dist, 'orbit-tailnet.exe'), ['--help'], { stdio: 'ignore' });
for (const [name, files] of Object.entries(KEPT)) for (const file of files) cpSync(join(packages, name, file), join(folder, 'node_modules', name, file), { recursive: true });
cpSync(join(root, 'package.json'), join(folder, 'package.json'));
writeFileSync(join(folder, 'licences.txt'), licences(Object.keys(metafile.inputs)));

mkdirSync(join(dist, 'compiled'));
const home = join(folder, 'home');
execFileSync(node, [join(dist, 'main.js'), 'diagnostics'], { env: { ...process.env, AGENTD_HOME: home }, stdio: ['ignore', 'ignore', 'inherit'] });
rmSync(home, { recursive: true, force: true });
// Node adds what is missing while agentd runs, so the rest is compiled here and the installed folder stays as it is.
execFileSync(node, ['--input-type=module', '--eval', COMPILE, join(dist, 'compiled'), ...Object.keys(metafile.outputs).map((path) => join(root, path))], { stdio: ['ignore', 'ignore', 'inherit'] });
assert(readdirSync(join(dist, 'compiled')).length > 0, `${basename(node)} compiled nothing`);
