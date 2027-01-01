import { describe, expect, test, vi } from 'vitest';
import { DaemonError, problemText } from '../src/api/client';
import type { AgentEvent, Session } from '../src/api/schema';
import { readConversation, readConversations } from '../src/backup/conversations';
import { CopyError, createCopies, type CopyFiles } from '../src/backup/copies';
import { itemsOf } from '../src/backup/events';
import { backupFile, safeName } from '../src/backup/export';
import { htmlFile } from '../src/backup/html';
import { MAX_IMPORT_CONVERSATIONS, MAX_IMPORT_MB, MB, readImport } from '../src/backup/import';
import { countMessages, previewImport } from '../src/backup/preview';
import type { Conversation, Item } from '../src/backup/items';

const HOSTILE = '</style></title></pre><script>alert(1)</script><img src=x onerror="alert(1)"> "\'&`';
const now = new Date(2026, 5, 10, 9, 8, 7);

type Unstamped = AgentEvent extends infer E ? (E extends AgentEvent ? Omit<E, 'seq' | 'at'> : never) : never;
const start = Date.parse('2026-06-10T09:00:00.000Z');
const stamped = (events: Unstamped[], everyMs = 1_000) =>
  events.map((event, index) => ({ ...event, seq: index + 1, at: new Date(start + index * everyMs).toISOString() }) as AgentEvent);

const turnId = 'turn';
const said = (text: string): Unstamped => ({ kind: 'assistant_message', turnId, model: 'fake', content: [{ type: 'text', text }] });
const asked = (text: string): Unstamped => ({ kind: 'turn_started', turnId, text, selection: undefined });
const call = (callId: string, tool: string, input: unknown, access: 'safe' | 'needs_approval' | 'rejected' = 'safe'): Unstamped => ({ kind: 'tool_call', turnId, callId, tool, input, access });
const result = (callId: string, status: 'ok' | 'error' | 'denied' | 'interrupted' | 'cancelled', output = ''): Unstamped => ({ kind: 'tool_result', turnId, callId, status, output });

const chat = stamped([
  { kind: 'session_created', title: 'Plan' },
  asked('> the old plan\n\nchange it'),
  said('On it.'),
  call('c1', 'read_file', { path: 'plan.md' }),
  { kind: 'tool_started', turnId, callId: 'c1' },
  result('c1', 'ok', 'buy tea\n'),
  call('c2', 'run_command', { program: 'rm', args: ['-r', 'old'] }, 'needs_approval'),
  { kind: 'waiting_approval', turnId, callId: 'c2', reason: 'It deletes files.' },
  { kind: 'approval_decided', turnId, callId: 'c2', decision: 'approve' },
  { kind: 'tool_started', turnId, callId: 'c2' },
  result('c2', 'error', `x${'y'.repeat(700)}`),
  call('c3', 'write_file', { path: '/etc/passwd' }, 'rejected'),
  result('c3', 'error', 'outside the workspace'),
  call('c4', 'skill_save', { slug: 'weekly' }, 'needs_approval'),
  result('c4', 'cancelled'),
  call('c5', 'brand_new_tool', null),
  { kind: 'other' },
  { kind: 'turn_ended', turnId, status: 'failed', reason: 'The model stopped.' },
]);

const conversation = (items: Item[], id = 'a', name = 'Plan'): Conversation => ({ bot: { id, name }, items });
const text = (id: string, md = id): Item => ({ id, kind: 'text', from: 'bot', md });
const saved = (file: string) => ({ size: file.length, text: async () => file });
const imported = async (file: string) => {
  const read = await readImport(saved(file));
  if (!read.ok) throw new Error(read.reason);
  return read.conversations;
};
const reason = async (input: unknown) => {
  const read = await readImport(saved(typeof input === 'string' ? input : JSON.stringify(input)));
  return read.ok ? 'imported' : read.reason;
};
const backup = (over: object = {}) => ({ format: 'skydocked-workspace', version: 1, exportedAt: '2026-06-10T09:00:00.000Z', conversations: [conversation([text('t1')])], ...over });

describe('the desktop format', () => {
  test('turns the events of a chat into desktop items', () => {
    const items = itemsOf(chat);
    expect(items).toMatchObject([
      { id: 't2', kind: 'text', from: 'user', md: 'change it', replyTo: 'the old plan' },
      { id: 't3', kind: 'text', from: 'bot', md: 'On it.' },
      { id: 'c1', kind: 'tool', title: 'Read plan.md', app: 'page', state: 'done', took: 'Done', steps: [{ label: 'buy tea', done: true }] },
      { id: 'c2', kind: 'approval', title: 'Run rm -r old', state: 'allowed', body: 'It deletes files.' },
      { id: 'c2:run', kind: 'tool', state: 'done', took: 'Failed', steps: [{ label: `x${'y'.repeat(599)}…`, done: false }] },
      { id: 'c3', kind: 'tool', took: 'Blocked', steps: [{ label: 'outside the workspace' }] },
      { id: 'c4', kind: 'approval', title: 'Save the skill weekly', state: 'stopped' },
      { id: 'c5', kind: 'tool', title: 'Use brand_new_tool', state: 'running' },
      { id: 'end18', kind: 'note', label: 'This turn failed. The model stopped.' },
    ]);
  });

  test('shows the time again only after a gap of 30 minutes', () => {
    const times = (everyMs: number) => itemsOf(stamped([asked('one'), asked('two')], everyMs)).filter(({ kind }) => kind === 'time').length;
    expect([times(30 * 60_000), times(30 * 60_000 + 1)]).toEqual([1, 2]);
  });

  test('keeps the exact local date and time around both US daylight saving transitions', () => {
    const instants = ['2024-03-10T07:30Z', '2024-03-10T08:30Z', '2024-11-03T06:30Z', '2024-11-03T07:30Z'];
    const events = instants.map((at, i) => ({ ...asked('hello'), at, seq: i + 1 }));
    const items = itemsOf(events);
    const labels = instants.map((at) => new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }));
    expect(items.filter((item) => item.kind === 'time').map((item) => item.label)).toEqual(labels);
    const page = htmlFile(conversation(items), now).text;
    instants.forEach((at, i) => {
      const day = new Date(at).toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
      expect(page).toContain(`<p class="aside">${day}, ${labels[i]}</p>`);
    });
  });

  test('preserves imported labels with missing or out-of-range timestamps', () => {
    const page = htmlFile(conversation([
      { kind: 'time', id: 'a', label: '9:00\u202fAM' },
      { kind: 'time', id: 'b', label: '3:00 PM', at: 1e20 },
    ]), now).text;
    expect(page).toContain('<p class="aside">9:00\u202fAM</p>');
    expect(page).toContain('<p class="aside">Invalid Date, 3:00 PM</p>');
  });

  test('has the same items as the desktop app, and each app can import the file of the other', async () => {
    const desktop = (path: string) => import(new URL(`../../../app/src/${path}.ts`, import.meta.url).href) as Promise<Record<string, (...input: unknown[]) => unknown>>;
    const [events, exports, imports] = await Promise.all([desktop('native/events'), desktop('core/export'), desktop('core/import')]);
    const wire = chat.map((event) => (event.kind === 'other' ? { ...event, kind: 'compacted' } : event));
    const shown = events.addEvents?.(events.emptyChat, wire) as { items: Item[] };
    expect(itemsOf(chat)).toEqual(shown.items);
    const waiting = stamped([
      { kind: 'chat_pending', turnId, text: 'queued' }, asked('queued'),
      { kind: 'chat_pending', turnId: 'clarify', text: 'unclear', notice: 'Which one?' },
      { kind: 'chat_pending', turnId: 'stopped', text: 'cancel me' }, { kind: 'chat_cancel', turnId: 'stopped' },
    ]);
    const desktopWaiting = events.addEvents?.(events.emptyChat, waiting) as { items: Item[] };
    expect(itemsOf(waiting)).toEqual(desktopWaiting.items);
    const queued = conversation(desktopWaiting.items, 'b');
    const desktopFile = exports.exportWorkspace?.({ bots: [queued.bot], conversations: { b: { phase: 'ready', ...desktopWaiting } } }, now) as { text: string };
    expect(await imported(desktopFile.text)).toEqual([{ ...queued, exportedAt: now.toISOString() }]);

    const file = backupFile([conversation(itemsOf(chat)), conversation(itemsOf(waiting), 'b')], now);
    const read = await imports.readImport?.(new Blob([file.text]), MAX_IMPORT_MB);
    expect(read).toEqual({ ok: true, conversations: [conversation(shown.items), queued].map((entry) => ({ ...entry, exportedAt: now.toISOString() })) });
    expect(exports.fileTime?.(now)).toBe('2026-06-10-090807');
  });

  test('writes a backup that it can read back', async () => {
    const file = backupFile([conversation(itemsOf(chat)), conversation([text('t1', HOSTILE)], 'b')], now);
    expect(file).toMatchObject({ name: 'skydocked-backup-2026-06-10-090807.json' });
    expect(JSON.parse(file.text)).toMatchObject({ format: 'skydocked-workspace', version: 1, exportedAt: now.toISOString() });
    expect((await imported(file.text)).map(({ items }) => items)).toEqual([itemsOf(chat), [text('t1', HOSTILE)]]);
  });

  test('makes a file name from any chat title', () => {
    expect(['Plan: the/day!', '../..', '', 'Café 日本', 'a'.repeat(80)].map(safeName)).toEqual(['plan-the-day', 'conversation', 'conversation', 'café-日本', 'a'.repeat(60)]);
  });
});

describe('reading chats', () => {
  const session = (id: string, lastSeq: number, title = 'Plan'): Session => ({ id, title, lastSeq, origin: { kind: 'user' }, status: 'idle' });

  test('reads every page up to the last event', async () => {
    const events = vi.fn(async (_: string, after: number) => chat.slice(after, after + 5));
    expect((await readConversation({ events }, session('a', chat.length))).items).toEqual(itemsOf(chat));
    expect(events.mock.calls.map(([, after]) => after)).toEqual([0, 5, 10, 15]);
  });

  test('rejects a repeated or empty page before the advertised end without counting the chat', async () => {
    for (let size = 1; size <= chat.length; size++) {
      const same = vi.fn(async () => chat.slice(0, size));
      await expect(readConversation({ events: same }, session('a', size + 1))).rejects.toThrow(/incomplete history/i);
      expect(same).toHaveBeenCalledTimes(2);
    }
    const onRead = vi.fn();
    const incomplete = readConversations({ events: async () => [] }, [session('a', 9)], onRead);
    await expect(incomplete).rejects.toBeInstanceOf(DaemonError);
    await expect(incomplete.catch(problemText)).resolves.toMatch(/incomplete history.*Plan.*0 before 9/i);
    expect(onRead).not.toHaveBeenCalled();
  });

  test('exports a truly empty chat without requesting events', async () => {
    const events = vi.fn(async () => []);
    expect(await readConversation({ events }, session('a', 0, ''))).toEqual({ bot: { id: 'a', name: 'Untitled chat' }, items: [] });
    expect(events).not.toHaveBeenCalled();
  });

  test('reports progress, and fails as a whole if one chat cannot be read', async () => {
    const onRead = vi.fn();
    const events = async (id: string) => (id === 'bad' ? Promise.reject(new Error('gone')) : chat);
    await readConversations({ events }, [session('a', chat.length), session('b', chat.length)], onRead);
    expect(onRead.mock.calls).toEqual([[1], [2]]);
    await expect(readConversations({ events }, [session('a', chat.length), session('bad', 1)], onRead)).rejects.toThrow('gone');
  });
});

describe('the HTML page', () => {
  const everyKind: Item[] = [
    { id: '1', kind: 'time', label: HOSTILE },
    { id: '2', kind: 'note', label: HOSTILE },
    { id: '3', kind: 'event', icon: HOSTILE, lead: HOSTILE, detail: HOSTILE },
    { id: '4', kind: 'text', from: 'user', md: HOSTILE, replyTo: HOSTILE, reaction: HOSTILE, author: HOSTILE },
    { id: '5', kind: 'text', from: 'bot', md: `# ${HOSTILE}\n\n> ${HOSTILE}\n\n- ${HOSTILE}\n\n\`\`\`${HOSTILE}\n${HOSTILE}\n\`\`\`\n\n**${HOSTILE}** [x](https://a.b/"onmouseover="alert(1)) [y](javascript:alert(1))` },
    { id: '6', kind: 'question', title: HOSTILE, options: [HOSTILE], state: 'answered', subtitle: HOSTILE, answer: [0], otherText: HOSTILE },
    { id: '7', kind: 'tool', title: HOSTILE, app: HOSTILE, state: 'done', took: HOSTILE, steps: [{ label: HOSTILE, detail: HOSTILE }, { label: `${HOSTILE}\n${HOSTILE}` }] },
    { id: '8', kind: 'approval', app: HOSTILE, icon: HOSTILE, title: HOSTILE, rule: HOSTILE, state: 'allowed', body: HOSTILE, detail: HOSTILE },
    { id: '9', kind: 'draft', app: HOSTILE, icon: HOSTILE, title: HOSTILE, body: HOSTILE, action: HOSTILE, state: 'sent', lead: HOSTILE, leadValue: HOSTILE },
    { id: '10', kind: 'files', from: 'bot', items: [{ name: HOSTILE, type: HOSTILE, size: HOSTILE }] },
    { id: '11', kind: 'images', from: 'user', items: [{ name: HOSTILE, scene: HOSTILE, pending: true }] },
  ];

  test('escapes hostile text in every kind of item and in the name', () => {
    const page = htmlFile(conversation(everyKind, 'a', HOSTILE), now).text;
    const tags = new Set([...page.matchAll(/<\/?([a-z][a-z0-9]*)/gi)].map(([, tag]) => tag));
    const known = ['html', 'head', 'meta', 'title', 'style', 'body', 'header', 'main', 'article', 'h1', 'h2', 'h3', 'p', 'ul', 'li', 'span', 'pre', 'blockquote', 'a', 'strong', 'em', 'code', 's', 'br', 'hr'];
    expect([...tags].filter((tag) => !known.includes(tag ?? ''))).toEqual([]);
    expect(page.match(/<\/style>/g)).toHaveLength(1);
    expect(page.match(/<\/title>/g)).toHaveLength(1);
    expect(page).not.toMatch(/<[^>]*\son[a-z]+=/i);
    expect(page).not.toMatch(/href="(?!https:)/);
  });

  test('blocks scripts and loads nothing', () => {
    const page = htmlFile(conversation(itemsOf(chat)), now);
    expect(page).toMatchObject({ name: 'skydocked-plan-2026-06-10-090807.html' });
    expect(page.text).toContain(`content="default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'"`);
    expect(page.text).not.toMatch(/<(script|link|img|iframe)|src=|url\(/);
  });

  test('shows the messages, the tools and the approvals', () => {
    const page = htmlFile(conversation(itemsOf(chat)), now).text;
    for (const shown of ['<h2>You</h2>', '<blockquote>the old plan</blockquote>', 'Plan used a tool: Read plan.md (Done)', 'It deletes files.', 'Allowed · Run rm -r old', 'This turn failed. The model stopped.', 'Exported from Skydocked on June 10, 2026']) {
      expect(page).toContain(shown);
    }
  });
});

describe('import', () => {
  test('reads one desktop conversation, drops unknown keys and skips a byte order mark', async () => {
    const file = { format: 'skydocked-conversation', version: 1, exportedAt: '2026-06-10T09:00:00.000Z', bot: { id: 'a', name: 'Plan', color: 'red' }, items: [{ ...text('t1'), extra: 1 }] };
    expect(await imported(`\uFEFF${JSON.stringify(file)}`)).toEqual([{ ...conversation([text('t1')]), exportedAt: file.exportedAt }]);
  });

  test('reads the exports that Orbit made', async () => {
    const [entry] = await imported(JSON.stringify(backup()));
    expect(await imported(JSON.stringify(backup({ format: 'orbit-workspace' })))).toEqual([entry]);
    expect(await imported(JSON.stringify({ ...entry, format: 'orbit-conversation', version: 1 }))).toEqual([entry]);
  });

  const damaged = (item: object) => backup({ conversations: [{ bot: { id: 'a', name: 'Plan' }, items: [text('t1'), item] }] });
  test.each([
    ['a cut off file', '{"format":"skydocked-work', 'This file is not complete JSON. It may be damaged or cut off.'],
    ['another format', { format: 'chatgpt', version: 1 }, 'This file is not a Skydocked conversation or backup. Choose a JSON file that Skydocked exported.'],
    ['a list', [], 'This file is not a Skydocked conversation or backup. Choose a JSON file that Skydocked exported.'],
    ['null', 'null', 'This file is not a Skydocked conversation or backup. Choose a JSON file that Skydocked exported.'],
    ['a newer version', backup({ version: 2 }), 'This file has version 2. This Skydocked reads only version 1.'],
    ['no version', backup({ version: undefined }), 'This file has an unknown version. This Skydocked reads only version 1.'],
    ['a version that is text', backup({ version: '1' }), 'This file has an unknown version. This Skydocked reads only version 1.'],
    ['no conversations', backup({ conversations: [] }), 'This backup has no conversations.'],
    ['too many conversations', backup({ conversations: Array(MAX_IMPORT_CONVERSATIONS + 1).fill(conversation([])) }), 'This backup has more than 1000 conversations.'],
    ['a wrong date', backup({ exportedAt: 'yesterday' }), 'This file is damaged: file.exportedAt is not a date.'],
    ['no list', backup({ conversations: {} }), 'This file is damaged: file.conversations is not a list.'],
    ['a missing text', damaged({ id: 't2', kind: 'text', from: 'bot' }), 'This file is damaged: file.conversations[0].items[1].md is not text.'],
    ['an unknown kind', damaged({ id: 'x', kind: 'script' }), 'This file is damaged: file.conversations[0].items[1].kind is not a known kind.'],
    ['an unknown sender', damaged({ ...text('t2'), from: 'root' }), 'This file is damaged: file.conversations[0].items[1].from is not one of bot, user.'],
    ['an item that is not a record', damaged([]), 'This file is damaged: file.conversations[0].items[1] is not a record.'],
    ['an answer that is not an option', damaged({ id: 'q', kind: 'question', title: 'x', options: ['a'], state: 'answered', answer: [1] }), 'This file is damaged: file.conversations[0].items[1].answer is not a list of options.'],
  ])('refuses %s', async (_, input, expected) => {
    expect(await reason(input)).toBe(expected);
  });

  test('refuses a file over the limit without reading it, and one that is not text', async () => {
    const read = vi.fn(async () => '{}');
    expect(await readImport({ size: MAX_IMPORT_MB * MB + 1, text: read })).toEqual({ ok: false, reason: 'This file is larger than 50 MB.' });
    expect(read).not.toHaveBeenCalled();
    expect(await readImport({ size: 1, text: () => Promise.reject(new Error('utf8')) })).toEqual({ ok: false, reason: 'This file could not be read as text.' });
  });

  test('says what is new, already here, twice in the file or empty', () => {
    const at = '2026-06-10T09:00:00.000Z';
    const from = (items: Item[], id = 'a') => ({ ...conversation(items, id), exportedAt: at });
    const states = (wanted: Item[][], held: Item[][] = [], id = 'a') => previewImport(wanted.map((items) => from(items)), held.map((items) => from(items, id))).map(({ state }) => state);
    const [one, two, three] = [text('1'), text('2'), text('3')];
    expect(states([[one, two]], [[one, two, three]])).toEqual(['imported']);
    expect(states([[one, two, three]], [[one, two]])).toEqual(['new']);
    expect(states([[two, one]], [[one, two]])).toEqual(['new']);
    expect(states([[one]], [[one]], 'another')).toEqual(['new']);
    expect(states([[one], [one], []])).toEqual(['new', 'repeated', 'empty']);
    expect(states([[{ ...one, reaction: '+1' } as Item]], [[one]])).toEqual(['imported']);
    expect(states([[{ id: 't', kind: 'time', label: '9:00 AM', at: 5 }]], [[{ id: 't', kind: 'time', label: '11:00 AM', at: 5 }]])).toEqual(['imported']);
  });

  test('counts messages, not times and notes', () => {
    expect(countMessages(itemsOf(chat))).toBe(8);
  });
});

describe('imported copies', () => {
  function memory(files = new Map<string, string>()) {
    const storage: CopyFiles = {
      names: async () => [...files.keys()],
      read: async (name) => files.get(name) ?? '',
      write: async (name, content) => void files.set(name, content),
      remove: async (name) => void files.delete(name),
    };
    let made = 0;
    return { files, storage, open: (over: Partial<CopyFiles> = {}) => createCopies({ files: { ...storage, ...over }, newId: () => `copy${(made += 1)}`, now: () => now }) };
  }
  const wanted = (id: string, md = id) => ({ ...conversation([text('t1', md)], id), exportedAt: '2026-06-10T09:00:00.000Z' });

  test('are still there after a restart, and can be removed', async () => {
    const phone = memory();
    await phone.open().add([wanted('a'), wanted('b')]);
    const reopened = phone.open();
    expect((await reopened.list()).copies).toMatchObject([{ id: 'copy1', bot: { id: 'a' }, importedAt: now.toISOString() }, { id: 'copy2' }]);
    await reopened.remove('copy1');
    expect((await reopened.list()).copies.map(({ id }) => id)).toEqual(['copy2']);
    expect([...phone.files.keys()]).toEqual(['copy2.json']);
  });

  test('are saved together or not at all', async () => {
    const phone = memory();
    let writes = 0;
    const copies = phone.open({ write: async (name, content) => ((writes += 1) === 2 ? Promise.reject(new Error('disk full')) : phone.storage.write(name, content)) });
    await expect(copies.add([wanted('a'), wanted('b')])).rejects.toThrow('could not be saved on this phone');
    expect(phone.files.size).toBe(0);
    expect((await copies.list()).copies).toEqual([]);
  });

  test('take up to 50 MB together, also for two imports at once', async () => {
    const copies = memory().open();
    const large = wanted('a', 'é'.repeat(13 * MB));
    const [first, second] = await Promise.allSettled([copies.add([large]), copies.add([large])]);
    expect(first.status).toBe('fulfilled');
    expect(second).toMatchObject({ status: 'rejected', reason: expect.any(CopyError) });
    expect((await copies.list()).copies).toHaveLength(1);
  });

  test('leave a file that cannot be read where it is, and count it', async () => {
    const phone = memory(new Map([['broken.json', '{']]));
    await phone.open().add([wanted('a')]);
    const listed = await phone.open().list();
    expect(listed).toMatchObject({ unreadable: 1, copies: [{ id: 'copy1' }] });
    expect(phone.files.has('broken.json')).toBe(true);
  });

  test('stay in the list if the phone cannot remove them, and load again after a failure', async () => {
    const phone = memory();
    const names = vi.fn(phone.storage.names).mockRejectedValueOnce(new Error('locked'));
    const copies = phone.open({ names, remove: () => Promise.reject(new Error('locked')) });
    await expect(copies.list()).rejects.toThrow('locked');
    await copies.add([wanted('a')]);
    await expect(copies.remove('copy1')).rejects.toThrow('could not be removed');
    expect((await copies.list()).copies).toHaveLength(1);
  });
});
