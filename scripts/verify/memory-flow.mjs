import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../../tools/visual/browser.mjs';
import { call, daemonFlow, listen, root, servePage, until } from './harness.mjs';
import { watching } from './page.mjs';

const textOf = ({ content }) => (typeof content === 'string' ? content : (content ?? []).map(({ text = '' }) => text).join('\n'));

/** Answers the checks by simple rules. scripts/memory-sharing/evaluate.mjs scores real models on them. */
async function judge(system, input) {
  const { CONFLICT_PROMPT, SOURCE_PROMPT, TOPIC_PROMPT } = await import('../../dist/memories/checks.js');
  if (system.startsWith('Review one Skydocked action.') &&
      (input.action.name === 'memory_look_up' || (input.action.name === 'memory_write' && input.action.input.share && !/between us/i.test(input.messages.at(-1))))) {
    return { requested: true, reversible: true, impact: 'ordinary', audience: 'self', authority: 'none', ruleIndex: null,
      summary: 'Use a fact within your Bots.', match: 'none', risk: 'ordinary', reason: 'unknown' };
  }
  if (system === TOPIC_PROMPT) return { topic: /insulin|doctor|asthma/i.test(input.fact) ? 'health' : /rent|savings/i.test(input.fact) ? 'money' : 'none' };
  if (system === SOURCE_PROMPT) return { told: false, official: false, reason: input.messages.some((text) => /between us/i.test(text)) ? 'private' : 'fine' };
  if (system === CONFLICT_PROMPT) return { conflict: input.saved.filter(({ fact }) => /until \d/.test(fact) && /until \d/.test(input.new.fact)).map(({ n }) => n) };
  if (system.startsWith('A Bot asks one question')) {
    const wanted = input.question.toLowerCase().match(/[a-z]{5,}/g) ?? [];
    const lines = input.sentences.split('\n');
    const answer = lines.flatMap((line, index) => (wanted.some((word) => line.toLowerCase().includes(word)) ? [index + 1] : []));
    return { answer: answer.slice(0, 1), context: 'The user is planning their week.', private: false };
  }
  return null;
}

/** A model behind an OpenAI-compatible address. It runs the `call` lines of the last message, as the fake provider does. */
const startModel = () => listen(async (request, response) => {
  const { messages } = JSON.parse(await new Response(request).text());
  const [{ content: system }, ...rest] = messages;
  const send = (delta, reason) => response.writeHead(200, { 'content-type': 'text/event-stream' }).end(`data: ${JSON.stringify({ model: 'stand-in', choices: [{ delta, finish_reason: reason }], usage: { prompt_tokens: 10, completion_tokens: 5 } })}\n\ndata: [DONE]\n\n`);
  const last = rest.findLastIndex(({ role }) => role === 'user');
  const asked = textOf(rest[last]);
  const verdict = await judge(system, asked.startsWith('{') ? JSON.parse(asked) : {});
  if (verdict) return send({ content: JSON.stringify(verdict) }, 'stop');
  const turn = rest.slice(last + 1);
  const scripted = [asked, ...turn.filter(({ role }) => role === 'tool').map(textOf)].flatMap((text) => [...text.matchAll(/^call (\S+) (.+)$/gm)]);
  const next = scripted[turn.flatMap(({ tool_calls: calls }) => calls ?? []).length];
  if (next) return send({ tool_calls: [{ index: 0, id: `call_${Date.now()}_${Math.random().toString(36).slice(2)}`, function: { name: next[1], arguments: next[2] } }] }, 'tool_calls');
  const word = /^recall (.+)$/m.exec(asked)?.[1];
  if (word) return send({ content: system.split('\n').filter((line) => line.includes(word)).join('\n') || `nothing about ${word}` }, 'stop');
  return send({ content: 'Noted.' }, 'stop');
});

/** Answers the page like the Rust side of the desktop app, and passes what it asks about memory to the real agentd. */
function standInShell(bots) {
  const callbacks = new Map();
  const ask = async (path, method = 'GET', body) => {
    const answer = await fetch(path, { method, ...(body && { body: JSON.stringify(body) }) });
    const value = await answer.json();
    if (!answer.ok) throw { kind: 'refused', message: value.error };
    return value;
  };
  const answers = {
    home_status: () => ({ kind: 'local' }),
    chat_reminders: () => ({ items: [] }),
    claim_reminders: () => ({ bots: [] }),
    load_documents: () => globalThis.savedDocuments ?? {},
    provider_overview: () => ({ configured: { provider: 'fake', model: null, effort: null }, cli: [], api: [] }),
    desktop_status: () => ({ agentd: { state: 'connected', url: 'http://127.0.0.1' }, shortcut: { state: 'off' }, trayShown: false, notifications: null, hyprland: null, openAtLogin: false }),
    async follow({ botId, updates }) {
      const session = bots[botId] ?? Object.values(bots)[0];
      let index = 0;
      const send = (message) => callbacks.get(updates.id)({ index: index++, message });
      let after = 0;
      send({ kind: 'opening', lastSeq: (await ask(`/v1/sessions/${session}`)).lastSeq });
      const read = async () => {
        const { events } = await ask(`/v1/sessions/${session}/events?after=${after}`);
        after = events.at(-1)?.seq ?? after;
        if (events.length > 0) send({ kind: 'events', events });
        setTimeout(read, 50);
      };
      await read();
    },
    list_memories: async ({ query }) => (await ask(`/v1/memories?${new URLSearchParams({ query })}`)).memories,
    trace_memories: () => ask('/v1/memories/sources'),
    make_memory_private: ({ memoryId }) => ask(`/v1/memories/${memoryId}/private`, 'POST', {}),
    undo_share: ({ botId, callId }) => ask('/v1/memories/undo-share', 'POST', { sessionId: bots[botId] ?? Object.values(bots)[0], callId }),
  };
  globalThis.isTauri = true;
  globalThis.asked = [];
  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  globalThis.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: (run) => callbacks.set(callbacks.size + 1, run).size,
    unregisterCallback: () => {},
    invoke: async (command, args) => {
      globalThis.asked.push([command, args]);
      return (await answers[command]?.(args)) ?? null;
    },
  };
}

const share = (fact, quote, more = {}) => call('memory_write', { fact, share: true, category: 'user_profile', source: { kind: 'said', quote }, ...more });

async function usePage({ agent, step, folder, bots }) {
  const page = await servePage(agent);
  const browser = await launch();
  try {
    const tab = await browser.page({ width: 1280, height: 860 });
    const { becomes, shows, says, shoot } = watching(tab, folder);
    await tab.call('Page.addScriptToEvaluateOnNewDocument', { source: `(${standInShell})(${JSON.stringify(bots)})` });
    await step('the chat of a Bot shows what it shared, with Undo, and an approval card for a health fact', async () => {
      await tab.open(`${page.url}/?theme=dark`);
      await shows('.dialog-onboarding[open]');
      // The app writes its own document first. The second visit finds the Bots of agentd in it.
      const saved = await until('the app to save its Bots', () => tab.evaluate(`globalThis.asked.findLast(([command, args]) => command === 'save_document' && args.key === 'skydocked')?.[1].text`));
      const { version, value } = JSON.parse(saved);
      const [first] = value.world.bots;
      const team = Object.keys(bots).map((id, index) => ({ ...first, id, name: id[0].toUpperCase() + id.slice(1), primary: index === 0 }));
      const profile = JSON.stringify({ version, value: { ...value, view: { ...value.view, selected: team[0].id }, world: { ...value.world, bots: team } } });
      await tab.call('Page.addScriptToEvaluateOnNewDocument', { source: `globalThis.savedDocuments = ${JSON.stringify({ skydocked: profile, onboarding_completed: JSON.stringify({ version: 1, value: true }) })}` });
      await tab.open(`${page.url}/?theme=dark`);
      await shows('#composer-input');
      await becomes(`[...document.querySelectorAll('.msg-shared')].some((line) => line.innerText.includes('Shared with all your Bots: Works until 3. It replaces: Works until 5'))`);
      await shoot('1-shared-line');
      await agent.cli('send', Object.values(bots)[0], `My insulin is due at 8.\n${share('Takes insulin at 8', 'My insulin is due at 8')}`);
      await shows('[data-action="approval-allow"]');
      await shoot('2-approval-card');
    });
    await step('the Memory page shows the source of each fact and opens the message it came from', async () => {
      await agent.cli('deny', ...(await agent.nextApproval()));
      await tab.key(',', { ctrl: true });
      await shows('.settings-nav [data-page="memory"]');
      await tab.click('.settings-nav [data-page="memory"]');
      await shows('[data-memory] [data-memory-source]');
      await tab.evaluate(`document.querySelectorAll('.memory-rules, .memory-history').forEach((el) => { el.open = true; })`);
      await shoot('3-memory-page');
      await tab.evaluate(`document.querySelector('.memory-search').scrollIntoView({ block: 'start' })`);
      await shoot('4-memory-facts');
      const facts = await tab.evaluate(`[...document.querySelectorAll('[data-memory]')].map((row) => [row.querySelector('b').innerText, row.querySelector('[data-memory-source]')?.innerText])`);
      assert.match(facts.find(([text]) => text === 'Works until 3')[1], /^Pip, from your chat · /);
      await tab.evaluate(`[...document.querySelectorAll('[data-memory]')].find((row) => row.querySelector('b').innerText === 'Works until 3').querySelector('button[data-memory-source]').click()`);
      await becomes(`!document.querySelector('.settings-nav')`);
      await says('.msg.from-user[data-jumped]', 'I work until 3 now, not 5.');
      await shoot('5-opened-source');
    });
    await step('Undo in the chat brings the earlier fact back', async () => {
      await tab.evaluate(`[...document.querySelectorAll('.msg-shared')].find((line) => line.innerText.includes('Works until 3')).querySelector('[data-action="undo-share"]').click()`);
      await becomes(`[...document.querySelectorAll('.msg-shared')].some((line) => line.innerText.includes('Not shared any more: Works until 3'))`);
      const { memories } = await agent.http('GET', '/v1/memories');
      assert.deepEqual(memories.filter(({ text }) => /^Works until [35]$/.test(text)).map(({ text, scope }) => [text, scope]), [['Works until 5', null], ['Works until 3', 'pip']]);
      await shoot('6-undone');
    });
    await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
  } finally {
    await browser.close();
    await page.close();
  }
}

let model;
const flow = daemonFlow({
  name: 'memory',
  // The flow crashes agentd on purpose, and the next start says so.
  causes: ['the last run of agentd did not stop in order'],
  config: () => ({ provider: { kind: 'openai-compatible', baseURL: `${model.url}/v1`, model: 'stand-in' } }),
  async run({ agent, step, folder }) {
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
    const [pip, fern] = [await agent.cli('new', 'Pip'), await agent.cli('new', 'Fern')];
    const reed = await agent.cli('new', 'Reed');
    const team = [['pip', 'Pip', pip], ['fern', 'Fern', fern], ['reed', 'Reed', reed]];
    const memories = async () => (await agent.http('GET', '/v1/memories')).memories;
    const trace = () => agent.http('GET', '/v1/memories/sources');
    const lastCall = async (id) => (await agent.events(id)).findLast(({ kind }) => kind === 'tool_call').callId;
    const lastResult = async (id) => (await agent.results(id)).at(-1).output;
    await agent.http('PUT', '/v1/agents', { agents: team.map(([id, name, sessionId]) => ({ id, name, instructions: '', selection: null, sessionId })) });
    await step('a Bot shares a fact without a card, and another Bot knows it', async () => {
      await agent.cli('send', pip, `I work until 5 on weekdays.\n${share('Works until 5', 'I work until 5 on weekdays')}`);
      assert.equal(await lastResult(pip), 'Shared with all your Bots: Works until 5');
      assert.match(await agent.cli('send', fern, 'recall Works'), /- Works until 5/);
    });
    await step('a health fact waits for a card, and stays with its Bot after a no', async () => {
      await agent.cli('send', pip, `I saw my doctor today.\n${share('Sees a doctor', 'I saw my doctor today')}`);
      await agent.cli('deny', ...(await agent.nextApproval()));
      await until('the turn to end', async () => (await agent.session(pip)).status === 'idle');
      assert.deepEqual((await memories()).filter(({ text }) => text === 'Sees a doctor').map(({ scope }) => scope), ['pip']);
      assert.match(await agent.cli('send', fern, 'recall doctor'), /nothing about doctor/);
    });
    await step('nothing is shared from a chat that the user wants to keep between them', async () => {
      await agent.cli('send', reed, `Between us, I am learning the drums.\n${share('Learns the drums', 'I am learning the drums')}`);
      assert.match(await lastResult(reed), /^Not shared, because the user asked to keep it private/);
      assert.equal((await memories()).some(({ text }) => text === 'Learns the drums'), false);
    });
    await step('a newer fact replaces the older one, and Undo brings it back', async () => {
      await agent.cli('send', fern, `I work until 4 from now on.\n${share('Works until 4', 'I work until 4 from now on')}`);
      assert.equal(await lastResult(fern), 'Shared with all your Bots: Works until 4\nIt replaces: Works until 5');
      assert.deepEqual((await trace()).history.map(({ text }) => text), ['Works until 5']);
      await agent.http('POST', '/v1/memories/undo-share', { sessionId: fern, callId: await lastCall(fern) });
      assert.match(await agent.cli('send', pip, 'recall Works'), /- Works until 5/);
    });
    await step('a Bot looks up one sentence of the original chat, and nothing private', async () => {
      const look = (question) => agent.cli('send', reed, call('memory_look_up', { fact: 'Works until 5', question })).then(() => lastResult(reed));
      assert.match(await look('Until when on weekdays?'), /They said: I work until 5 on weekdays\.\nWhat was going on: The user is planning their week\./);
      const hidden = await look('Which doctor was it?');
      assert.match(hidden, /That part is private\. Ask the user\./);
      assert.doesNotMatch(hidden, /doctor/);
    });
    await step('the sources survive a crash and a restart', async () => {
      const before = await trace();
      await agent.crash();
      await agent.boot();
      assert.deepEqual(await trace(), before);
    });
    await step('a program that reads the database by itself finds every source', () => {
      const answer = JSON.parse(execFileSync(process.execPath, ['scripts/memory-sharing/check-links.mjs', join(agent.home, 'agentd.sqlite')], { cwd: root, encoding: 'utf8' }));
      writeFileSync(join(folder, 'links.json'), `${JSON.stringify(answer, null, 2)}\n`);
      assert.deepEqual(answer.problems, []);
      assert.equal(answer.checked, 3);
    });
    await agent.cli('send', pip, `I work until 3 now, not 5.\n${share('Works until 3', 'I work until 3 now')}`);
    await usePage({ agent, step, folder, bots: { pip, fern, reed } });
  },
});

export const memoryFlow = {
  name: flow.name,
  async run(given) {
    model = await startModel();
    try {
      await flow.run(given);
    } finally {
      await model.close();
    }
  },
};
