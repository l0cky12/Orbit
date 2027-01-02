import { existsSync, mkdirSync, mkdtempSync, openSync, readFileSync, readSync, closeSync, realpathSync, rmSync, chmodSync, statSync } from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { z } from 'zod';
import type { CliRunner } from '../cli-runner.js';
import { isInside } from '../config.js';
import { download } from '../download.js';
import { clearOthers, moveInto, ownNpm, unpack } from '../npm.js';
import { folderOf, type Agent } from './catalog.js';
import type { Program } from './sandbox.js';

const INSTALL_MS = 10 * 60_000;
const UNPACK_MS = 5 * 60_000;
const Package = z.object({ name: z.string(), version: z.string(), bin: z.union([z.string(), z.record(z.string(), z.string())]) });

const packageName = (spec: string) => spec.slice(0, spec.lastIndexOf('@'));
const versionOf = ({ version, npm }: Agent) => version ?? npm?.packages[0]?.split('@').at(-1) ?? 'program';
const folderFor = (home: string, agent: Agent) => join(home, 'agents', agent.id, agent.installId ?? versionOf(agent));

function isScript(file: string): boolean {
  if (!statSync(file).isFile()) throw new Error('Choose a regular file for the agent program.');
  if (/\.[cm]?js$/.test(file)) return true;
  const start = Buffer.alloc(64);
  const open = openSync(file, 'r');
  try {
    readSync(open, start);
  } finally {
    closeSync(open);
  }
  return /^#!.*\bnode\b/.test(start.toString());
}

/** Null while the agent is not installed. */
export function programOf(home: string, own: string[], agent: Agent): Program | null {
  const { npm, program, env } = agent;
  if (program) {
    if (!existsSync(program.path)) return null;
    const file = realpathSync(program.path);
    return { folder: folderOf(file, own), file, isScript: isScript(file), args: program.args, env };
  }
  const root = folderFor(home, agent);
  if (npm) {
    const folder = join(root, 'node_modules');
    const about = join(folder, packageName(npm.packages[0]!), 'package.json');
    if (!existsSync(about)) return null;
    const { name, version, bin } = Package.parse(JSON.parse(readFileSync(about, 'utf8')));
    if (name + '@' + version !== npm.packages[0]) return null;
    const entry = typeof bin === 'string' ? bin : Object.values(bin)[0];
    const file = entry && join(dirname(about), entry);
    if (!file || !isInside(folder, file) || !existsSync(file)) return null;
    return { folder, file, isScript: isScript(file), args: npm.args, env: { ...npm.env, ...env } };
  }
  const build = agent.builds?.[process.arch as 'x64'];
  const file = build && join(root, build.cmd);
  return file && isInside(root, file) && existsSync(file) ? { folder: root, file, isScript: false, args: build.args, env } : null;
}

/** Puts the agent in a folder of its own. No code of the agent runs here, because scripts are off and it only ever starts in the sandbox. */
export async function installAgent(home: string, agent: Agent, runner: CliRunner, signal: AbortSignal, onOutput: (chunk: Buffer) => void): Promise<void> {
  const target = folderFor(home, agent);
  const parent = dirname(target);
  mkdirSync(parent, { recursive: true, mode: 0o700 });
  const draft = mkdtempSync(join(parent, 'new-'));
  try {
    const build = agent.builds?.[process.arch as 'x64'];
    if (agent.npm) {
      const script = runner.find('npm') === null ? await ownNpm(home, signal) : undefined;
      const args = ['install', '--prefix', draft, '--ignore-scripts', '--no-audit', '--no-fund', ...agent.npm.packages];
      const { outcome, stderr } = await runner.run('npm', args, { cleanEnv: true, script, onOutput, timeoutMs: INSTALL_MS, signal });
      if (outcome.kind !== 'exited' || outcome.code !== 0) throw new Error(`npm could not install it: ${stderr.bytes.toString().trim().slice(-300)}`);
    } else if (build) {
      const archive = join(parent, `${basename(draft)}.download`);
      try {
        onOutput(Buffer.from(`Downloading ${new URL(build.url).host}\n`));
        await download(build, archive, signal);
        await unpack(archive, draft, signal, UNPACK_MS);
      } finally {
        rmSync(archive, { force: true });
      }
      chmodSync(join(draft, build.cmd), 0o755);
    } else throw new Error('there is nothing to install');
    await moveInto(draft, target);
    clearOthers(parent, basename(target));
  } finally {
    rmSync(draft, { recursive: true, force: true });
  }
}

export const removeAgent = (home: string, { id }: Agent) => rmSync(join(home, 'agents', id), { recursive: true, force: true });
