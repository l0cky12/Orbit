import { execFile, spawnSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { describe, it } from 'vitest';
import { makeHome, runCli } from './helpers.js';

const run = promisify(execFile);
const installed = (shell: string) => spawnSync(shell, ['--version']).error === undefined;
const home = makeHome();

async function scriptFile(shell: string): Promise<string> {
  const { code, stdout } = await runCli(home, 'completion', shell);
  if (code !== 0) throw new Error(`agentctl completion ${shell} exited with ${code}`);
  const path = join(home.path, `agentctl.${shell}`);
  writeFileSync(path, stdout);
  return path;
}

const COMPLETE_IN_BASH = 'source "$1"; COMP_WORDS=("${@:2}"); COMP_CWORD=$((${#COMP_WORDS[@]} - 1)); _agentctl; printf "%s\\n" "${COMPREPLY[@]}"';

async function bashOffers(line: string): Promise<string[]> {
  const { stdout } = await run('bash', ['-c', COMPLETE_IN_BASH, 'bash', await scriptFile('bash'), ...line.split(' ')], { cwd: home.path });
  return stdout.split('\n').filter(Boolean);
}

async function usage(): Promise<Map<string, string[]>> {
  const { stdout } = await runCli(home, '--help');
  const commands = new Map<string, string[]>();
  for (const [, name = '', subcommand] of stdout.matchAll(/(?:^ {2}|\| )([a-z]+)(?: ([a-z-]+))?/gm)) {
    commands.set(name, [...(commands.get(name) ?? []), ...(subcommand ? [subcommand] : [])]);
  }
  return commands;
}

describe('agentctl completion', () => {
  it('offers every command in the usage, and --help', async ({ expect }) => {
    expect((await bashOffers('agentctl ')).sort()).toEqual([...(await usage()).keys(), '--help'].sort());
  });

  it('offers the subcommands that the usage lists for each group', async ({ expect }) => {
    for (const [group, subcommands] of await usage()) {
      if (subcommands.length === 0) continue;
      const offered = (await bashOffers(`agentctl ${group} `)).filter((word) => !word.startsWith('--'));
      expect(new Set(offered), group).toEqual(new Set(subcommands));
    }
  });

  it('completes flags, the values of a flag, and file names', async ({ expect }) => {
    writeFileSync(join(home.path, 'agentd.log'), '');
    expect(await bashOffers('agentctl logs --')).toEqual(['--follow', '--lines', '--file']);
    expect(await bashOffers('agentctl memory list --category ')).toEqual(['user_profile', 'world', 'behavior', 'workstream']);
    expect(await bashOffers('agentctl logs --lines ')).toEqual([]);
    expect(await bashOffers('agentctl logs --file agentd.')).toEqual(['agentd.log']);
    expect(await bashOffers('agentctl completion ')).toEqual(['bash', 'zsh', 'fish']);
    expect(await bashOffers('agentctl skill show ')).toEqual([]);
  });

  it('prints a bash script that parses', async () => {
    await run('bash', ['-n', await scriptFile('bash')]);
  });

  it.skipIf(!installed('zsh'))('prints a zsh script that parses and registers itself', async ({ expect }) => {
    const path = await scriptFile('zsh');
    await run('zsh', ['-n', path]);
    const { stdout } = await run('zsh', ['-fc', 'compdef() { print -r -- "$@"; }; source "$1"', 'zsh', path]);
    expect(stdout).toBe('_agentctl agentctl\n');
  });

  it.skipIf(!installed('fish'))('prints a fish script that parses and completes subcommands', async ({ expect }) => {
    const path = await scriptFile('fish');
    await run('fish', ['--no-execute', path]);
    const { stdout } = await run('fish', ['--no-config', '-c', 'source $argv[1]; complete -C "agentctl cron "', path]);
    expect(stdout.split('\n').filter(Boolean)).toEqual(['add', 'list', 'remove', 'runs']);
  });

  it('refuses a shell it does not know', async ({ expect }) => {
    const { code, stderr } = await runCli(home, 'completion', 'powershell');
    expect(code).toBe(1);
    expect(stderr).toBe('agentctl: name a shell: agentctl completion <bash|zsh|fish>\n');
  });
});
