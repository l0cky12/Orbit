import MarkdownIt from 'markdown-it';
import { describe, it } from 'vitest';
import { openDatabase } from '../src/db.js';
import { Diagrams } from '../src/pages/diagrams.js';
import { safeMarkdown } from '../src/pages/markdown.js';
import { relayUrl } from '../src/pages/relay.js';
import { PageRenderer } from '../src/pages/render.js';
import { PageStore, type Draft } from '../src/pages/store.js';
import { pageTools } from '../src/pages/tools.js';
import { Secrets } from '../src/secrets.js';
import { call, closeLater, makeHome, Session, startInProcess } from './helpers.js';

const CHART = '```chart\n{"type":"bar","title":"Sales","unit":"$","labels":["Q1","Q2"],"series":[{"name":"2026","values":[3,5]},{"name":"2027","values":[4,null]}]}\n```';
const KPI = '```kpi\n{"items":[{"label":"Users","value":1200,"change":-3,"better":"up","trend":[1,3,2]}]}\n```';
const DIAGRAM = '```mermaid\ngraph TD\n  A[Start] --> B[End]\n```';
const TABLE = '| Name | Total |\n|---|--:|\n| Tea | 4 |';
const REPORT = `Intro\n\n${TABLE}\n\n${CHART}\n\n${KPI}\n\n${DIAGRAM}`;

const HOSTILE = [
  '<script>alert(1)</script>',
  '<img src=x onerror=alert(1)>',
  '<svg/onload=alert(1)>',
  '<iframe src="https://evil.test"></iframe>',
  '<a href="javascript:alert(1)">x</a>',
  '[x](javascript:alert(1))',
  '[x](JaVaScRiPt:alert(1))',
  '[x](java&#115;cript:alert(1))',
  '[x](<javascript:alert(1)>)',
  '[x](\njavascript:alert(1))',
  '![x](javascript:alert(1))',
  '![x](https://evil.test/pixel.png)',
  '!![x][pixel]\n\n[pixel]: https://evil.test/pixel.png',
  '![x](data:image/svg+xml;base64,PHN2Zz4=)',
  '[x](data:text/html,<script>alert(1)</script>)',
  '[x](vbscript:msgbox)',
  '<javascript:alert(1)>',
  '[x][y]\n\n[y]: javascript:alert(1)',
  '[a]: javascript:x\n    <script>alert(1)</script>',
  '[a]: javascript:x\n2. ~~~\n   <script>alert(1)</script>\n   ~~~',
  '```"><script>alert(1)</script>\ncode\n```',
  '```mermaid\ngraph TD\n  A["<img src=x onerror=alert(1)>"] --> B\n  click A "javascript:alert(1)"\n  style A fill:red"/><script>alert(1)</script>\n```',
  '```chart\n{"type":"line","title":"</figcaption><script>alert(1)</script>","unit":"\\"><script>","labels":["<img onerror=alert(1)>"],"series":[{"name":"\\" onload=\\"alert(1)","values":[1]}]}\n```',
  '```chart\n{"type":"donut","title":"t","labels":["\\"><svg onload=alert(1)>"],"series":[{"name":"n","values":[1]}]}\n```',
  '```kpi\n{"items":[{"label":"<script>alert(1)</script>","value":"<img onerror=alert(1)>","unit":"<b>","change":1,"changeLabel":"<script>"}]}\n```',
  '| <script>alert(1)</script> | b |\n|---|---|\n| <img onerror=alert(1)> | c |',
];

const ALLOWED_TAGS =
  /^(?:a|b|blockquote|body|br|circle|code|dd|details|div|dl|dt|em|figcaption|figure|g|h[1-6]|head|header|hr|html|i|img|input|label|li|main|meta|ol|p|path|polyline|pre|rect|s|small|span|strong|style|summary|svg|table|tbody|td|text|th|thead|title|tr|ul)$/;

/** Reads tags the way a browser does: a quoted attribute can hold any character. */
function tagsIn(html: string) {
  return [...html.matchAll(/<([a-z][^\s/>]*)((?:[^>"']|"[^"]*"|'[^']*')*)>/gi)].map(([, name = '', rest = '']) => ({
    name: name.toLowerCase(),
    attributes: [...rest.matchAll(/([^\s"'=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)].map(([, key = '', ...values]) => [key.toLowerCase(), values.find((value) => value !== undefined) ?? ''] as const),
  }));
}

function dangersIn(html: string): string[] {
  return tagsIn(html).flatMap(({ name, attributes }) => [
    ...(ALLOWED_TAGS.test(name) ? [] : [`<${name}>`]),
    ...attributes.flatMap(([key, value]) => {
      if (key.startsWith('on') || key === 'srcdoc' || (key === 'style' && !/^text-align:(left|right|center)$/.test(value))) return [`${name} ${key}`];
      if (key === 'href' && !/^(https?:|mailto:)/.test(value)) return [`href ${value}`];
      if (key === 'src' && !value.startsWith('data:image/svg+xml;base64,')) return [`src ${value}`];
      return [];
    }),
  ]);
}

const renderer = new PageRenderer(new Secrets({}));
const renderWith = (secrets: Record<string, string>) => new PageRenderer(new Secrets(secrets));
const page = (content: string, title = 'Report') => ({ id: 'page_1', version: 1, title, content, updatedAt: '2026-12-25T10:00:00.000Z' });
const draft = (content: string): Draft => ({ title: 'Plan', content });
const source = (callId: string) => ({ sessionId: 's', callId });

function openStore(secrets: Record<string, string> = {}) {
  const home = makeHome();
  const db = closeLater(openDatabase(`${home.path}/test.sqlite`));
  return { db, store: new PageStore(db, new Secrets(secrets)), reopen: (more: Record<string, string>) => new PageStore(db, new Secrets(more)) };
}

describe('the page store', () => {
  it('edits a Page in place, bumps its version and keeps every revision', ({ expect }) => {
    const { store } = openStore();
    const { id } = store.create({ title: 'Plan', content: 'one' }, source('1'));
    expect(store.edit(id, 1, draft('two'), source('2'))).toMatchObject({ id, version: 2, content: 'two' });
    expect(store.edit(id, 2, { title: 'Plan B', content: 'two' }, source('3'))).toMatchObject({ id, version: 3, title: 'Plan B', content: 'two' });
    expect(store.list()).toMatchObject([{ id, title: 'Plan B', version: 3 }]);
    expect(store.revisions(id).map(({ version, title }) => [version, title])).toEqual([[3, 'Plan B'], [2, 'Plan'], [1, 'Plan']]);
    expect(store.get(id, 1).content).toBe('one');
  });

  it('lists the Page that changed last first', async ({ expect }) => {
    const { store } = openStore();
    const first = store.create({ title: 'First', content: 'x' }, source('1'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.create({ title: 'Second', content: 'x' }, source('2'));
    await new Promise((resolve) => setTimeout(resolve, 5));
    store.edit(first.id, 1, { title: 'First', content: 'y' }, source('3'));
    expect(store.list().map(({ title }) => title)).toEqual(['First', 'Second']);
  });

  it('makes one revision when a call runs twice', ({ expect }) => {
    const { store } = openStore();
    const made = store.create({ title: 'Plan', content: 'one' }, source('1'));
    expect(store.create({ title: 'Plan', content: 'one' }, source('1'))).toEqual(made);
    const edited = store.edit(made.id, 1, draft('two'), source('2'));
    expect(store.edit(made.id, 1, draft('two'), source('2'))).toEqual(edited);
    expect(store.list()).toHaveLength(1);
    expect(store.revisions(made.id)).toHaveLength(2);
  });

  it('refuses an unknown id, an unknown version and an edit that changes nothing', ({ expect }) => {
    const { store } = openStore();
    const { id } = store.create({ title: 'Plan', content: 'one' }, source('1'));
    expect(() => store.get('page_none')).toThrow('there is no Page with the id page_none');
    expect(() => store.edit('page_none', 1, draft('two'), source('2'))).toThrow('there is no Page with the id page_none');
    expect(() => store.get(id, 9)).toThrow(`the Page ${id} has no version 9`);
    expect(() => store.edit(id, 1, draft('one'), source('2'))).toThrow('changes nothing');
    expect(() => store.edit(id, 2, draft('two'), source('2'))).toThrow('at version 1 now, not 2');
    expect(() => store.unshare('page_none')).toThrow('there is no Page');
    expect(() => store.share('page_none')).toThrow('there is no Page');
  });

  it('never stores a secret, and hides one that was saved after the Page', ({ expect }) => {
    const { db, store, reopen } = openStore({ KEY: 'hunter2-hunter2' });
    const { id } = store.create({ title: 'hunter2-hunter2', content: 'old-secret-1 and hunter2-hunter2' }, source('1'));
    expect(JSON.stringify(db.prepare('SELECT title, content FROM page_revisions').all())).not.toContain('hunter2-hunter2');
    expect(reopen({ LATER: 'old-secret-1' }).get(id).content).toBe('[redacted:LATER] and [redacted:KEY]');
  });

  it('shares a Page under one link until it is turned off, and then under a new one', ({ expect }) => {
    const { store } = openStore();
    const { id } = store.create({ title: 'Plan', content: 'one' }, source('1'));
    const token = store.share(id);
    expect(store.share(id)).toBe(token);
    expect(store.shared(token)?.id).toBe(id);
    store.unshare(id);
    expect(store.shared(token)).toBeNull();
    expect(store.share(id)).not.toBe(token);
  });
});

describe('rendering', () => {
  it('draws tables, charts, KPI tiles and diagrams', async ({ expect }) => {
    expect(await renderer.problemWith(REPORT)).toBeNull();
    const html = await renderer.html(page(REPORT));
    expect(dangersIn(html)).toEqual([]);
    expect(html).toMatch(/<table>[\s\S]*Tea/);
    expect(html).toContain('aria-label="Q2: 2026 $5, 2027 no data"');
    expect(html).toContain('class="show-2" checked');
    expect(html).toContain('1,200');
    expect(await renderer.html(page('- [x] done\n- [ ] open'))).toMatch(/☑ done[\s\S]*☐ open/);
    const [, light = '', dark = ''] = /in-light" src="data:image\/svg\+xml;base64,([^"]+)".*?in-dark" src="data:image\/svg\+xml;base64,([^"]+)"/s.exec(html) ?? [];
    const drawings = [light, dark].map((data) => Buffer.from(data, 'base64').toString());
    expect(drawings.map((svg) => /--bg:([^;]+)/.exec(svg)?.[1])).toEqual(['#fcfcfc', '#121212']);
    for (const svg of drawings) {
      expect(svg).not.toMatch(/@import|https?:\/\/(?!www\.w3\.org)/);
      expect(svg).toMatch(/<style>\s*text \{ font-family: 'Inter'/);
    }
  });

  it.for(HOSTILE)('neutralizes %j', async (hostile, { expect }) => {
    for (const theme of ['light', 'auto'] as const) expect(dangersIn(await renderer.html(page(`${hostile}\n\n${TABLE}`, hostile.split('\n')[0]), theme))).toEqual([]);
  });

  it('finds a danger when there is one', ({ expect }) => {
    for (const danger of HOSTILE.slice(0, 5)) expect(dangersIn(danger)).not.toEqual([]);
  });

  it('sends a policy that allows no script and no request', async ({ expect }) => {
    expect(await renderer.html(page('x'))).toContain(`<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:;`);
  });

  it('says which block is wrong', async ({ expect }) => {
    const problem = (content: string) => renderer.problemWith(content);
    expect(await problem('Hi\n\n```chart\n{oops\n```')).toMatch(/^the chart block on line 3 is not valid JSON/);
    expect(await problem('```chart\n{"type":"bar","title":"t","labels":["a"],"series":[{"name":"n","values":[1,2]}]}\n```')).toContain('the series "n" has 2 values for 1 labels');
    expect(await problem('```chart\n{"type":"donut","title":"t","labels":["a"],"series":[{"name":"n","values":[1e308]}]}\n```')).toContain('the chart block on line 1 is not valid');
    expect(await problem('```kpi\n{"items":[]}\n```')).toMatch(/^the kpi block on line 1 is not valid/);
    expect(await problem('```mermaid\ngantt\n```')).toMatch(/^the mermaid block on line 1 cannot be drawn/);
    expect(await problem(`${CHART}\n\n`.repeat(41))).toContain('at most 40');
  });

  it('ends a diagram that takes too long, keeps the others, and lets agentd work meanwhile', async ({ expect }) => {
    const nodes = (name: string) => Array.from({ length: 30 }, (_, at) => name + at).join(' & ');
    const dense = `graph TD\n${nodes('A')} --> ${nodes('B')}`;
    const [before, after] = ['graph TD\nA --> B', 'graph TD\nC --> D'];
    let ticks = 0;
    const timer = setInterval(() => ticks++, 50);
    const drawn = await new Diagrams().draw([before, dense, after], 1_000);
    clearInterval(timer);
    expect(drawn.get(dense)).toEqual({ problem: expect.stringContaining('too complex') });
    for (const source of [before, after]) expect(drawn.get(source)).toHaveProperty('light');
    expect(ticks).toBeGreaterThan(5);
  });

  it('serves empty and cached requests during a miss and rechecks mixed requests when queued', async ({ expect }) => {
    const diagrams = new Diagrams();
    const original = 'graph TD\nA --> B';
    const edited = 'graph TD\nA --> C';
    const warm = await diagrams.draw([original], 5_000);
    let finished = false;
    const pending = diagrams.draw([edited], 5_000).finally(() => { finished = true; });
    const mixed = diagrams.draw([original, edited, edited], 5_000);
    const [empty, hit] = await Promise.all([diagrams.draw([], 5_000), diagrams.draw([original, original], 5_000)]);
    const bypassed = !finished;
    const [fresh, both] = await Promise.all([pending, mixed]);
    expect(bypassed).toBe(true);
    expect(empty.size).toBe(0);
    expect(hit.size).toBe(1);
    expect(hit.get(original)).toBe(warm.get(original));
    expect(both.size).toBe(2);
    expect(both.get(original)).toBe(warm.get(original));
    expect(both.get(edited)).toBe(fresh.get(edited));
    expect(both.get(edited)).not.toEqual(warm.get(original));
  });

  it('retries failed diagrams and evicts the oldest success after 200 entries', async ({ expect }) => {
    const diagrams = new Diagrams();
    const sources = Array.from({ length: 200 }, (_, i) => `graph TD\nA --> B${i}`);
    const first = 'graph TD\nA --> B0';
    const last = 'graph TD\nA --> B199';
    const warm = await diagrams.draw(sources, 5_000);
    const failed = await diagrams.draw(['gantt'], 5_000);
    expect(failed.get('gantt')).toHaveProperty('problem');
    expect((await diagrams.draw([first], 5_000)).get(first)).toBe(warm.get(first));
    const added = 'graph TD\nA --> B200';
    const [retry, again] = await Promise.all([
      diagrams.draw(['gantt', added], 5_000),
      diagrams.draw([first, last, added], 5_000),
    ]);
    expect(retry.get('gantt')).toHaveProperty('problem');
    expect(retry.get('gantt')).not.toBe(failed.get('gantt'));
    expect(again.get(added)).toBe(retry.get(added));
    expect(again.get(first)).toHaveProperty('light');
    expect(again.get(first)).not.toBe(warm.get(first));
    expect(again.get(last)).toBe(warm.get(last));
  });

  it('draws a diagram once for many requests at the same time', async ({ expect }) => {
    const diagrams = new Diagrams();
    const drawn = await Promise.all(Array.from({ length: 6 }, () => diagrams.draw(['graph TD\nA --> B'], 5_000)));
    expect(new Set(drawn.map((drawings) => drawings.get('graph TD\nA --> B'))).size).toBe(1);
  });

  it.for([
    'sk\\_live\\_abcdef\\_123456',
    'sk&#95;live_abcdef_123456',
    '```kpi\n{"items":[{"label":"Key","value":"sk\\u005flive_abcdef_123456"}]}\n```',
  ])('never shows a stored secret that is written as %j', async (disguised, { expect }) => {
    const secret = 'sk_live_abcdef_123456';
    const guarded = renderWith({ KEY: secret });
    expect(await renderer.html(page(disguised))).toContain(secret);
    expect(await guarded.problemWith(disguised)).toContain('a stored secret');
    expect(await guarded.html(page(disguised))).not.toContain(secret);
    expect(() => guarded.markdown(page(disguised))).toThrow('a stored secret');
  });

  it('tells small and close numbers apart', async ({ expect }) => {
    const html = (values: number[]) => renderer.html(page(`\`\`\`chart\n${JSON.stringify({ type: 'line', title: 't', labels: values.map(String), series: [{ name: 'n', values }] })}\n\`\`\``));
    expect(await html([0.001, 0.0042])).toContain('n 0.0042');
    const [, axis = ''] = /class="plot wide"[^>]*>(.*?)<g class="only-1">/s.exec(await html([10_000, 10_100])) ?? [];
    const ticks = [...axis.matchAll(/text-anchor="end">([^<]+)</g)].map(([, tick]) => tick);
    expect(ticks.length).toBeGreaterThan(2);
    expect(new Set(ticks).size).toBe(ticks.length);
  });

  it('keeps the bars of one label apart from the next', async ({ expect }) => {
    const labels = Array.from({ length: 60 }, (_, at) => `L${at}`);
    const series = Array.from({ length: 8 }, (_, at) => ({ name: `s${at}`, values: labels.map(() => 5) }));
    const html = await renderer.html(page(`\`\`\`chart\n${JSON.stringify({ type: 'bar', title: 't', labels, series })}\n\`\`\``));
    const [, narrow = ''] = /class="plot narrow"(.*?)<\/svg>/s.exec(html) ?? [];
    // M starts on the left edge. The Q after H rounds the corner on the right edge.
    const edges = (slot: number) => [...narrow.matchAll(new RegExp(`class="fill-${slot}" d="M([\\d.]+)[^"]*?H[\\d.]+Q([\\d.]+)`, 'g'))]
      .map(([, left, right]) => ({ left: Number(left), right: Number(right) }));
    const first = edges(1);
    const last = edges(series.length);
    expect(first).toHaveLength(labels.length);
    expect(last).toHaveLength(labels.length);
    for (let i = 1; i < labels.length; i++) expect(last[i - 1]!.right).toBeLessThan(first[i]!.left);
  });

  it('draws every kind of chart with extreme values', async ({ expect }) => {
    const chart = (type: string, values: (number | null)[], more = {}) =>
      `\`\`\`chart\n${JSON.stringify({ type, title: type, labels: values.map((_, at) => `Label number ${at}`), series: [{ name: 'n', values }], ...more })}\n\`\`\``;
    const content = [
      chart('line', [null, null]),
      chart('area', [5]),
      chart('bar', [-5, 0, 1e15]),
      chart('line', [-1e15, 1e15]),
      chart('donut', [1e15, 1e15]),
      chart('line', [7, 7, 7]),
      chart('bar', Array.from({ length: 60 }, (_, at) => at)),
      chart('bar', [1, 0], { stacked: true }),
      chart('donut', [0, 100, null]),
    ].join('\n\n');
    expect(await renderer.problemWith(content)).toBeNull();
    expect(await renderer.html(page(content))).not.toMatch(/NaN|Infinity|undefined/);
  });
});

describe('the Markdown export', () => {
  const trusting = new MarkdownIt({ html: true });
  trusting.validateLink = () => true;

  it.for(HOSTILE)('stays harmless in a viewer that runs HTML: %j', (hostile, { expect }) => {
    const exported = safeMarkdown(`${hostile}\n\n${TABLE}`);
    const tokens = trusting.parse(exported, {}).flatMap((token) => [token, ...(token.children ?? [])]);
    expect(tokens.filter(({ type }) => type.startsWith('html_') || type === 'image')).toEqual([]);
    const links = tokens.flatMap((token) => token.attrGet('href') ?? token.attrGet('src') ?? []);
    expect(links.filter((link) => !/^(https?:|mailto:)/i.test(link))).toEqual([]);
  });

  it('leaves an ordinary Page as it was written', ({ expect }) => {
    const ordinary = `${REPORT}\n\n[Skydocked](https://skydocked.test) <https://skydocked.test> 1 < 2, a: b!\n\n\`<b>\` and \`![x](y)\` and\n\n\`\`\`html\n<script>shown as code</script>\n\`\`\``;
    expect(safeMarkdown(ordinary)).toBe(ordinary);
  });
});

describe('Pages in a conversation', () => {
  type View = { version: number; latest: number; html: string; revisions: { version: number }[]; share: { path: string; url: string; tailscaleUrl: string | null } | null };

  async function openChat(config: Record<string, unknown> = {}) {
    const { api, daemon } = await startInProcess(makeHome(config));
    const session = await Session.create(api);
    const run = async (tool: string, input: unknown) => {
      await session.send(call(tool, input));
      const last = (await session.events()).findLast((event) => event.kind === 'tool_result');
      if (last?.kind !== 'tool_result') throw new Error('no tool ran');
      return last;
    };
    return { api, url: daemon.url, token: daemon.token, run };
  }

  it('creates, edits, reads and lists one Page', async ({ expect }) => {
    const { api, run } = await openChat();
    const made = JSON.parse((await run('write_page', { title: 'Report', content: REPORT })).output) as { id: string };
    expect(made).toEqual({ id: expect.stringMatching(/^page_/), title: 'Report', version: 1 });
    expect(JSON.parse((await run('edit_page', { id: made.id, replacements: [{ find: '| Tea | 4 |', replace: '| Tea | $& |' }] })).output)).toEqual({ ...made, title: 'Report', version: 2 });
    const read = (await run('read_page', { id: made.id })).output;
    expect(JSON.parse(read.split('\n')[0] ?? '')).toMatchObject({ id: made.id, version: 2 });
    expect(read).toContain('| Tea | $& |');
    expect((await run('list_pages', {})).output.split('\n')).toHaveLength(1);
    expect(await api.call('GET', '/v1/pages')).toMatchObject({ pages: [{ id: made.id, version: 2 }] });

    const view = await api.call<View>('GET', `/v1/pages/${made.id}?version=1&theme=dark`);
    expect(view).toMatchObject({ version: 1, latest: 2, revisions: [{ version: 2 }, { version: 1 }], share: null });
    expect(view.html).toContain('data-theme="dark"');
    expect(view.html).toMatch(/Tea[\s\S]*>4</);
  });

  it('refuses what it cannot do, and saves nothing', async ({ expect }) => {
    const { run } = await openChat();
    const { id } = JSON.parse((await run('write_page', { title: 'Plan', content: 'tea tea' })).output) as { id: string };
    const refused = async (tool: string, input: unknown) => {
      const { status, output } = await run(tool, input);
      expect(status).toBe('error');
      return output;
    };
    expect(await refused('read_page', { id: 'page_none' })).toBe('there is no Page with the id page_none');
    expect(await refused('edit_page', { id: 'page_none', content: 'x' })).toBe('there is no Page with the id page_none');
    expect(await refused('edit_page', { id, replacements: [{ find: 'tea', replace: 'milk' }] })).toContain('on the Page 2 times');
    expect(await refused('edit_page', { id, replacements: [{ find: 'milk', replace: 'tea' }] })).toContain('not on the Page');
    expect(await refused('edit_page', { id, content: 'x', version: 4 })).toContain('the Page is at version 1 now, not 4');
    expect(await refused('edit_page', { id })).toContain('give a title, content or replacements');
    expect(await refused('edit_page', { id, content: '```chart\n{}\n```' })).toContain('Nothing was saved, because the chart block on line 1');
    expect((await run('list_pages', {})).output).toContain('"version":1');
  });

  it.for([
    ['many lines', Array.from({ length: 100 }, (_, at) => `line ${at + 1} of the Page 🚀`).join('\n')],
    ['one long line', 'tea and 🚀 '.repeat(300)],
  ] as const)('reads a long Page in parts: %s', async ([, content], { expect }) => {
    const { run } = await openChat({ outputLimitBytes: 1_000 });
    const { id } = JSON.parse((await run('write_page', { title: 'Long', content })).output) as { id: string };
    let seen = '';
    for (let offset: number | undefined = 0; offset !== undefined; ) {
      const { output } = await run('read_page', { id, offset });
      expect(Buffer.byteLength(output)).toBeLessThanOrEqual(1_000);
      const [, part = '', next] = /^[^\n]*\n\n(.*?)(?:\n\[cut here: call read_page with offset (\d+) for the rest\])?$/s.exec(output) ?? [];
      seen += part;
      offset = next === undefined ? undefined : Number(next);
    }
    expect(seen).toBe(content);
  });

  it('answers an edit that runs again after a crash with the version it already saved', async ({ expect }) => {
    const { store } = openStore();
    const [writePage, editPage] = pageTools({ pages: store, renderer, outputLimitBytes: 1_000 });
    const context = (callId: string) => ({ ...source(callId), scope: null, signal: new AbortController().signal });
    const { id } = JSON.parse((await writePage!.run({ title: 'Plan', content: 'Buy tea' }, context('1'))).output) as { id: string };
    const edit = () => editPage!.run({ id, replacements: [{ find: 'tea', replace: 'milk' }] }, context('2'));
    const saved = await edit();
    expect(JSON.parse(saved.output)).toMatchObject({ version: 2 });
    expect(await edit()).toEqual(saved);
    expect(store.list()).toMatchObject([{ id, version: 2 }]);
  });

  it('exports a version as Markdown and as HTML', async ({ expect }) => {
    const { api, run } = await openChat();
    const { id } = JSON.parse((await run('write_page', { title: 'Q4 & Pläne', content: `${TABLE}\n\n<script>alert(1)</script>` })).output) as { id: string };
    const markdown = await api.call<{ text: string }>('GET', `/v1/pages/${id}/export?format=markdown`);
    expect(markdown).toEqual({ name: 'q4-pläne-v1.md', type: 'text/markdown', text: `${TABLE}\n\n&lt;script>alert(1)&lt;/script>` });
    const html = await api.call<{ name: string; type: string; text: string }>('GET', `/v1/pages/${id}/export?format=html&version=1`);
    expect(html).toMatchObject({ name: 'q4-pläne-v1.html', type: 'text/html' });
    expect(html.text).toMatch(/^<!doctype html>/);
    expect(dangersIn(html.text)).toEqual([]);
    await expect(api.call('GET', `/v1/pages/${id}/export?format=pdf`)).rejects.toThrow();
  });

  it('serves a shared Page without a token, read-only, until the link is turned off', async ({ expect }) => {
    const { api, url, run } = await openChat();
    const { id } = JSON.parse((await run('write_page', { title: 'Plan', content: '<script>alert(1)</script> hello' })).output) as { id: string };
    const { share } = await api.call<View>('PUT', `/v1/pages/${id}/share`);
    if (!share) throw new Error('the Page is not shared');
    expect(share.url).toBe(`${url}${share.path}`);

    const answer = await fetch(share.url);
    expect(answer.status).toBe(200);
    expect(answer.headers.get('content-security-policy')).toMatch(/^default-src 'none'.*sandbox allow-popups/);
    const html = await answer.text();
    expect(html).toContain('hello');
    expect(html).not.toContain(id);
    expect(dangersIn(html)).toEqual([]);

    for (const method of ['POST', 'PUT', 'PATCH', 'DELETE']) expect((await fetch(share.url, { method })).status).toBe(401);
    expect((await fetch(`${url}/v1/pages/${id}`)).status).toBe(401);
    expect((await fetch(`${url}/share/${'A'.repeat(43)}`)).status).toBe(404);
    expect((await fetch(`${url}/share/${id}`)).status).toBe(404);

    await run('edit_page', { id, content: 'goodbye' });
    expect(await (await fetch(share.url)).text()).toContain('goodbye');
    expect(await api.call('DELETE', `/v1/pages/${id}/share`)).toEqual({ share: null });
    expect((await fetch(share.url)).status).toBe(404);
  });

  it('answers 404 for a Page or a version that does not exist', async ({ expect }) => {
    const { api, run } = await openChat();
    const { id } = JSON.parse((await run('write_page', { title: 'Plan', content: 'First' })).output) as { id: string };
    const status = async (path: string, method = 'GET') => {
      const response = await api.request('/v1/pages/' + path, { method });
      response.resume();
      return response.statusCode;
    };
    expect(await status(`${id}?version=1`)).toBe(200);
    expect(await status(`${id}?version=2`)).toBe(404);
    expect(await status('page_none')).toBe(404);
    expect(await status('page_none/share', 'PUT')).toBe(404);
    await expect(api.call('GET', '/v1/pages/page_none')).rejects.toThrow('there is no Page with the id page_none');
    await expect(api.call('PUT', '/v1/pages/page_none/share')).rejects.toThrow('there is no Page');
  });

  it('offers a Tailscale address only when the relay there proves that it knows the token', async ({ expect }) => {
    const { url, token } = await openChat();
    const port = Number(new URL(url).port);
    expect(await relayUrl(token, '127.0.0.1', port)).toBe(url);
    expect(await relayUrl('another token', '127.0.0.1', port)).toBeNull();
    expect(await relayUrl(token, undefined, port)).toBeNull();
  });
});
