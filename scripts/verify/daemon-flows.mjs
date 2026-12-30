import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createHmac } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { findChromium } from '../../tools/visual/browser.mjs';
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
      assert.match(await agent.cli('send', id, call('write_file', { path: 'kept.txt', content: 'milk\n' })), /\[needs approval\] I could not verify this action/);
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
  config: () => ({ mcpServers: { everything: { ...everything, safeTools: ['trigger-long-running-operation', 'echo'] } } }),
  async run({ agent, step }) {
    const assertCancelled = async (id) => {
      const { status, lastTurn } = await agent.session(id);
      assert.deepEqual([status, lastTurn.status], ['idle', 'cancelled']);
      assert.equal((await agent.results(id)).at(-1).status, 'cancelled');
    };
    const id = await agent.cli('new', 'stop');
    await step('stop ends a running tool call', async () => {
      await agent.cli('send', id, call('mcp__everything__trigger-long-running-operation', { duration: 60, steps: 60 }));
      const sending = agent.runCli('approve', ...(await agent.nextApproval()));
      await until('the tool to start', async () => (await agent.events(id)).some(({ kind }) => kind === 'tool_started'));
      assert.equal(await agent.stop(id), 'stopped');
      await assertCancelled(id);
      const { code, output } = await sending;
      assert.equal(code, 1);
      assert.match(output, /^\[turn cancelled\] stopped by the user$/m);
    });
    await step('the session answers the next message', async () => {
      await agent.cli('send', id, call('mcp__everything__echo', { message: 'still here' }));
      assert.match(await agent.cli('approve', ...(await agent.nextApproval())), /\[ok\] Echo: still here/);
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
      await agent.cli('send', id, call('memory_write', { fact: 'the shopping list is in notes/list.txt', category: 'workstream' }));
      assert.equal(await agent.cli('memory', 'list'), '');
      await agent.cli('approve', ...(await agent.nextApproval()));
      assert.match(await agent.cli('memory', 'list'), /\[workstream\] the shopping list is in notes\/list\.txt/);
    });
    await step('another session recalls the fact', async () => {
      const other = await agent.cli('new');
      assert.match(await agent.cli('send', other, 'recall shopping'), /- the shopping list is in notes\/list\.txt/);
    });
    await step('agentctl adds a fact once and finds it', async () => {
      await agent.cli('memory', 'add', 'the beta opens in May', '--subject', 'Sample app');
      await agent.cli('memory', 'add', 'The beta opens  in May.', '--subject', 'Sample app');
      assert.match(await agent.cli('memory', 'search', 'beta'), /^\d+  \[world\] Sample app: [^\n]+$/);
    });
    await step('agentctl memory remove deletes the facts', async () => {
      for (const { id: fact } of (await agent.http('GET', '/v1/memories')).memories) await agent.cli('memory', 'remove', String(fact));
      assert.equal(await agent.cli('memory', 'list'), '');
    });
  },
};

function installSkill(agent, folder, name, instructions) {
  const path = join(agent.home, folder);
  mkdirSync(path, { recursive: true });
  writeFileSync(join(path, 'SKILL.md'), `---\nname: ${name}\ndescription: Use to test ${name}.\n---\n\n${instructions}\n`);
}

const skills = {
  name: 'skills',
  async run({ agent, step }) {
    const file = join(agent.home, 'draft.md');
    const steps = 'Write three sections: done, next and blocked.';
    writeFileSync(file, `---\nname: Weekly report\ndescription: Use for the Friday report.\n---\n\n${steps}\n`);
    await step('agentctl skill save stores a skill in its own folder', async () => {
      await agent.cli('skill', 'save', 'weekly-report', file);
      assert.match(readFileSync(join(agent.home, 'skills/weekly-report/SKILL.md'), 'utf8'), /Write three sections/);
      assert.match(await agent.cli('skill', 'list'), /- weekly-report \(Weekly report\): Use for the Friday report\./);
      assert.match(await agent.cli('skill', 'show', 'weekly-report'), /Write three sections/);
    });
    const id = await agent.cli('new', 'skills');
    await step('a new session knows the skill, and reads it without asking', async () => {
      const known = await agent.cli('send', id, 'recall weekly-report');
      assert.match(known, /- weekly-report \(Weekly report\)/);
      assert.doesNotMatch(known, /Write three sections/);
      assert.match(await agent.cli('send', id, call('skill_load', { slug: 'weekly-report' })), /Write three sections/);
      assert.match(await agent.cli('send', id, call('skill_list', {})), /- weekly-report/);
    });
    await step('the assistant saves a skill only after approval', async () => {
      const packing = { slug: 'packing-list', name: 'Packing list', description: 'Use before a trip.', instructions: 'Start with the weather.' };
      await agent.cli('send', id, call('skill_save', packing));
      assert.equal(existsSync(join(agent.home, 'skills/packing-list')), false);
      await agent.cli('approve', ...(await agent.nextApproval()));
      assert.match(await agent.cli('skill', 'show', 'packing-list'), /Start with the weather\./);
    });
    await step('the assistant deletes a skill only after approval', async () => {
      await agent.cli('send', id, call('skill_delete', { slug: 'packing-list' }));
      assert.equal(existsSync(join(agent.home, 'skills/packing-list')), true);
      await agent.cli('approve', ...(await agent.nextApproval()));
      assert.equal(existsSync(join(agent.home, 'skills/packing-list')), false);
    });
    const usable = async () => (await agent.http('GET', '/v1/skills')).skills.map(({ slug }) => slug).sort();
    const load = (slug) => agent.cli('send', id, call('skill_load', { slug }));
    await step('a refresh finds the skills of every CLI provider, and every bot can use them without an approval', async () => {
      installSkill(agent, '.claude/skills/review', 'Code review', 'Read the whole change first.');
      writeFileSync(join(agent.home, '.claude/skills/review/style.md'), 'Prefer short names.');
      installSkill(agent, '.codex/skills/deploy', 'Deploy', 'Check the release notes.');
      installSkill(agent, '.grok/skills/triage', 'Triage', 'Sort by severity.');
      installSkill(agent, '.config/opencode/skills/weekly-report', 'Other report', 'Write one line.');
      const { skills } = await agent.http('POST', '/v1/pulled-skills/refresh');
      assert.deepEqual(
        skills.map(({ slug, provider, enabled, bots }) => [slug, provider, enabled, bots]),
        [['deploy', 'Codex', true, null], ['review', 'Claude Code', true, null], ['triage', 'Grok', true, null], ['weekly-report', 'OpenCode', true, null]],
      );
      assert.deepEqual(await usable(), ['deploy', 'review', 'triage', 'weekly-report']);
      assert.match(await load('review'), /Read the whole change first\./);
      assert.match(await load('triage'), /Sort by severity\./);
    });
    const pulled = async (slug) => (await agent.http('GET', '/v1/pulled-skills')).skills.find((skill) => skill.slug === slug);
    await step('agentctl skill review shows the text, and skill off and on decide who has it', async () => {
      const review = await pulled('review');
      assert.match(await agent.cli('skill', 'review', review.id), /^Folder: .*\n---\nname: Code review\n[^]*Read the whole change first\.\n\n==> style\.md <==\nPrefer short names\./);
      await agent.cli('skill', 'off', 'deploy');
      await agent.cli('skill', 'off', 'review');
      assert.match(await load('deploy'), /there is no such skill/);
      await agent.cli('skill', 'on', 'review');
      assert.match(await load('review'), /Read the whole change first\./);
    });
    await step('a skill can be for one bot, and the others do not get it', async () => {
      const other = await agent.cli('new', 'without review');
      const agents = [['ada', 'Ada', id], ['bo', 'Bo', other]].map(([bot, name, sessionId]) => ({ id: bot, name, instructions: '', selection: null, sessionId }));
      await agent.http('PUT', '/v1/agents', { agents });
      await agent.http('POST', '/v1/pulled-skills/access', { kind: 'skill', slug: 'review', bots: ['ada'] });
      assert.match(await load('review'), /Read the whole change first\./);
      assert.match(await agent.cli('send', other, call('skill_load', { slug: 'review' })), /there is no such skill/);
      await agent.http('POST', '/v1/pulled-skills/access', { kind: 'skill', slug: 'review', bots: null });
    });
    await step('the approval of an older app or agentctl is refused, and the skill stays as it was', async () => {
      const { id: version } = await pulled('review');
      await assert.rejects(agent.cli('skill', 'reject', version), /agentctl skill off/);
      await assert.rejects(agent.http('POST', `/v1/pulled-skills/${version}/decision`, { decision: 'reject' }), /Settings/);
      assert.equal((await pulled('review')).enabled, true);
    });
    await step('a saved skill wins over a provider skill with the same slug', async () => {
      assert.match(await load('weekly-report'), /Write three sections/);
    });
    await step('the choices stay after a restart, a changed skill is live, and a removed one is gone', async () => {
      installSkill(agent, '.claude/skills/review', 'Code review', 'Skip the tests.');
      rmSync(join(agent.home, '.grok/skills/triage'), { recursive: true });
      await agent.shutDown();
      await agent.boot();
      assert.deepEqual(await usable(), ['review', 'weekly-report']);
      assert.equal((await pulled('deploy')).enabled, false);
      assert.match(await load('review'), /Skip the tests\./);
    });
    await step('agentctl skill remove deletes the skill', async () => {
      await agent.cli('skill', 'remove', 'weekly-report');
      assert.match(await agent.cli('skill', 'list'), /- weekly-report \(Other report, from OpenCode\)/, 'the copy of the provider takes over');
    });
  },
};

const voice = {
  name: 'voice',
  async run({ agent, step }) {
    await step('the shared dictionary takes words, and one spelling of each', async () => {
      await agent.http('POST', '/v1/dictionary', { words: ['type script', 'Ada Lovelace', 'Skydocked'] });
      assert.deepEqual(await agent.http('POST', '/v1/dictionary', { words: ['TypeScript'] }), { words: ['Ada Lovelace', 'Skydocked', 'TypeScript'] });
      assert.deepEqual(await agent.http('DELETE', '/v1/dictionary/Skydocked'), { removed: true });
    });
    await step('a cleanup can be prepared before there is a transcript', async () => {
      assert.deepEqual(await agent.http('POST', '/v1/voice/cleanup/prepare', {}), { ok: true });
    });
    await step('cleanup shows the model the transcript, the draft, the words and the cue', async () => {
      const spoken = { transcript: 'meet monday scratch that tuesday', draft: 'Hi Ada,', words: ['Ada'], cue: 'scratch that' };
      const { text } = await agent.http('POST', '/v1/voice/cleanup', spoken);
      assert.deepEqual(JSON.parse(text), spoken);
      assert.deepEqual(await agent.http('GET', '/v1/sessions'), { sessions: [] });
    });
    const samples = Buffer.from([1, 0, 2, 0]);
    const asked = [];
    const speechServer = createServer(async (request, response) => {
      if (request.url !== '/v1/tts') return response.writeHead(404).end();
      const chunks = await request.toArray();
      asked.push({ key: request.headers.authorization, text: JSON.parse(Buffer.concat(chunks)).text });
      response.end(samples);
    }).listen(0, '127.0.0.1');
    await once(speechServer, 'listening');
    try {
      await step('the words are still there after a restart, with a speech service configured', async () => {
        await agent.shutDown();
        const baseURL = `http://127.0.0.1:${speechServer.address().port}/v1`;
        writeFileSync(join(agent.home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' }, providers: [{ kind: 'xai', baseURL }] }));
        await agent.boot();
        assert.deepEqual(await agent.http('GET', '/v1/dictionary'), { words: ['Ada Lovelace', 'TypeScript'] });
      });
      await step('speech needs the key of the service, then returns its samples', async () => {
        const hello = { provider: 'xai', text: 'Hello.' };
        await assert.rejects(agent.http('POST', '/v1/voice/speech', hello), /no API key/);
        await agent.client.call('PUT', '/v1/providers/xai/key', { value: 'xai-test-key-123' });
        const response = await fetch(`${agent.url}/v1/voice/speech`, {
          method: 'POST',
          headers: { authorization: `Bearer ${readFileSync(join(agent.home, 'token'), 'utf8').trim()}`, 'content-type': 'application/json' },
          body: JSON.stringify(hello),
        });
        assert.deepEqual(Buffer.from(await response.arrayBuffer()), samples);
        assert.deepEqual(asked, [{ key: 'Bearer xai-test-key-123', text: 'Hello.' }]);
      });
    } finally {
      speechServer.close();
    }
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

const routines = {
  name: 'routines',
  async run({ agent, step }) {
    const file = join(agent.home, 'workspace/report.txt');
    const ask = (method, path = '', body) => agent.http(method, `/v1/routines${path}`, body);
    const runIs = (id, outcome) =>
      until(`a run that is ${outcome}`, async () => {
        const [run] = (await ask('GET', `/${id}/runs`)).runs;
        return run?.outcome === outcome && run;
      });
    const id = await step('a routine is created on an interval', async () => {
      const routine = await ask('POST', '', {
        title: 'Report',
        prompt: call('write_file', { path: 'report.txt', content: 'done\n' }),
        schedule: { kind: 'interval', everySeconds: 3600 },
      });
      assert.deepEqual(await ask('GET'), { routines: [routine] });
      return routine.id;
    });
    await step('Run now waits for approval before it writes', async () => {
      await ask('POST', `/${id}/run`);
      await runIs(id, 'waiting_approval');
      assert.equal(existsSync(file), false);
      await assert.rejects(ask('POST', `/${id}/run`), /409/);
    });
    await step('the waiting run survives a restart, and denying it writes nothing', async () => {
      await agent.shutDown();
      await agent.boot();
      await runIs(id, 'waiting_approval');
      await agent.cli('deny', ...(await agent.nextApproval()));
      await runIs(id, 'completed');
      assert.equal(existsSync(file), false);
    });
    await step('an approved run writes the file', async () => {
      await ask('POST', `/${id}/run`);
      await runIs(id, 'waiting_approval');
      await agent.cli('approve', ...(await agent.nextApproval()));
      await runIs(id, 'completed');
      assert.equal(readFileSync(file, 'utf8'), 'done\n');
    });
    await step('a stopped run stays stopped', async () => {
      const { id: turnId, sessionId } = await ask('POST', `/${id}/run`);
      await runIs(id, 'waiting_approval');
      assert.deepEqual(await agent.http('POST', `/v1/sessions/${sessionId}/stop`, { turnId }), { result: 'stopped' });
      await runIs(id, 'stopped');
      assert.equal(await agent.cli('approvals'), '');
    });
    await step('a cron schedule starts runs, and pausing ends them', async () => {
      const changed = await ask('PATCH', `/${id}`, { prompt: 'say hello', schedule: { kind: 'cron', expression: '* * * * * *', timezone: 'UTC' } });
      assert.deepEqual([changed.title, changed.prompt], ['Report', 'say hello']);
      assert.equal((await runIs(id, 'completed')).trigger, 'schedule');
      const paused = await ask('PATCH', `/${id}`, { paused: true });
      assert.deepEqual([paused.paused, paused.nextRunAt], [true, null]);
      const { length } = (await ask('GET', `/${id}/runs`)).runs;
      await new Promise((resolve) => setTimeout(resolve, 2_500));
      assert.equal((await ask('GET', `/${id}/runs`)).runs.length, length);
      assert.notEqual((await ask('PATCH', `/${id}`, { paused: false })).nextRunAt, null);
    });
    await step('a deleted routine is gone', async () => {
      assert.deepEqual(await ask('DELETE', `/${id}`), { removed: true });
      await assert.rejects(ask('GET', `/${id}`), /404/);
    });
  },
};

const browser = {
  name: 'browser',
  config: () => ({ browser: { path: findChromium(), idleMs: 1_500 } }),
  async run({ agent, step }) {
    const profile = join(agent.home, 'chromium-profile');
    const id = await agent.cli('new', 'browser');
    await step('Chromium does not run before a page is opened', async () => {
      assert.match(await agent.cli('send', id, call('browser_read', {})), /no page is open in this chat/);
      assert.equal(existsSync(profile), false);
    });
    await step('opening a page waits for approval when the review is unclear', async () => {
      assert.match(await agent.cli('send', id, call('browser_open', { url: agent.url })), /\[needs approval\] I could not verify this action/);
      assert.equal(existsSync(profile), false);
    });
    await step('the browser starts, and cannot reach agentd on this computer', async () => {
      await agent.cli('approve', ...(await agent.nextApproval()));
      const { status, output } = (await agent.results(id)).at(-1);
      assert.equal(status, 'error');
      assert.match(output, /not on the public internet/);
      assert.equal(existsSync(profile), true);
    });
    await step('the idle browser stops and leaves no profile', () => until('the profile to be deleted', () => !existsSync(profile)));
    await step('a person can watch the browser of a Bot and use it, under the same address rules', async () => {
      const views = [];
      const stop = new AbortController();
      const watching = readViews(agent, 'bot-pip', stop.signal, (view) => views.push(view)).catch((error) => {
        if (!stop.signal.aborted) throw error;
      });
      await until('the live view to be closed', () => views.at(-1)?.kind === 'closed');
      const open = { page: null, action: { kind: 'open', url: agent.url } };
      await assert.rejects(agent.http('POST', '/v1/browser/bots/bot-pip/actions', open), /not on the public internet/);
      await until('a picture of the page', () => views.some(({ kind, image }) => kind === 'page' && Buffer.from(image, 'base64').subarray(0, 2).toString('hex') === 'ffd8'));
      await until('the page to close when idle', () => views.at(-1)?.kind === 'closed');
      stop.abort();
      await watching;
      await until('the profile to be deleted', () => !existsSync(profile));
    });
    await step('a saved login is encrypted, and its password never comes back', async () => {
      const { EncryptedFileKeychain } = await import('../../dist/keychain.js');
      // A home that uses the encrypted file keeps it, so this never reaches the keyring of the person who runs it.
      await new EncryptedFileKeychain(agent.home).set('verify', 'unused');
      const password = 'verify-live-password';
      await agent.client.call('PUT', '/v1/browser/logins/www.example.com', { username: 'pip', password });
      const saved = await agent.http('GET', '/v1/browser/logins');
      assert.deepEqual(saved, { store: 'encrypted-file', logins: [{ site: 'www.example.com', username: 'pip' }] });
      const files = readdirSync(agent.home, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile());
      const holding = files.map(({ parentPath, name }) => join(parentPath, name)).filter((path) => readFileSync(path).includes(password));
      assert.deepEqual(holding, []);
      await agent.http('DELETE', '/v1/browser/logins/www.example.com');
      assert.deepEqual((await agent.http('GET', '/v1/browser/logins')).logins, []);
    });
  },
};

const triggers = {
  name: 'triggers',
  async run({ agent, step }) {
    const file = join(agent.home, 'workspace/report.txt');
    const sign = (secret, id, body) => {
      const sentAt = Math.floor(Date.now() / 1000);
      const signature = createHmac('sha256', Buffer.from(secret.replace('whsec_', ''), 'base64')).update(`${id}.${sentAt}.${body}`).digest('base64');
      return { 'webhook-id': id, 'webhook-timestamp': String(sentAt), 'webhook-signature': `v1,${signature}` };
    };
    const schedule = { kind: 'event', source: { kind: 'webhook' }, filter: [{ path: 'branch', op: 'is', value: 'main' }], maxRunsPerHour: 1 };
    const id = await step('a routine is created that a webhook starts', async () => {
      const routine = await agent.http('POST', '/v1/routines', { title: 'Broken build', prompt: call('write_file', { path: 'report.txt', content: 'broken\n' }), schedule });
      assert.deepEqual([routine.nextRunAt, routine.schedule.cooldownSeconds], [null, 0]);
      return routine.id;
    });
    const events = async () => (await agent.http('GET', `/v1/routines/${id}/events`)).events;
    const secret = await step('its secret is shown once, and is in no file', async () => {
      const { secret: made } = await agent.client.call('POST', `/v1/routines/${id}/hook-secret`, {});
      const { hook } = await agent.http('GET', `/v1/routines/${id}/events`);
      assert.deepEqual(hook, { url: `${agent.url}/hooks/${id}`, isPublic: false, hasSecret: true });
      for (const name of ['agentd.sqlite', 'agentd.sqlite-wal', 'secrets.json']) {
        const path = join(agent.home, name);
        assert.equal(existsSync(path) && readFileSync(path).includes(made.replace('whsec_', '')), false, name);
      }
      return made;
    });
    const deliver = async (messageId, payload, key = secret) => {
      const body = JSON.stringify(payload);
      const response = await fetch(`${agent.url}/hooks/${id}`, { method: 'POST', headers: { 'content-type': 'application/json', ...sign(key, messageId, body) }, body });
      return response.status;
    };
    await step('a dry run tells which events match, and starts nothing', async () => {
      const { results } = await agent.http('POST', '/v1/triggers/test', { schedule, routineId: id });
      assert.deepEqual(results.map(({ matched }) => matched), [true]);
      assert.deepEqual(await events(), []);
    });
    await step('a wrong signature is refused, and leaves no event', async () => {
      assert.equal(await deliver('m0', { branch: 'main' }, 'whsec_d3Jvbmcgc2VjcmV0'), 401);
      assert.deepEqual(await events(), []);
    });
    await step('the filter, the dedupe key and the hourly cap each hold back an event', async () => {
      for (const [messageId, branch] of [['m1', 'other'], ['m2', 'main'], ['m2', 'main'], ['m3', 'main']]) assert.equal(await deliver(messageId, { branch }), 202);
      assert.deepEqual((await events()).map(({ outcome }) => outcome), ['rate_limited', 'matched', 'filtered']);
      assert.equal((await agent.http('GET', `/v1/routines/${id}/runs`)).runs.length, 1);
    });
    await step('Auto-review asks before an outside event writes a file', async () => {
      const [{ sessionId }] = (await events()).filter(({ outcome }) => outcome === 'matched');
      await until('the approval', async () => (await agent.session(sessionId)).status === 'waiting_approval');
      assert.equal(existsSync(file), false);
      await agent.cli('approve', ...(await agent.nextApproval()));
      await until('the end of the run', async () => (await agent.session(sessionId)).lastTurn?.status === 'completed');
      assert.equal(readFileSync(file, 'utf8'), 'broken\n');
    });
  },
};

async function readViews({ home, url }, bot, signal, emit) {
  const token = readFileSync(join(home, 'token'), 'utf8').trim();
  const { body } = await fetch(`${url}/v1/browser/bots/${bot}/stream`, { headers: { authorization: `Bearer ${token}` }, signal });
  let unread = '';
  for await (const chunk of body.pipeThrough(new TextDecoderStream())) {
    const lines = (unread + chunk).split('\n');
    unread = lines.pop();
    for (const line of lines) if (line.startsWith('data: ')) emit(JSON.parse(line.slice('data: '.length)));
  }
}

export const daemonFlows = [sessions, approvals, stop, memory, skills, voice, cron, routines, triggers, browser].map(daemonFlow);
