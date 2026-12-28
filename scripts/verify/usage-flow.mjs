import assert from 'node:assert/strict';
import { join } from 'node:path';
import { launch } from '../../tools/visual/browser.mjs';
import { daemonFlow, servePage } from './harness.mjs';
import { watching } from './page.mjs';

// Thursday noon in Chicago. The week starts on Monday, Dec 21 at 06:00 UTC.
const NOW = Date.parse('2026-12-24T18:00:00Z');
const A = { provider: 'openai' };
const B = { provider: 'openrouter' };

/** Writes a week whose sums are known by hand: 600 and 150 tokens on two models of A, and 250 on B. */
async function seed(home, { pip, quill, digest }) {
  const { openDatabase } = await import('../../dist/db.js');
  const db = openDatabase(join(home, 'agentd.sqlite'));
  const insert = db.prepare('INSERT INTO events (session_id, kind, body, created_at) VALUES (?, ?, ?, ?)');
  const write = (session, at, body) => insert.run(session, body.kind, JSON.stringify(body), `2026-12-${at}.000Z`);
  let turns = 0;
  const turn = (session, more, replies) => {
    const turnId = `turn-${++turns}`;
    write(session, replies[0][0], { kind: 'turn_started', turnId, text: 'x', context: '', ...more });
    for (const [at, model, tokens] of replies) {
      write(session, at, { kind: 'assistant_message', turnId, content: [], stopReason: 'end_turn', model, usage: { contextTokens: tokens - 1, outputTokens: 1 }, provider: more.selection.provider });
    }
    write(session, replies.at(-1)[0], { kind: 'turn_ended', turnId, status: 'completed', reason: '' });
  };
  const open = (session, origin) => write(session, '01T12:00:00', { kind: 'session_created', title: session, origin });
  const persona = (id) => ({ persona: { id, instructions: '' } });

  // One turn crosses the start of the week, and one crosses Tuesday midnight.
  turn(pip, { ...persona('pip'), selection: A }, [['21T05:59:59', 'fast', 5000], ['21T06:00:00', 'fast', 100]]);
  turn(pip, { selection: A }, [['22T18:00:00', 'fast', 300], ['23T05:59:59', 'fast', 150], ['23T06:00:00', 'fast', 50]]);
  turn(pip, { selection: B }, [['23T20:00:00', 'fast', 145]]);
  open('digest-run', { kind: 'cron', jobId: digest, scheduledFor: '2026-12-22T18:00:00.000Z', botId: 'quill' });
  turn('digest-run', { selection: A }, [['22T19:00:00', 'deep', 150]]);
  open('old-run', { kind: 'cron', jobId: 'removed-routine', scheduledFor: '2026-12-24T12:00:00.000Z' });
  turn('old-run', { selection: B }, [['24T12:00:00', 'fast', 5]]);
  open('gone-chat', { kind: 'chat' });
  turn('gone-chat', { ...persona('gone'), selection: B, from: { kind: 'teammate', id: 'pip', name: 'Pip' } }, [['24T13:00:00', 'fast', 100]]);
  turn(quill, { ...persona('quill'), selection: A }, [['28T06:00:00', 'fast', 7000]]);
  db.close();
}

const views = {
  'By source': ['You 745 74.5%', 'Routines 155 15.5%', 'Bot 100 10%'],
  'By Bot': ['Pip 745 74.5%', 'Quill 150 15%', 'Deleted Bots 100 10%', 'Unknown Bot 5 <1%'],
  'By routine': ['Not from a routine 745 74.5%', 'Digest 150 15%', 'Bot to Bot 100 10%', 'Deleted routines 5 <1%'],
  'By provider': ['OpenAI 750 75%', 'OpenRouter 250 25%'],
  'By model': ['fast · OpenAI 600 60%', 'fast · OpenRouter 250 25%', 'deep · OpenAI 150 15%'],
};

async function useSettings(tab, { step, folder, url }) {
  const { becomes, shows, says, shoot } = watching(tab, folder);
  const rows = () => tab.evaluate(`[...document.querySelectorAll('.usage-legend li')].map((row) => [row.querySelector('bdi'), row.querySelector('span').firstChild, row.querySelector('em')].map((part) => part.textContent.trim()).join(' '))`);
  const dailyTotals = () => tab.evaluate(`[...document.querySelectorAll('.usage-plot button')].map((day) => day.disabled ? null : Number(/, ([\\d,]+) tokens?$/.exec(day.ariaLabel)[1].replaceAll(',', '')))`);
  const group = async (name) => {
    await tab.click('[data-pick="usage"]');
    await tab.evaluate(`[...document.querySelectorAll('[role="menuitemradio"]')].find((item) => item.textContent.trim() === ${JSON.stringify(name)}).click()`);
    await says('[data-pick="usage"]', name);
  };

  await step('Settings > Usage opens on the week by source', async () => {
    await tab.call('Emulation.setTimezoneOverride', { timezoneId: 'America/Chicago' });
    await tab.call('Page.addScriptToEvaluateOnNewDocument', { source: `Date = class extends Date { constructor(...given) { super(...(given.length ? given : [${NOW}])); } static now() { return ${NOW}; } }` });
    await tab.open(`${url}/?agentd&theme=dark`);
    await shows('#composer-input');
    await tab.key(',', { ctrl: true });
    await tab.click('[data-page="usage"]');
    await says('.usage-heading', '1,000 tokens');
    await says('.usage-heading', 'Dec 21 – Dec 27');
    await says('[data-pick="usage"]', 'By source');
  });
  for (const [name, expected] of Object.entries(views)) {
    await step(`${name} shows the same 1,000 tokens and days`, async () => {
      await group(name);
      assert.deepEqual(await rows(), expected);
      assert.deepEqual(await dailyTotals(), [100, 600, 195, 105, null, null, null]);
      await says('.usage-heading', '1,000 tokens');
      await shoot(name.toLowerCase().replace(' ', '-'));
    });
  }
  await step('the busiest day names its largest source', async () => {
    await group('By source');
    await tab.evaluate(`document.querySelectorAll('.usage-plot button')[1].focus()`);
    assert.deepEqual(await tab.evaluate(`[...document.querySelectorAll('.usage-readout > *')].map((row) => row.textContent)`), ['Tue, Dec 22 · 600 tokens', 'You450', 'Routines150']);
    await shoot('busiest-day');
  });
  await step('OpenAI alone has 750 tokens, 80% on one model and 20% on the other', async () => {
    await group('By provider');
    await tab.click('.usage-legend button[aria-label^="Show models for OpenAI,"]');
    await says('.usage-heading', '750 tokens');
    assert.deepEqual(await rows(), ['fast 600 80%', 'deep 150 20%']);
    assert.deepEqual(await dailyTotals(), [100, 600, 50, 0, null, null, null]);
    await shoot('openai-models');
    await tab.click('.usage-filter');
    await says('.usage-heading', '1,000 tokens');
  });
  await step('the page reported no error', async () => {
    await becomes(`!document.querySelector('.usage-filter')`);
    assert.deepEqual(tab.errors, []);
  });
}

export const usageFlow = daemonFlow({
  name: 'usage',
  async run({ agent, step, folder }) {
    await step('a disposable profile holds a week of recorded calls', async () => {
      const sessions = {};
      for (const id of ['pip', 'quill']) sessions[id] = (await agent.http('POST', '/v1/sessions', {})).id;
      const agents = [['pip', 'Pip'], ['quill', 'Quill']].map(([id, name]) => ({ id, name, instructions: '', sessionId: sessions[id] }));
      await agent.http('PUT', '/v1/agents', { agents });
      const routine = await agent.http('POST', '/v1/routines', { title: 'Digest', prompt: 'x', botId: 'quill', schedule: { kind: 'interval', everySeconds: 86_400 } });
      await agent.shutDown();
      await seed(agent.home, { ...sessions, digest: routine.id });
      await agent.boot();
    });
    const page = await servePage(agent);
    const browser = await launch();
    try {
      await useSettings(await browser.page({ width: 1280, height: 800 }), { step, folder, url: page.url });
    } finally {
      await browser.close();
      page.close();
    }
  },
});
