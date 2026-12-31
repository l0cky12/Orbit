import { spawn } from 'node:child_process';
import { randomBytes as nodeRandomBytes } from 'node:crypto';
import { once } from 'node:events';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { teardown } from './teardown';
import { createRelay } from '../../relay/orbit-relay.mjs';
import { DaemonClient } from '../../src/api/client';
import { draftOf, findSkills, readInstructions, saveDraft } from '../../src/lib/skills';
import { memoryVault, randomBytes } from '../helpers';
import { createChat, type Chat } from '../../src/state/chat';
import { createUnsent } from '../../src/state/connection';
import { callsOf } from '../../src/state/transcript';
import { readConversations } from '../../src/backup/conversations';
import { backupFile } from '../../src/backup/export';
import { htmlFile } from '../../src/backup/html';
import { readImport } from '../../src/backup/import';
import { countMessages, previewImport } from '../../src/backup/preview';
import { writtenPage } from '../../src/pages/calls';
import { shareLink } from '../../src/pages/schema';
import { draftOf as memoryDraftOf, editMemory } from '../../src/memory/edit';
import { vaultCalls } from '../../src/vault/api';
import { bodyOf, draftOf as vaultDraftOf, newDraft } from '../../src/vault/entries';

const entry = fileURLToPath(new URL('../../../../dist/main.js', import.meta.url));
const home = mkdtempSync(join(tmpdir(), 'skydocked-mobile-live-'));
/** The daemon must not open the keyring of the person who runs the test. */
const NO_KEYRING = 'unix:path=/nonexistent/skydocked-tests';
const relay = createRelay({ home });
let daemon: ReturnType<typeof spawn> | undefined;
let client: DaemonClient;

const wait = { timeout: 15_000, interval: 25 };
const call = (tool: string, input: unknown) => `call ${tool} ${JSON.stringify(input)}`;
const lines = (chat: Chat) => chat.store.get().transcript.entries.map((entry) => (entry.kind === 'call' ? `${entry.title}: ${entry.state}` : entry.text));

beforeAll(async () => {
  if (!existsSync(entry)) throw new Error('Build the daemon first: run `npm ci && npm run build` in the root of the repository.');
  writeFileSync(join(home, 'config.json'), JSON.stringify({ port: 0, provider: { kind: 'fake' } }));
  writeFileSync(join(home, 'secrets.json'), '{}', { mode: 0o600 });
  // The skill list must not depend on what the developer installed.
  const env = {
    ...process.env, AGENTD_HOME: home, DBUS_SESSION_BUS_ADDRESS: NO_KEYRING, HOME: home, USERPROFILE: home,
    CLAUDE_CONFIG_DIR: undefined, CODEX_HOME: undefined, GROK_HOME: undefined, OPENCODE_CONFIG_DIR: undefined, XDG_CONFIG_HOME: undefined,
  };
  daemon = spawn(process.execPath, [entry], { env, stdio: 'ignore' });
  relay.listen(0, '127.0.0.1');
  await once(relay, 'listening');
  await vi.waitFor(() => expect(existsSync(join(home, 'endpoint.json'))).toBe(true), wait);
  const token = readFileSync(join(home, 'token'), 'utf8').trim();
  client = new DaemonClient({ url: `http://127.0.0.1:${(relay.address() as AddressInfo).port}`, token, fetch: (url, init) => fetch(url, init), randomBytes });
  await vi.waitFor(() => client.health(), wait);
});

afterAll(async () => {
  await teardown(home, relay, daemon);
});

test('a chat runs an approved call, and the reply arrives through the stream', async () => {
  const chat = createChat({ client, sessionId: null, unsent: createUnsent(memoryVault()) });
  chat.resume();
  await chat.send(call('write_file', { path: 'hello.txt', content: 'hi from the phone' }));
  await vi.waitFor(() => expect(callsOf(chat.store.get().transcript)[0]?.state).toBe('needs_approval'), wait);
  await chat.decide(callsOf(chat.store.get().transcript)[0]!.id, 'approve');
  await vi.waitFor(() => expect(chat.store.get()).toMatchObject({ phase: 'ready', transcript: { turnId: null } }), wait);
  chat.pause();
  expect(lines(chat)[1]).toBe('Write hello.txt: ok');
  expect(readFileSync(join(home, 'workspace', 'hello.txt'), 'utf8')).toBe('hi from the phone');
  expect((await client.sessions()).map(({ id }) => id)).toContain(chat.store.get().sessionId);
});

test('a question card goes to the Bot once, and is still answered in a chat that opens later', async () => {
  const chat = createChat({ client, sessionId: null, unsent: createUnsent(memoryVault()) });
  const cardOf = ({ store }: Chat) => store.get().transcript.entries.flatMap((entry) => (entry.kind === 'question' ? [entry.card] : []))[0];
  chat.resume();
  await chat.send(call('ask_question', { questions: [{ id: 'tea', prompt: 'Which tea?', options: [{ id: 'green', label: 'Green' }, { id: 'black', label: 'Black' }] }] }));
  await vi.waitFor(() => expect(chat.store.get()).toMatchObject({ phase: 'ready', transcript: { turnId: null, entries: [{}, { kind: 'question' }] } }), wait);
  const { callId } = cardOf(chat)!;
  const settlement = { state: 'answered' as const, answers: [{ questionId: 'tea', optionIds: ['green'] }] };
  const id = chat.store.get().sessionId!;
  await Promise.all([chat.settleQuestionCard(callId, settlement), client.settleQuestionCard(id, callId, settlement)]);
  await vi.waitFor(() => expect(chat.store.get().transcript).toMatchObject({ turnId: null, entries: [{}, { card: { settlement } }, { kind: 'assistant' }] }), wait);
  chat.pause();
  expect(chat.store.get().problem).toBeNull();
  const started = (await client.events(id, 0)).flatMap((event) => (event.kind === 'turn_started' ? [event.text] : []));
  expect(started.slice(1)).toEqual(['You asked: "Which tea?"\nI picked: "Green"']);

  const later = createChat({ client, sessionId: id, unsent: createUnsent(memoryVault()) });
  later.resume();
  await vi.waitFor(() => expect(cardOf(later)).toMatchObject({ callId, settlement }), wait);
  later.pause();
});

test('stop ends a turn that waits for you', async () => {
  const chat = createChat({ client, sessionId: null, unsent: createUnsent(memoryVault()) });
  chat.resume();
  await chat.send(call('write_file', { path: 'never.txt', content: 'x' }));
  await vi.waitFor(() => expect(callsOf(chat.store.get().transcript)[0]?.state).toBe('needs_approval'), wait);
  await chat.stop();
  await vi.waitFor(() => expect(chat.store.get()).toMatchObject({ stopping: false, transcript: { turnId: null } }), wait);
  chat.pause();
  expect(lines(chat).slice(1)).toEqual(['Write never.txt: cancelled', 'Stopped']);
  expect(existsSync(join(home, 'workspace', 'never.txt'))).toBe(false);
});

test('routines list, pause and run', async () => {
  const made = await fetch(`${client.url}/v1/routines`, {
    method: 'POST',
    headers: { authorization: `Bearer ${readFileSync(join(home, 'token'), 'utf8').trim()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ title: 'Morning', prompt: 'hello', schedule: { kind: 'interval', everySeconds: 3600 } }),
  });
  expect(made.status).toBe(201);
  const [routine] = await client.routines();
  expect(routine).toMatchObject({ title: 'Morning', paused: false });
  expect(await client.pauseRoutine(routine!.id, true)).toMatchObject({ paused: true, nextRunAt: null });
  const run = await client.runRoutine(routine!.id);
  await vi.waitFor(async () => expect(await client.runs(routine!.id)).toMatchObject([{ id: run.id, trigger: 'manual', outcome: 'completed' }]), wait);
});

test('memories list and delete, and adding one works', async () => {
  const chat = createChat({ client, sessionId: null, unsent: createUnsent(memoryVault()) });
  chat.resume();
  await chat.send(call('remember', { fact: 'likes tea' }));
  await vi.waitFor(() => expect(callsOf(chat.store.get().transcript)[0]?.state).toBe('needs_approval'), wait);
  await chat.decide(callsOf(chat.store.get().transcript)[0]!.id, 'approve');
  await vi.waitFor(async () => expect((await client.memories()).map(({ text }) => text)).toContain('likes tea'), wait);
  chat.pause();
  for (const text of ['drinks coffee too', 'prefers café au lait', '好きな色は青']) {
    const { id } = await client.addMemory(text);
    expect(await client.memories()).toContainEqual(expect.objectContaining({ id, text }));
  }
  for (const { id } of await client.memories()) await client.removeMemory(id);
  expect(await client.memories()).toEqual([]);
});

test('editing a memory replaces it, and an edit the daemon counts as the same memory keeps it', async () => {
  const tea = await client.addMemory('likes tea', { category: 'user_profile' });
  const kindOnly = await editMemory(client, tea, { ...memoryDraftOf(tea), category: 'behavior' });
  expect(kindOnly).toMatchObject({ kind: 'same', isWordingKept: false, memory: { id: tea.id, category: 'behavior' } });
  const recased = await editMemory(client, kindOnly.memory, { ...memoryDraftOf(kindOnly.memory), text: 'Likes tea.' });
  expect(recased).toMatchObject({ kind: 'same', isWordingKept: true, memory: { id: tea.id, text: 'likes tea' } });
  const reworded = await editMemory(client, recased.memory, { text: 'likes green tea', subject: 'drinks', category: 'user_profile' });
  expect(reworded.kind).toBe('replaced');
  expect(await client.memories()).toEqual([expect.objectContaining({ id: reworded.memory.id, text: 'likes green tea', subject: 'drinks', category: 'user_profile' })]);
  await client.removeMemory(reworded.memory.id);
});

test('a skill is created, read, changed and deleted, and the daemon explains a bad one', async () => {
  const draft = { name: 'Weekly report', description: 'For Friday', instructions: '# Steps\n\nList what shipped.', folder: null };
  const made = await saveDraft(client, draft, null);
  expect(made).toMatchObject({ slug: 'weekly-report', name: 'Weekly report', files: [] });
  await expect(saveDraft(client, draft, null)).rejects.toMatchObject({ problem: 'rejected', message: 'there is already a skill named weekly-report' });
  await expect(saveDraft(client, { ...draft, folder: 'Not A Folder' }, null)).rejects.toMatchObject({ problem: 'rejected', message: expect.stringContaining('lowercase letters and digits') });
  await expect(saveDraft(client, { ...draft, instructions: 'x'.repeat(30_000) }, made)).rejects.toMatchObject({ problem: 'rejected', message: expect.stringContaining('too large') });

  await saveDraft(client, { ...draftOf(made), description: 'For Monday' }, made);
  const { skills, broken } = await client.skills();
  expect(skills).toEqual([{ slug: 'weekly-report', name: 'Weekly report', description: 'For Monday' }]);
  expect(broken).toEqual([]);
  expect(findSkills(skills, 'shipped', await readInstructions(client.skill, skills))).toEqual(skills);

  await client.removeSkill('weekly-report');
  expect(await client.skills()).toEqual({ skills: [], broken: [] });
  await expect(client.skill('weekly-report')).rejects.toMatchObject({ problem: 'rejected', message: 'there is no such skill' });
});

test('workspace files list, preview, download and delete', async () => {
  const folder = join(home, 'workspace', 'library test');
  const photo = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==', 'base64');
  const large = nodeRandomBytes(3_000_000);
  mkdirSync(folder, { recursive: true });
  writeFileSync(join(folder, 'notes 100%.md'), '# Notes');
  writeFileSync(join(folder, 'dot.png'), photo);
  writeFileSync(join(folder, 'large.bin'), large);
  symlinkSync(join(home, 'token'), join(folder, 'token.txt'));

  const listed = async () => (await client.library()).files.map(({ path }) => path).filter((path) => path.startsWith('library test/')).sort();
  expect(await listed()).toEqual(['library test/dot.png', 'library test/large.bin', 'library test/notes 100%.md']);
  expect(await client.previewFile('library test/notes 100%.md')).toMatchObject({ file: { type: 'text/markdown', size: 7 }, preview: { kind: 'text', text: '# Notes', truncated: false } });
  expect(await client.previewFile('library test/dot.png')).toMatchObject({ file: { type: 'image/png' }, preview: { kind: 'image', data: photo.toString('base64') } });
  expect(await client.previewFile('library test/large.bin')).toMatchObject({ preview: { kind: 'none', reason: 'not_supported' } });

  const chunks: Uint8Array[] = [];
  for await (const chunk of client.fileContent('library test/large.bin')) chunks.push(chunk);
  expect(Buffer.concat(chunks).equals(large)).toBe(true);

  await client.removeFile('library test/large.bin');
  expect(existsSync(join(folder, 'large.bin'))).toBe(false);
  expect(await listed()).toEqual(['library test/dot.png', 'library test/notes 100%.md']);
  for (const path of ['../token', 'library test/token.txt']) await expect(client.removeFile(path)).rejects.toMatchObject({ problem: 'rejected' });
  expect(existsSync(join(home, 'token'))).toBe(true);
});

test('every chat is backed up and can be imported, and a chat exports as a page', async () => {
  const chat = createChat({ client, sessionId: null, unsent: createUnsent(memoryVault()) });
  chat.resume();
  await chat.send('hello <script>alert(1)</script>');
  await vi.waitFor(() => expect(chat.store.get()).toMatchObject({ phase: 'ready', transcript: { turnId: null } }), wait);
  chat.pause();
  const sessions = await client.sessions();
  const conversations = await readConversations(client, sessions, () => {});
  const { text } = backupFile(conversations, new Date());
  const result = await readImport({ size: text.length, text: async () => text });
  if (!result.ok) throw new Error(result.reason);
  expect(result.conversations.map(({ bot }) => bot.id)).toEqual(sessions.map(({ id }) => id));
  const mine = conversations.find(({ bot }) => bot.id === chat.store.get().sessionId)!;
  expect(countMessages(mine.items)).toBeGreaterThanOrEqual(2);
  expect(previewImport(result.conversations, result.conversations).some(({ state }) => state === 'new')).toBe(false);
  expect(htmlFile(mine, new Date()).text).not.toContain('<script>alert');
});

test('a wrong token is caught before it is sent', async () => {
  const stranger = new DaemonClient({ url: client.url, token: 'wrong', fetch: (url, init) => fetch(url, init), randomBytes });
  await expect(stranger.health()).rejects.toMatchObject({ problem: 'unproven', message: expect.stringContaining('does not match') });
});

test('the Vault saves, edits, imports, backs up and restores without showing a secret', async () => {
  const vault = vaultCalls(client);
  const login = { ...newDraft('login'), values: { title: 'GitHub', url: 'https://github.com', username: 'ana', password: 'Dummy-Pa55!word', totp: 'GEZDGNBVGY3TQOJQ' } };
  const card = { ...newDraft('card'), values: { cardholder: 'Ana Example', number: '4242 4242 4242 4242', expiry: '08/29' } };
  await vault.add(bodyOf(login, true));
  await vault.add(bodyOf(card, true));
  await vault.add(bodyOf({ ...newDraft('contact'), values: { fullName: 'Ana Example', 'shipping.city': 'Springfield' } }, true));
  const saved = (await vault.list()).entries.find(({ category }) => category === 'login')!;
  await vault.change(saved.id, bodyOf({ ...vaultDraftOf(saved), values: { ...vaultDraftOf(saved).values, title: 'Work' } }, false));
  expect(await vault.code(saved.id)).toMatchObject({ code: expect.stringMatching(/^\d{6}$/), period: 30 });

  const text = 'OPENAI_API_KEY=sk-dummy-1234567890\nEMPTY=\n';
  const { source, rows } = await vault.preview(text);
  expect([source, rows.map(({ status }) => status)]).toEqual(['env', ['new', 'skipped']]);
  expect(await vault.import(text, [0], [])).toEqual({ added: 1, updated: 0, unchanged: 0 });

  const { entries, presets } = await vault.list();
  expect(entries.map(({ title }) => title).sort()).toEqual(['Ana Example', 'OPENAI_API_KEY', 'Visa ending in 4242', 'Work']);
  expect(presets.map(({ id }) => id)).toContain('github');
  const bundle = await vault.backup('a long passphrase');
  await expect(vault.restore(bundle, 'the wrong one')).rejects.toMatchObject({ problem: 'rejected', message: expect.stringContaining('passphrase does not open') });
  expect(await vault.restore(bundle, 'a long passphrase')).toEqual({ added: 0, updated: 0, unchanged: 4 });
  expect(JSON.stringify([entries, rows, bundle])).not.toMatch(/Dummy-Pa55|GEZDGNBV|42424242|sk-dummy/);
  for (const { id } of entries) await vault.remove(id);
  expect((await vault.list()).entries).toEqual([]);
});

test('a routine is created, edited and deleted', async () => {
  const made = await client.createRoutine({ title: 'Report', prompt: 'write it', schedule: { kind: 'cron', expression: '0 9 * * 1-5', timezone: 'America/Chicago' } });
  expect(made).toMatchObject({ title: 'Report', paused: false, schedule: { expression: '0 9 * * 1-5', timezone: 'America/Chicago' } });
  const renamed = await client.updateRoutine(made.id, { title: 'Weekly report', baseUpdatedAt: made.updatedAt });
  expect(renamed).toEqual({ ...made, title: 'Weekly report', updatedAt: expect.any(String) });
  expect(Date.parse(renamed.updatedAt ?? '')).toBeGreaterThan(Date.parse(made.updatedAt ?? ''));
  expect(await client.updateRoutine(made.id, { schedule: { kind: 'interval', everySeconds: 7_200 } })).toMatchObject({ title: 'Weekly report', schedule: { kind: 'interval', everySeconds: 7_200 } });
  await client.removeRoutine(made.id);
  expect((await client.routines()).map(({ id }) => id)).not.toContain(made.id);
});

test('a Vault form saves through the relay, and the chat shows only its name', async () => {
  /* The encrypted file is in use before agentd looks for a keyring, so the test never writes to a real one. */
  const { EncryptedFileKeychain } = (await import(new URL('../../../../dist/keychain.js', import.meta.url).href)) as { EncryptedFileKeychain: new (home: string) => { set(name: string, value: string): Promise<void>; get(name: string): Promise<string | null> } };
  const keychain = new EncryptedFileKeychain(home);
  await keychain.set('test', 'marker');
  const secret = 'sk-dummy-0123456789';
  const chat = createChat({ client, sessionId: null, unsent: createUnsent(memoryVault()) });
  chat.resume();
  await chat.send(call('request_secret_form', { name: 'PHONE_KEY', title: 'Example key', fields: [{ name: 'key', label: 'API key' }] }));
  await vi.waitFor(() => expect(callsOf(chat.store.get().transcript)[0]?.state).toBe('needs_approval'), wait);
  const { id, vaultRequest } = callsOf(chat.store.get().transcript)[0]!;
  const sessionId = chat.store.get().sessionId!;
  expect(vaultRequest).toMatchObject({ sessionId, form: { name: 'PHONE_KEY' } });
  await expect(client.answerVaultForm(sessionId, id, { key: 'short' })).rejects.toThrow('at least 8 characters');
  await client.answerVaultForm(sessionId, id, { key: secret });
  await vi.waitFor(() => expect(chat.store.get()).toMatchObject({ transcript: { turnId: null } }), wait);
  chat.pause();
  expect(lines(chat)[1]).toBe('Example key: ok');
  expect(JSON.stringify(chat.store.get())).not.toContain(secret);
  expect(await keychain.get('vault:PHONE_KEY')).toBeNull();
  const vault = vaultCalls(client);
  const entry = (await vault.list()).entries.find(({ title }) => title === 'PHONE_KEY')!;
  expect(entry).toBeDefined();
  expect(JSON.stringify(entry)).not.toContain(secret);
  const bundle = await vault.backup('a long passphrase');
  await vault.remove(entry.id);
  expect(await vault.restore(bundle, 'a long passphrase')).toMatchObject({ added: 1 });
  expect((await vault.list()).entries).toContainEqual(entry);
});

test('a Page is opened, edited in place, exported and shared through the relay', async () => {
  const chat = createChat({ client, sessionId: null, unsent: createUnsent(memoryVault()) });
  chat.resume();
  const calls = () => callsOf(chat.store.get().transcript);
  const run = async (tool: string, input: unknown) => {
    const before = calls().length;
    await chat.send(call(tool, input));
    return vi.waitFor(() => {
      const last = calls()[before];
      expect([last?.state, chat.store.get().transcript.turnId]).toEqual(['ok', null]);
      return last && writtenPage(last)?.page;
    }, wait);
  };
  const made = await run('write_page', { title: 'Plan', content: 'Buy **tea**' });
  const id = made?.id ?? '';
  expect(await run('edit_page', { id, content: 'Buy **milk**' })).toEqual({ ...made, version: 2 });
  chat.pause();

  const newest = await client.page(id, null, 'dark');
  expect(newest).toMatchObject({ version: 2, latest: 2, share: null });
  expect(newest.html).toContain('<strong>milk</strong>');
  expect((await client.page(id, 1, 'light')).html).toContain('<strong>tea</strong>');
  expect((await client.exportPage(id, 2, 'markdown')).text).toBe('Buy **milk**');

  const link = shareLink(client.url, await client.sharePage(id, true)) ?? '';
  const shared = await fetch(link);
  expect(shared.headers.get('content-security-policy')).toContain("default-src 'none'");
  expect(await shared.text()).toContain('<strong>milk</strong>');
  expect(await client.sharePage(id, false)).toBeNull();
  expect((await fetch(link)).status).toBe(404);
});

test('one phone chat accepts a third message with two unanswered approvals and replays in completion order', async () => {
  const { id } = await client.createSession('Parallel phone requests');
  const chat = createChat({ client, sessionId: id, unsent: createUnsent(memoryVault()) });
  chat.resume();
  try {
    const transcript = () => chat.store.get().transcript;
    const request = (path: string) => call('write_file', { path, content: 'test' });
    const first = request('phone-a');
    const second = request('phone-b');
    const requests = [first, second];
    await Promise.all(requests.map(text => chat.send(text)));
    await vi.waitFor(() => expect(callsOf(transcript()).filter(c => c.state === 'needs_approval')).toHaveLength(2), wait);
    const quick = 'Quick question';
    await chat.send(quick);
    const turnFor = (text: string) => {
      const entry = transcript().entries.find(e => e.kind === 'user' && e.text === text);
      if (entry?.kind !== 'user') throw new Error(`Missing request: ${text}`);
      return entry.turnId;
    };
    await vi.waitFor(() => expect(transcript().outcomes.get(turnFor(quick))).toBe('completed'), wait);
    expect(lines(chat)).toContain('ok');
    expect(transcript().active).toHaveLength(2);
    const callFor = (text: string) => callsOf(transcript()).find(c => c.turnId === turnFor(text))!;
    await chat.decide(callFor(second).id, 'deny');
    await vi.waitFor(() => expect(transcript().active).toHaveLength(1), wait);
    await chat.decide(callFor(first).id, 'approve');
    await vi.waitFor(() => expect(transcript().turnId).toBeNull(), wait);
    expect(requests.map(text => callFor(text).state)).toEqual(['ok', 'denied']);
    const restored = await client.events(id, 0);
    const started = restored.filter(e => e.kind === 'turn_started');
    expect(started).toHaveLength(3);
    const ids = new Map(started.map(e => [e.text, e.turnId]));
    for (const text of [...requests, quick]) expect(ids.get(text)).toBe(turnFor(text));
    expect(restored.filter(e => e.kind === 'turn_ended').map(e => e.turnId)).toEqual([ids.get(quick), ids.get(second), ids.get(first)]);
  } finally {
    chat.pause();
  }
});
