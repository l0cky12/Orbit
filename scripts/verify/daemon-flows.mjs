import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { call, daemonFlow, root, until } from './harness.mjs';

const everything = { command: process.execPath, args: [join(root, 'node_modules/@modelcontextprotocol/server-everything/dist/index.js')] };

const sessions = {
  name: 'sessions',
  async run({ agent, step }) {
    await step('health answers with the token, and is refused without it', async () => {
      assert.deepEqual(await agent.http('GET', '/v1/health'), { status: 'ok' });
      assert.equal((await fetch(`${agent.url}/v1/health`)).status, 401);
    });
    const id = await step('agentctl new creates a session', () => agent.cli('new', 'errands'));
    await step('agentctl send runs a turn to its end', async () => {
      const printed = await agent.cli('send', id, call('list_files', { path: '.' }));
      assert.match(printed, /\[ok\]/);
      assert.match(printed, /\[turn completed\]/);
      const { status, lastTurn } = await agent.session(id);
      assert.deepEqual([status, lastTurn.status], ['idle', 'completed']);
    });
    await step('agentctl watch prints a new turn, for one session and for all', async () => {
      const watched = await agent.cli('new', 'watched');
      for (const [args, message] of [[[watched], 'for one session'], [[], 'for all sessions']]) {
        await agent.watch(args, async (sees) => {
          await sees(watched);
          await agent.cli('send', watched, message);
          await sees(message);
        });
      }
    });
    await step('the session is still there after a restart', async () => {
      const before = await agent.events(id);
      await agent.shutDown();
      assert.equal((await agent.runCli('sessions')).code, 1);
      await agent.boot();
      assert.match(await agent.cli('sessions'), new RegExp(`${id}  idle  errands`));
      assert.deepEqual(await agent.events(id), before);
    });
  },
};

const approvals = {
  name: 'approvals',
  async run({ agent, step }) {
    const path = (name) => join(agent.home, 'workspace', name);
    const id = await agent.cli('new', 'approvals');
    await step('writing a file waits for approval', async () => {
      assert.match(await agent.cli('send', id, call('write_file', { path: 'kept.txt', content: 'milk\n' })), /\[needs approval\] writes a file/);
      assert.equal((await agent.session(id)).status, 'waiting_approval');
      assert.equal(existsSync(path('kept.txt')), false);
    });
    await step('agentctl approve lets the call run', async () => {
      assert.match(await agent.cli('approve', ...(await agent.nextApproval())), /\[turn completed\]/);
      assert.equal(readFileSync(path('kept.txt'), 'utf8'), 'milk\n');
    });
    await step('agentctl deny keeps the call from running', async () => {
      await agent.cli('send', id, call('write_file', { path: 'refused.txt', content: 'eggs\n' }));
      await agent.cli('deny', ...(await agent.nextApproval()), 'not today');
      assert.equal(existsSync(path('refused.txt')), false);
      const { status, output } = (await agent.results(id)).at(-1);
      assert.equal(status, 'denied');
      assert.match(output, /not today/);
      assert.equal(await agent.cli('approvals'), '');
    });
  },
};

const stop = {
  name: 'stop',
  config: { mcpServers: { everything: { ...everything, safeTools: ['trigger-long-running-operation', 'echo'] } } },
  async run({ agent, step }) {
    const assertCancelled = async (id) => {
      const { status, lastTurn } = await agent.session(id);
      assert.deepEqual([status, lastTurn.status], ['idle', 'cancelled']);
      assert.equal((await agent.results(id)).at(-1).status, 'cancelled');
    };
    const id = await agent.cli('new', 'stop');
    await step('stop ends a running tool call', async () => {
      const sending = agent.runCli('send', id, call('mcp__everything__trigger-long-running-operation', { duration: 60, steps: 60 }));
      await until('the tool to start', async () => (await agent.events(id)).some(({ kind }) => kind === 'tool_started'));
      assert.equal(await agent.stop(id), 'stopped');
      await assertCancelled(id);
      assert.equal((await sending).code, 0);
    });
    await step('the session answers the next message', async () => {
      assert.match(await agent.cli('send', id, call('mcp__everything__echo', { message: 'still here' })), /\[ok\] Echo: still here/);
    });
    await step('stop cancels a call that waits for approval', async () => {
      await agent.cli('send', id, call('write_file', { path: 'never.txt', content: 'x' }));
      const waiting = await agent.nextApproval();
      assert.equal(await agent.stop(id), 'stopped');
      await assertCancelled(id);
      assert.equal(await agent.cli('approvals'), '');
      assert.equal((await agent.runCli('approve', ...waiting)).code, 1);
      assert.equal(existsSync(join(agent.home, 'workspace/never.txt')), false);
    });
    await step('stop with no running turn changes nothing', async () => {
      const before = await agent.events(id);
      assert.equal(await agent.stop(id), 'not_running');
      assert.deepEqual(await agent.events(id), before);
    });
  },
};

const memory = {
  name: 'memory',
  async run({ agent, step }) {
    const id = await agent.cli('new', 'memory');
    await step('a fact is saved after approval', async () => {
      await agent.cli('send', id, call('remember', { fact: 'the shopping list is in notes/list.txt' }));
      assert.equal(await agent.cli('memory', 'list'), '');
      await agent.cli('approve', ...(await agent.nextApproval()));
      assert.match(await agent.cli('memory', 'list'), /the shopping list is in notes\/list\.txt/);
    });
    await step('another session recalls the fact', async () => {
      const other = await agent.cli('new');
      assert.match(await agent.cli('send', other, 'recall shopping'), /- the shopping list is in notes\/list\.txt/);
    });
    await step('agentctl memory remove deletes the fact', async () => {
      const [{ id: fact }] = (await agent.http('GET', '/v1/memories')).memories;
      await agent.cli('memory', 'remove', String(fact));
      assert.equal(await agent.cli('memory', 'list'), '');
    });
  },
};

const cron = {
  name: 'cron',
  async run({ agent, step }) {
    const [job] = await step('agentctl cron add schedules a job', async () => {
      const added = await agent.cli('cron', 'add', '* * * * * *', 'recall nothing', '--timezone', 'UTC');
      assert.match(await agent.cli('cron', 'list'), /recall nothing/);
      return added.split(/\s+/);
    });
    await step('the job runs in a session of its own', async () => {
      const runs = await until('a scheduled run', () => agent.cli('cron', 'runs', job));
      const [, woken] = /session (\S+)/.exec(runs);
      const { title, lastTurn } = await until('the scheduled turn to end', async () => {
        const view = await agent.session(woken);
        return view.status === 'idle' && view.lastTurn && view;
      });
      assert.deepEqual([title, lastTurn.status], ['Scheduled: recall nothing', 'completed']);
    });
    await step('agentctl cron remove deletes the job', async () => {
      await agent.cli('cron', 'remove', job);
      assert.equal(await agent.cli('cron', 'list'), '');
    });
  },
};

export const daemonFlows = [sessions, approvals, stop, memory, cron].map(daemonFlow);
