import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'vitest';
import { CliProvider } from '../src/cli-provider.js';
import { CliRunner } from '../src/cli-runner.js';
import { codexCli } from '../src/codex-cli.js';
import type { ModelRequest } from '../src/provider.js';
import { makeHome } from './helpers.js';
import { installNodeStub } from './stubs.js';

const request: ModelRequest = { system: '', tools: [], messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }] }], allowTools: true };

/** A Codex that answers `--version` with `versionCommand`, notes every start, and leaves the rest to the stub CLI. */
function installCodex(versionCommand: string) {
  const home = makeHome();
  const directory = join(home.path, 'stubs');
  const starts = join(directory, 'starts');
  mkdirSync(directory);
  writeFileSync(join(directory, 'codex.json'), JSON.stringify({ replies: [{ answer: { text: 'done', tool_calls: [] } }] }));
  const install = (answer: string) => installNodeStub(directory, 'codex', `
    import { appendFileSync } from 'node:fs';
    appendFileSync(${JSON.stringify(starts)}, process.argv[2] + '\\n');
    if (process.argv[2] === '--version') {
      ${answer}
      process.exit(0);
    }`);
  install(versionCommand);
  const provider = new CliProvider(codexCli, new CliRunner(home.path, [directory]), { model: 'gpt-full', effort: 'high' });
  return {
    install,
    turn: () => provider.complete(request, new AbortController().signal),
    starts: () => (existsSync(starts) ? readFileSync(starts, 'utf8').trim().split('\n') : []),
  };
}

describe.concurrent('the version of Codex', () => {
  it.for(['0.179.0', '0.180.0'])('starts a turn with the tested version %s', async (version, { expect }) => {
    const codex = installCodex(`console.log('codex-cli ${version}');`);
    expect((await codex.turn()).content).toEqual([{ type: 'text', text: 'done' }]);
    expect(codex.starts()).toEqual(['--version', 'debug', 'exec']);
  });

  it.for(['0.178.0', '0.180.1', '0.181.0', '1.0.0', '0.180.0-alpha.1', '10.180.0'])('refuses the untested version %s before a turn starts', async (version, { expect }) => {
    const codex = installCodex(`console.log('codex-cli ${version}');`);
    await expect(codex.turn()).rejects.toThrow(`this is version ${version}, and agentd works only with the versions it was tested with (0.179.0, 0.180.0)`);
    expect(codex.starts()).toEqual(['--version']);
  });

  it.for([
    ['no output', ''],
    ['other text', "console.log('command not supported');"],
    ['a bare number', "console.log('0.180.0');"],
    ['a second line', "console.log('codex-cli 0.180.0\\ncodex-cli 9.0.0');"],
    ['an error exit', "console.log('codex-cli 0.180.0'); process.exit(1);"],
    ['a crash', "console.log('codex-cli 0.180.0'); process.kill(process.pid, process.platform === 'win32' ? 'SIGKILL' : 'SIGSEGV');"],
  ] as const)('refuses a version answer with %s before a turn starts', async ([, versionCommand], { expect }) => {
    const codex = installCodex(versionCommand);
    await expect(codex.turn()).rejects.toThrow('Codex was not started: it did not report its version');
    expect(codex.starts()).toEqual(['--version']);
  });

  it('checks again on each turn, because Codex can update itself', async ({ expect }) => {
    const codex = installCodex("console.log('codex-cli 0.180.0');");
    await codex.turn();
    codex.install("console.log('codex-cli 0.181.0');");
    await expect(codex.turn()).rejects.toThrow('this is version 0.181.0');
    expect(codex.starts()).toEqual(['--version', 'debug', 'exec', '--version']);
  });
});
