import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { delimiter, dirname, join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { linuxProcessesNaming, onFileFinished, root, runningPids, until, type Home } from './helpers.js';

const PROGRAMS = ['claude', 'codex', 'grok', 'opencode', 'npm'] as const;
export type Program = (typeof PROGRAMS)[number];
export type Reply = { answer?: { text: string; tool_calls: { name: string; input: string }[] }; error?: string; stderr?: string; ownTool?: string; reconnects?: boolean; refused?: boolean; crash?: boolean; hang?: boolean; lingers?: boolean; /** Writes its answer and never finishes it. */ stalls?: boolean; noise?: string };
export type Script = { signedIn?: boolean; plan?: string; apiKey?: boolean; catalogue?: boolean; version?: string; replies?: Reply[]; review?: Reply; rejects?: string[]; login?: 'completes' | 'fails'; install?: { stdout?: string; stderr?: string; code?: number; hang?: boolean } };
export type RecordedCall = { pid: number; args: string[]; env: Record<string, string>; prompt: string; image?: string; instructions: string };

const packages = { claude: '@anthropic-ai/claude-code', codex: '@openai/codex', grok: '@xai-official/grok', opencode: '@opencode/cli', npm: 'npm' };

export function stubPath(directory: string, program: Program) {
  return process.platform === 'win32' ? join(directory, 'node_modules', packages[program], 'cli.mjs') : join(directory, program);
}

export function installNodeStub(directory: string, program: Program, before = '') {
  const file = stubPath(directory, program);
  mkdirSync(dirname(file), { recursive: true });
  if (process.platform === 'win32') writeFileSync(join(dirname(file), 'package.json'), JSON.stringify({ bin: { [program]: './cli.mjs' } }));
  const script = pathToFileURL(join(root, 'test/stub-cli.mjs')).href;
  writeFileSync(file, `#!${process.execPath}\n${before}\nprocess.argv.splice(2, 0, ${JSON.stringify(directory)}, '${program}');\nawait import(${JSON.stringify(script)});\n`, { mode: 0o755 });
}

function runningStubs(directory: string) {
  if (process.platform !== 'win32') return linuxProcessesNaming(directory);
  return runningPids(directory);
}

/** Puts a stub in front of every program that agentd can start, so that no test runs a real one. */
export function installStubs(home: Home, scripts: Partial<Record<Program, Script>> = {}, missing?: Program) {
  const directory = join(home.path, 'stubs');
  mkdirSync(directory, { recursive: true });
  const set = (program: Program, script: Script) => writeFileSync(join(directory, `${program}.json`), JSON.stringify(script));
  for (const program of PROGRAMS) {
    set(program, scripts[program] ?? {});
    if (program === missing) continue;
    if (process.platform === 'win32') {
      installNodeStub(directory, program);
      continue;
    }
    writeFileSync(join(directory, program), `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'test/stub-cli.mjs')}' '${directory}' ${program} "$@"\n`);
    chmodSync(join(directory, program), 0o755);
  }
  const recorded = (program: Program): RecordedCall[] => {
    const journal = join(directory, `${program}.jsonl`);
    if (!existsSync(journal)) return [];
    return readFileSync(journal, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line) as RecordedCall);
  };
  const journal = (name: string) => (existsSync(join(directory, name)) ? readFileSync(join(directory, name), 'utf8') : '');
  const started = (program: Program) => journal(`${program}.started`).length;
  /** What came in on stdin so far, also while it is still open. */
  const heard = (program: Program) => journal(`${program}.heard`);
  // A daemon that a test kills cannot stop the program it just started, which could still write here while the folder is removed.
  // Windows removes the folder with retries, and gives the id of a program that ended to another one.
  if (process.platform !== 'win32') onFileFinished(() => until('the stubs to stop', () => {
    const pids = runningStubs(directory);
    for (const pid of pids) {
      try {
        process.kill(pid, 'SIGKILL');
      } catch { /* It ended by itself. */ }
    }
    return pids.length === 0;
  }));
  const path = [directory, process.platform === 'win32' ? join(process.env.SystemRoot!, 'System32') : process.env.PATH].join(delimiter);
  return { directory, path, set, recorded, started, heard, running: () => runningStubs(directory) };
}
