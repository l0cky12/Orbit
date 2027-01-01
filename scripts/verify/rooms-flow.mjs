import assert from 'node:assert/strict';
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createServer } from 'node:http';
import { once } from 'node:events';
import { join } from 'node:path';
import { launch } from '../../tools/visual/browser.mjs';
import { call, daemonFlow, root, until } from './harness.mjs';

// The page never holds agentd's token, so its server adds the token to each request.
async function servePage(agent) {
  const server = createServer(async (request, response) => {
    if (!request.url.startsWith('/v1/')) {
      return response.writeHead(200, { 'content-type': 'text/html' }).end(readFileSync(join(root, 'app/dist/index.html')));
    }
    const answer = await fetch(`${agent.url}${request.url}`, {
      method: request.method,
      headers: { authorization: `Bearer ${readFileSync(join(agent.home, 'token'), 'utf8').trim()}`, 'content-type': 'application/json' },
      ...(request.method === 'GET' ? {} : { body: await new Response(request).text() }),
    });
    response.writeHead(answer.status, { 'content-type': 'application/json' }).end(await answer.text());
  });
  await once(server.listen(0, '127.0.0.1'), 'listening');
  return { url: `http://127.0.0.1:${server.address().port}`, close: () => server.close().closeAllConnections() };
}

const finishAnimations = `Promise.allSettled(document.getAnimations()
  .filter((animation) => animation.effect.getComputedTiming().endTime < Infinity)
  .map((animation) => animation.finished)).then(() => true)`;

async function enlist(agent, ...bots) {
  const sessions = {};
  for (const [id] of bots) sessions[id] = (await agent.http('POST', '/v1/sessions', { title: id })).id;
  await agent.http('PUT', '/v1/agents', {
    agents: bots.map(([id, name]) => ({ id, name, instructions: `You are ${name}.`, selection: null, sessionId: sessions[id] })),
  });
  return sessions;
}

export function pipReply(room, previous) {
  const request = room.messages.find(message => message.kind === 'user' && !previous.has(message.id) && message.text === '@pip what do you think?');
  if (!request || room.routing || room.members.some(member => member.status !== 'idle')) return;
  const replies = room.messages.filter(message => message.kind === 'agent' && message.requestId === request.id);
  assert.deepEqual(replies.map(message => message.authorId), ['pip']);
  return replies[0].id;
}

async function useTab(tab, { agent, page, step, folder }) {
  const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`));
  const shows = (selector) => becomes(`document.querySelector(${JSON.stringify(selector)})?.checkVisibility()`);
  const hides = (selector) => becomes(`!document.querySelector(${JSON.stringify(selector)})`);
  const says = (selector, text) => becomes(`document.querySelector(${JSON.stringify(selector)})?.textContent.includes(${JSON.stringify(text)})`);
  const bubbles = (text) => becomes(`[...document.querySelectorAll('.room-pane .bubble')].some((bubble) => bubble.textContent.includes(${JSON.stringify(text)}))`);
  const shoot = async (name) => {
    await tab.evaluate(finishAnimations);
    await tab.settle();
    writeFileSync(join(folder, `${name}.png`), await tab.screenshot());
  };
  const say = async (text) => {
    await tab.click('#composer-input');
    await tab.type(text);
    await tab.key('Enter');
  };
  // Address one Bot so a tool call runs only once even in Everyone mode.
  const tellMarlow = (text) => say(`@Marlow\n${text}`);
  const workspace = (name) => join(agent.home, 'workspace', name);
  const spawn = (title, path) => tellMarlow(call('spawn_subagent', { title, task: call('write_file', { path, content: `${title}\n` }) }));

  const sessions = await enlist(agent, ['marlow', 'Marlow'], ['pip', 'Pip']);

  await step('the page shows no rooms yet, and no New room button', async () => {
    await tab.open(`${page.url}/?agentd&demo&theme=dark`);
    await shows('#roster [data-bot="pip"], #pinned [data-bot="pip"]');
    await hides('[data-action="new-room"]');
    assert.equal(await tab.evaluate('document.querySelectorAll(".row[data-room]").length'), 0);
  });
  await step('the menu of the empty space and the shortcut open the room form, which finds Bots', async () => {
    await tab.evaluate(`document.querySelector('.sidebar-scroll').dispatchEvent(new MouseEvent('contextmenu', { bubbles: true, cancelable: true, clientX: 60, clientY: 820 }))`);
    await tab.evaluate('[...document.querySelectorAll(".menu-item")].find((item) => item.textContent === "Create room").click()');
    await shows('dialog[open] .room-picks');
    await tab.click('dialog[open] .dialog-close');
    await hides('dialog[open]');
    await tab.key('n', { ctrl: true, shift: true });
    await tab.click('dialog[open] input[name="title"]');
    await tab.type('Launch plan');
    assert.equal(await tab.evaluate('document.querySelector("dialog[open] [type=submit]").disabled'), true);
    await tab.click('dialog[open] [data-pick="marlow"]');
    assert.equal(await tab.evaluate('getComputedStyle(document.querySelector(".room-picks input:checked")).appearance'), 'auto');
    const filter = 'dialog[open] .room-picks .field input';
    await tab.click(filter);
    await tab.type('missing');
    await says('.room-picks [role="status"]', 'No matching Bots. 1 selected');
    await tab.key('Escape');
    await tab.type('PIP');
    await hides('dialog[open] [data-pick="marlow"]');
    await tab.click('dialog[open] [data-pick="pip"]');
    await tab.click(filter);
    await tab.key('Enter');
    await says('.room-picks [role="status"]', '2 selected');
    await tab.key('Escape');
    await says('dialog[open] .room-picks', 'In Auto, the Bots decide who should respond');
    assert.equal(await tab.evaluate('document.querySelectorAll(".room-picks input:checked").length'), 2);
    await shoot('1-new-room');
    await tab.click('dialog[open] [type="submit"]');
    await shows('.room-pane #composer-input');
    await shows('.row[data-room][aria-current]');
    assert.equal(await tab.evaluate('document.querySelector("#composer-input").placeholder'), 'Message the room or @ a Bot');
    const { rooms } = await agent.http('GET', '/v1/rooms');
    assert.equal(rooms[0].replyMode, 'auto');
    assert.deepEqual(rooms[0].members.map(({ id }) => id), ['marlow', 'pip']);
  });
  await step('an ordinary message shows the name of the Bot chosen by the test provider', async () => {
    await say('hello team');
    await bubbles('hello team');
    await bubbles('ok');
    await says('.room-pane .byline', 'Marlow');
    assert.equal(await tab.evaluate('document.querySelectorAll(".room-pane .byline").length'), 1);
  });
  await step('a typed command makes one Bot reply for the room, and the X brings every Bot back', async () => {
    await say('only Marlow respond to me');
    await says('.room-speaker', 'Only Marlow replies');
    await say('one answer please');
    await says('.room-gather summary', '1 Bot replied to Marlow');
    await tab.evaluate('document.querySelector(".room-gather summary").click()');
    await says('.room-report b', 'Pip');
    await shoot('1-one-bot-replies');
    await tab.click('[data-action="clear-speaker"]');
    await hides('.room-speaker');
    assert.equal((await agent.http('GET', '/v1/rooms')).rooms[0].replyMode, 'everyone');
  });
  await step('selected room text becomes an editable draft and submits from the sidebar', async () => {
    await tab.evaluate('getSelection().selectAllChildren(document.querySelector(".room-pane .bubble"))');
    await tab.key('l', { ctrl: true });
    assert.equal(await tab.evaluate('document.activeElement.value.trim()'), 'hello team');
    await tab.type(' again');
    await tab.evaluate('document.querySelector(".row[data-room][aria-current]").focus()');
    await tab.key('Enter', { ctrl: true });
    await bubbles('hello team again');
    await becomes('document.querySelectorAll(".room-pane .byline").length >= 4');
  });
  await step('typing @ offers the Bots, and a pick names one of them', async () => {
    await tab.click('#composer-input');
    await tab.type('@');
    await shows('.slash-menu [role="option"]');
    assert.equal(await tab.evaluate('document.querySelectorAll(".slash-menu [role=option]").length'), 2);
    await tab.key('ArrowDown');
    await tab.key('Enter');
    assert.equal(await tab.evaluate('document.querySelector("#composer-input").value'), '@Pip ');
    const { rooms: [room] } = await agent.http('GET', '/v1/rooms');
    const path = `/v1/rooms/${room.id}`;
    const previous = new Set((await agent.http('GET', path)).room.messages.map(message => message.id));
    await tab.type('what do you think?');
    await tab.key('Enter');
    await bubbles('@Pip what do you think?');
    const reply = await until('Pip alone to answer the new mention', async () => pipReply((await agent.client.call('GET', path)).room, previous));
    await says(`.room-pane .msg[data-id="${reply}"] .byline`, 'Pip');
  });
  await step('a worker shows as a pill that needs approval, and its popover allows the call', async () => {
    await spawn('Research', 'notes.md');
    await shows('.worker-pill[data-status="running"]');
    await says('.worker-pill', 'Needs approval');
    await tab.click('.worker-pill');
    await shows('.worker-menu [data-action="worker-allow"]');
    await shoot('2-pill-popover-dark');
    await tab.click('[data-action="worker-allow"]');
    await shows('.worker-pill[data-status="completed"]');
    assert.equal(readFileSync(workspace('notes.md'), 'utf8'), 'Research\n');
    await says('.worker-menu', 'Done');
    await tab.key('Escape');
    await hides('.worker-menu');
  });
  const ask = (prompt) => call('ask_question', { questions: [{ id: 'day', prompt, options: [{ id: 'sat', label: 'Saturday' }, { id: 'sun', label: 'Sunday' }] }] });
  await step('a question shows in the room, and the answer brings the reply back to it', async () => {
    await tellMarlow(ask('Which day suits the swap?'));
    await says('.room-pane .question-card[data-state="open"]', 'Which day suits the swap?');
    await says('.row[data-room]', 'Asks you');
    await becomes(`document.querySelector('.row[data-room]').title.includes('Marlow needs you')`);
    await shoot('3-room-question');
    const replies = await tab.evaluate('document.querySelectorAll(".room-pane .byline").length');
    await tab.click('.room-pane .question-card [data-option="sun"]');
    await hides('.room-pane .question-card');
    await becomes(`document.querySelectorAll('.room-pane .msg[data-kind="text"] .byline').length >= ${replies}`);
  });
  await step('a worker keeps its question open after it ended, and works on once it has the answer', async () => {
    await tellMarlow(call('spawn_subagent', { title: 'Poster', task: ask('Which day goes on the poster?') }));
    await becomes('[...document.querySelectorAll(".worker-pill")].some((pill) => pill.textContent.includes("PosterNeeds you"))');
    await tab.evaluate('[...document.querySelectorAll(".worker-pill")].find((pill) => pill.textContent.includes("Poster")).click()');
    await says('.worker-menu .question-card', 'Which day goes on the poster?');
    await shoot('3-worker-question');
    await tab.evaluate('document.querySelector("#composer-input").focus()');
    await tab.key('Escape');
    await hides('.worker-menu');
    await tab.evaluate('[...document.querySelectorAll(".worker-pill")].find((pill) => pill.textContent.includes("Poster")).click()');
    await tab.click('.worker-menu [data-option="sat"]');
    await hides('.worker-menu .question-card');
    await says('.worker-menu', 'Done');
    await says('.worker-menu .worker-result', 'ok');
    await tab.key('Escape');
    await hides('.worker-menu');
  });
  await step('a room and a worker can ask for a key, which goes to the Vault and not to the Bot', async () => {
    const key = (name) => call('request_secret_form', { name, title: `${name} for the test`, fields: [{ name: 'key', label: 'API key' }] });
    const fill = async (place, value) => {
      await shows(`${place} .vault-form input`);
      await tab.evaluate(`document.querySelector('${place} .vault-form').scrollIntoView({ block: 'center', behavior: 'instant' })`);
      await tab.click(`${place} .vault-form input`);
      await tab.type(value);
      await shoot(`3-vault-${place.slice(1)}`);
      await tab.click(`${place} [data-action="vault-save"]`);
      await hides(`${place} .vault-form`);
    };
    await tellMarlow(key('ROOM_KEY'));
    await fill('.room-pane', 'room-test-value');
    await tellMarlow(call('spawn_subagent', { title: 'Keys', task: key('WORKER_KEY') }));
    await becomes('[...document.querySelectorAll(".worker-pill")].some((pill) => pill.textContent.includes("KeysNeeds approval"))');
    await tab.evaluate('[...document.querySelectorAll(".worker-pill")].find((pill) => pill.textContent.includes("Keys")).click()');
    await fill('.worker-menu', 'worker-test-value');
    await tab.key('Escape');
    await hides('.worker-menu');
    const { room } = await agent.http('GET', `/v1/rooms/${(await agent.http('GET', '/v1/rooms')).rooms[0].id}`);
    const worker = room.subagents.find(({ title }) => title === 'Keys');
    const heard = JSON.stringify([...await agent.events(room.members.find(({ id }) => id === 'marlow').sessionId), ...await agent.events(worker.sessionId)]);
    assert.doesNotMatch(heard, /(room|worker)-test-value/);
    assert.match(heard, /ROOM_KEY/);
  });
  await step('a second form for a name that is saved meanwhile says why it was refused', async () => {
    const form = { name: 'SHARED_KEY', title: 'Shared key', fields: [{ name: 'key', label: 'API key' }] };
    await tellMarlow(call('request_secret_form', form));
    await shows('.room-pane .vault-form input');
    const other = await agent.cli('new', 'another chat');
    await agent.cli('send', other, call('request_secret_form', form));
    const { approvals: [first] } = await agent.session(other);
    await agent.http('POST', `/v1/sessions/${other}/vault-forms/${first.callId}`, { values: { key: 'first-test-value' } });
    await tab.evaluate(`document.querySelector('.room-pane .vault-form').scrollIntoView({ block: 'center', behavior: 'instant' })`);
    await tab.click('.room-pane .vault-form input');
    await tab.type('second-test-value');
    await tab.click('.room-pane [data-action="vault-save"]');
    await says('.toast', 'SHARED_KEY');
    await hides('.room-pane .vault-form');
    await hides('.toast');
  });
  await step('two Bots talk through send_to_agent', async () => {
    await tellMarlow(call('send_to_agent', { to: 'Pip', message: 'Pip, the notes are ready', priority: true }));
    const turn = await until('the message in the private chat of Pip', async () =>
      (await agent.events(sessions.pip)).find((event) => event.kind === 'turn_started' && event.from?.kind === 'teammate'));
    assert.deepEqual(turn.from, { kind: 'teammate', id: 'marlow', name: 'Marlow' });
    assert.match(turn.text, /the notes are ready/);
    await bubbles('Sent. Pip starts on it now');
    await shoot('3-room-dark');
  });
  await step('a worker that is stopped shows as stopped', async () => {
    await spawn('Draft', 'draft.md');
    await becomes('document.querySelectorAll(".worker-pill").length === 4 && document.querySelector(\'.worker-pill[data-status="running"]\')');
    await tab.click('.worker-pill[data-status="running"]');
    await tab.click('[data-action="worker-stop"]');
    await shows('.worker-pill[data-status="stopped"]');
    assert.equal(existsSync(workspace('draft.md')), false);
    await tab.key('Escape');
  });
  await step('the same room reads well in the light theme, with a worker waiting', async () => {
    await spawn('Summarise the long road of battery recycling rules in forty countries', 'summary.md');
    await shows('.worker-pill[data-status="running"]');
    await tab.open(`${page.url}/?agentd&demo&theme=light`);
    await shows('.row[data-room]');
    await tab.click('.row[data-room]');
    await shows('.worker-pill[data-status="running"]');
    await shoot('4-room-light');
    await tab.click('.worker-pill[data-status="running"]');
    await shows('.worker-menu [data-action="worker-allow"]');
    await shoot('5-pill-popover-light');
    await tab.key('Escape');
  });
  await step('the room menu renames the room, and delete asks first', async () => {
    await tab.click('[data-action="room-menu"]');
    await tab.click('.menu-item');
    await tab.click('dialog[open] input[name="title"]');
    await tab.key('a', { ctrl: true });
    await tab.type('Launch plan for the neighbourhood seed swap and the poster that is still missing');
    await tab.click('dialog[open] [type="submit"]');
    await says('.row[data-room]', 'Launch plan for the neighbourhood');
    await tab.click('[data-action="room-menu"]');
    await tab.evaluate('[...document.querySelectorAll(".menu-item")].find((item) => item.textContent === "Delete").click()');
    await shows('dialog[open] .is-danger');
    await tab.click('dialog[open] [data-action="close-dialog"]');
    assert.equal((await agent.http('GET', '/v1/rooms')).rooms.length, 1);
  });
  await step('the rooms show in the compact rail and the drawer, and a Bot closes the room', async () => {
    await tab.resize(800, 912);
    await shows('.row[data-room]');
    await shoot('6-rail');
    await tab.resize(500, 912);
    await shows('#menu-button');
    await tab.click('#menu-button');
    await shows('.has-drawer .row[data-room]');
    await shoot('7-drawer');
    await tab.click('#sidebar [data-bot="pip"]');
    await hides('.room-pane');
    await tab.resize(1536, 912);
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

export const roomsFlow = daemonFlow({
  name: 'rooms',
  causes: ['was stopped', 'turn failed'],
  async run({ agent, step, folder }) {
    const [page, browser] = await Promise.all([servePage(agent), launch()]);
    try {
      const tab = await browser.page({ width: 1536, height: 912 });
      await useTab(tab, { agent, page, step, folder });
    } finally {
      await browser.close();
      page.close();
    }
  },
});
