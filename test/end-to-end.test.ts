import { it } from 'vitest';
import { call, everythingServer, makeHome, runCli, spawnDaemon, until } from './helpers.js';

it('runs the whole product through agentctl', async ({ expect }) => {
  const home = makeHome({ mcpServers: { everything: { command: process.execPath, args: [everythingServer], safeTools: ['echo'] } } });
  const daemon = await spawnDaemon(home);
  const cli = async (...args: string[]) => {
    const { code, stdout, stderr } = await runCli(home, ...args);
    expect(stderr, args.join(' ')).toBe('');
    expect(code, args.join(' ')).toBe(0);
    return stdout;
  };
  const approveNext = async () => {
    const [session = '', callId = ''] = (await cli('approvals')).split(/\s+/);
    return cli('approve', session, callId);
  };

  const session = (await cli('new', 'errands')).trim();
  const steps = [
    call('write_file', { path: 'notes/list.txt', content: 'milk\neggs\n' }),
    call('run_command', { program: 'wc', args: ['-l', 'notes/list.txt'] }),
    call('read_file', { path: 'notes/list.txt' }),
    call('remember', { fact: 'the shopping list is in notes/list.txt' }),
    call('mcp__everything__echo', { message: 'from mcp' }),
  ];
  expect(await cli('send', session, steps.join('\n'))).toContain('[needs approval] writes a file');
  expect(await approveNext()).toContain('[needs approval] runs a program');
  const read = await approveNext();
  expect(read).toContain('2 notes/list.txt');
  expect(read).toContain('[ok] milk\neggs');
  const finished = await approveNext();
  expect(finished).toContain('[ok] Echo: from mcp');
  expect(finished).toContain('[turn completed]');

  await daemon.kill('SIGTERM');
  expect((await runCli(home, 'sessions')).code).toBe(1);
  await spawnDaemon(home);
  expect(await cli('sessions')).toContain(`${session}  idle  errands`);
  const later = (await cli('new')).trim();
  expect(await cli('send', later, 'recall shopping')).toContain('- the shopping list is in notes/list.txt');

  const [job = ''] = (await cli('cron', 'add', '* * * * * *', 'recall shopping', '--timezone', 'UTC')).split(/\s+/);
  const runs = await until('a scheduled run', async () => (await cli('cron', 'runs', job)).trim());
  await cli('cron', 'remove', job);
  expect(await cli('cron', 'list')).toBe('');
  const woken = /session (\S+)/.exec(runs)?.[1] ?? '';
  await until('the woken session to finish', async () => (await cli('sessions')).includes(`${woken}  idle  Scheduled: recall shopping`));
  expect(daemon.log.filter((line) => line.includes('"level":"error"'))).toEqual([]);

  await cli('memory', 'remove', '1');
  expect(await cli('memory', 'list')).toBe('');
});
