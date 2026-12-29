import assert from 'node:assert/strict';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { launch } from '../../tools/visual/browser.mjs';
import { call, daemonFlow, servePage, until } from './harness.mjs';

const single = {
  questions: [{
    id: 'database', prompt: 'Which database should the harbor log use?',
    options: [
      { id: 'postgres', label: 'Postgres', style: 'primary' },
      { id: 'sqlite', label: 'SQLite' },
      { id: 'wipe', label: 'Wipe the old log and start over', style: 'danger' },
    ],
  }],
};
const wizard = {
  questions: [
    { id: 'when', prompt: 'When should the report go out?', options: [{ id: 'morning', label: 'Every weekday morning' }, { id: 'friday', label: 'Friday afternoon' }] },
    { id: 'parts', prompt: 'What belongs in it?', select: 'multiple', allowCustom: true, options: [{ id: 'arrivals', label: 'Arrivals', style: 'primary' }, { id: 'repairs', label: 'Repairs' }] },
  ],
};

/** Answers the page like the Rust side of the desktop app, and passes its question cards to the real agentd. */
function standInShell(session) {
  const callbacks = new Map();
  const ask = async (path, body) => {
    const answer = await fetch(`/v1/sessions/${session}${path}`, body && { method: 'POST', body: JSON.stringify(body) });
    const value = await answer.json();
    if (!answer.ok) throw { kind: 'refused', message: value.error };
    return value;
  };
  const answers = {
    home_status: () => ({ kind: 'local' }),
    chat_reminders: () => ({ items: [] }),
    claim_reminders: () => ({ bots: [] }),
    load_documents: () => ({}),
    provider_overview: () => ({ configured: { provider: 'fake', model: null, effort: null }, cli: [], api: [] }),
    desktop_status: () => ({ agentd: { state: 'connected', url: 'http://127.0.0.1' }, shortcut: { state: 'off' }, trayShown: false, notifications: null, hyprland: null, openAtLogin: false }),
    async follow({ updates }) {
      let index = 0;
      const send = (message) => callbacks.get(updates.id)({ index: index++, message });
      let after = 0;
      send({ kind: 'opening', lastSeq: (await ask('')).lastSeq });
      const read = async () => {
        const { events } = await ask(`/events?after=${after}`);
        after = events.at(-1)?.seq ?? after;
        if (events.length > 0) send({ kind: 'events', events });
        setTimeout(read, 50);
      };
      await read();
    },
    settle_question_card: ({ callId, settlement }) => ask(`/question-cards/${callId}`, settlement),
  };
  globalThis.isTauri = true;
  globalThis.__TAURI_EVENT_PLUGIN_INTERNALS__ = { unregisterListener: () => {} };
  globalThis.__TAURI_INTERNALS__ = {
    metadata: { currentWindow: { label: 'main' } },
    transformCallback: (run) => callbacks.set(callbacks.size + 1, run).size,
    unregisterCallback: () => {},
    invoke: async (command, args) => (await answers[command]?.(args)) ?? null,
  };
}

async function useTab(tab, { agent, step, folder, page, session }) {
  const becomes = (expression) => until(expression, () => tab.evaluate(`Boolean(${expression})`));
  const card = (state, count = 1) => becomes(`document.querySelectorAll('.question-card[data-state="${state}"]').length === ${count}`);
  const isReady = () => becomes(`document.querySelector('.question-card[data-state="open"] .option:not(:disabled)')`);
  const press = (selector) => tab.click(`.question-card[data-state="open"] ${selector}`);
  const shoot = async (name) => {
    await tab.wait(400);
    writeFileSync(join(folder, `${name}.png`), await tab.screenshot());
  };
  const open = async (theme) => {
    await tab.open(`${page.url}/?theme=${theme}`);
    await becomes(`document.querySelector('.dialog-onboarding[open]')`);
    await tab.key('Escape');
    await becomes(`!document.querySelector('dialog[open]')`);
  };
  const both = async (name) => {
    await shoot(`${name}-dark`);
    await open('light');
    await becomes(`document.querySelector('.question-card')`);
    await shoot(`${name}-light`);
    await open('dark');
  };
  const cards = async () => (await agent.http('GET', `/v1/sessions/${session}/question-cards`)).cards;
  const lastTurn = () =>
    until('the Bot to finish the turn that carries the answer', async () => {
      const events = await agent.events(session);
      const turn = events.slice(events.findLastIndex(({ kind }) => kind === 'turn_started'));
      return turn.at(-1).kind === 'turn_ended' && turn;
    });
  const answersOf = async (callId) => (await agent.events(session)).filter(({ kind, card: settled }) => kind === 'turn_started' && settled?.callId === callId);

  await tab.call('Page.addScriptToEvaluateOnNewDocument', { source: `(${standInShell})(${JSON.stringify(session)})` });
  await step('ask_question shows a card that waits, also after a reload', async () => {
    await agent.cli('send', session, call('ask_question', single));
    assert.deepEqual((await cards()).map(({ state }) => state), ['pending']);
    await open('dark');
    await isReady();
    await both('1-single-pending');
    await isReady();
  });
  await step('two quick clicks record one answer and start one turn, which carries the answer', async () => {
    await tab.evaluate(`(() => { const option = document.querySelector('[data-option="postgres"]'); option.click(); option.click(); })()`);
    await card('answered');
    const turn = await lastTurn();
    assert.equal(turn[0].text, 'You asked: "Which database should the harbor log use?"\nI picked: "Postgres"');
    assert.deepEqual(turn.map(({ kind }) => kind).slice(-2), ['assistant_message', 'turn_ended']);
    const [settled] = await cards();
    assert.deepEqual([settled.state, settled.answers], ['answered', [{ questionId: 'database', optionIds: ['postgres'] }]]);
    assert.equal((await answersOf(settled.callId)).length, 1);
    await both('2-single-answered');
  });
  await step('a card with two questions goes forward and back, and sends both answers together', async () => {
    await agent.cli('send', session, call('ask_question', wizard));
    await isReady();
    await press('[data-option="friday"]');
    await becomes(`document.querySelector('.question-step')?.textContent === 'Question 2 of 2'`);
    await press('[data-action="question-back"]');
    await becomes(`document.querySelector('[data-option="friday"]')?.ariaChecked === 'true'`);
    await press('[data-action="question-next"]');
    await press('[data-option="arrivals"]');
    await press('.option-input');
    await tab.type('Tide times');
    await shoot('3-steps-pending-dark');
    assert.equal((await cards()).at(-1).state, 'pending');
    await press('[data-action="question-next"]');
    await card('answered', 2);
    assert.equal((await lastTurn())[0].text, 'You asked: "When should the report go out?"\nI picked: "Friday afternoon"\n\nYou asked: "What belongs in it?"\nI picked: "Arrivals"\nI wrote: Tide times');
    await both('4-steps-answered');
  });
  await step('Skip tells the Bot that the card was dismissed', async () => {
    await agent.cli('send', session, call('ask_question', single));
    await isReady();
    await press('[data-action="skip-question"]');
    await card('skipped');
    assert.match((await lastTurn())[0].text, /^I dismissed your card without an answer/);
    await shoot('5-dismissed-dark');
  });
  await step('every card is the same after agentd restarts', async () => {
    const before = await cards();
    await tab.open('about:blank');
    await agent.shutDown();
    await agent.boot();
    assert.deepEqual(await cards(), before);
    await open('dark');
    await card('answered', 2);
    await card('skipped');
  });
  await step('the page reported no error', () => assert.deepEqual(tab.errors, []));
}

export const questionCardsFlow = daemonFlow({
  name: 'question-cards',
  async run({ agent, step, folder }) {
    const session = await agent.cli('new', 'question cards');
    const [page, browser] = await Promise.all([servePage(agent), launch()]);
    try {
      await useTab(await browser.page({ width: 1280, height: 860 }), { agent, step, folder, page, session });
    } finally {
      await browser.close();
      page.close();
    }
  },
});
