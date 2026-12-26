import { chmodSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { processesNaming, root, type Home } from './helpers.js';

const PROGRAMS = ['claude', 'codex', 'grok', 'opencode', 'npm'] as const;
export type Program = (typeof PROGRAMS)[number];
export type Reply = { answer?: { text: string; tool_calls: { name: string; input: string }[] }; error?: string; stderr?: string; ownTool?: string; reconnects?: boolean; refused?: boolean; crash?: boolean; hang?: boolean };
export type Script = { signedIn?: boolean; catalogue?: boolean; version?: string; replies?: Reply[]; rejects?: string[]; login?: 'completes' | 'fails'; install?: { stdout?: string; stderr?: string; code?: number; hang?: boolean } };
export type RecordedCall = { args: string[]; env: Record<string, string>; prompt: string; image?: string; instructions: string };

/** Puts a stub in front of every program that agentd can start, so that no test runs a real one. */
export function installStubs(home: Home, scripts: Partial<Record<Program, Script>> = {}, missing?: Program) {
  const directory = join(home.path, 'stubs');
  mkdirSync(directory, { recursive: true });
  const set = (program: Program, script: Script) => writeFileSync(join(directory, `${program}.json`), JSON.stringify(script));
  for (const program of PROGRAMS) {
    set(program, scripts[program] ?? {});
    if (program === missing) continue;
    writeFileSync(join(directory, program), `#!/bin/sh\nexec '${process.execPath}' '${join(root, 'test/stub-cli.mjs')}' '${directory}' ${program} "$@"\n`);
    chmodSync(join(directory, program), 0o755);
  }
  const recorded = (program: Program): RecordedCall[] => {
    const journal = join(directory, `${program}.jsonl`);
    if (!existsSync(journal)) return [];
    return readFileSync(journal, 'utf8').split('\n').slice(0, -1).map((line) => JSON.parse(line) as RecordedCall);
  };
  return { directory, path: `${directory}:${process.env.PATH}`, set, recorded, running: () => processesNaming(directory) };
}
