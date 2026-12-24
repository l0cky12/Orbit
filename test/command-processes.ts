import { readdirSync, readFileSync } from 'node:fs';
import type { Home } from './helpers.js';

export type CommandProcess = { pid: string; argv: string[] };

export function commandProcesses(home: Home): CommandProcess[] {
  return readdirSync('/proc').flatMap((pid) => {
    try {
      if (!/^\d+$/.test(pid) || !readFileSync(`/proc/${pid}/environ`, 'utf8').includes(`AGENTD_OWNER=${home.path}:command`)) return [];
      return [{ pid, argv: readFileSync(`/proc/${pid}/cmdline`, 'utf8').split('\0') }];
    } catch {
      return [];
    }
  });
}
