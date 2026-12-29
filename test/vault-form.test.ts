import fs, { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it, vi } from 'vitest';
import type { ApiClient } from '../src/client.js';
import { savedFrom, VAULT_FORM_TOOL, VaultForm } from '../src/cards/vault-form/form.js';
import type { AgentEvent } from '../src/events.js';
import { FakeProvider } from '../src/fake.js';
import { EncryptedFileKeychain } from '../src/keychain.js';
import type { ModelReply, ModelRequest } from '../src/provider.js';
import { Entry } from '../src/vault/entries.js';
import { Sealed, unseal } from '../src/vault/seal.js';
import { call, makeHome, Session, shell, spawnDaemon, startInProcess, type Home } from './helpers.js';

const PASSWORD = 'dummy"p4ss/word+1';
const API_KEY = 'sk-dummy-0123456789';
const LOGIN = {
  name: 'SITE_LOGIN',
  title: 'Sign in to example.com',
  fields: [{ name: 'username', label: 'Username or email', kind: 'username' }, { name: 'password', label: 'Password' }, { name: 'url', label: 'Address', kind: 'url', optional: true }],
};
const KEY = { name: 'EXAMPLE_KEY', title: 'Example API key', fields: [{ name: 'api_key', label: 'API key' }] };

const forms = (secret: string) => [secret, JSON.stringify(secret).slice(1, -1), encodeURIComponent(secret), Buffer.from(secret).toString('hex'), Buffer.from(secret).toString('base64').replace(/=+$/, '')];
const leaks = (text: string, secret: string) => forms(secret).filter((form) => text.includes(form));

/** Every file that the daemon wrote, except the workspace, where a tool may write a secret on purpose. */
function filesOf(home: Home): Map<string, string> {
  const read = (folder: string): [string, string][] =>
    readdirSync(folder).flatMap((name) => {
      const path = join(folder, name);
      if (path === home.workspace) return [];
      return statSync(path).isDirectory() ? read(path) : [[path.slice(home.path.length + 1).replaceAll('\\', '/'), readFileSync(path, 'latin1')]];
    });
  return new Map(read(home.path));
}

/** Uses the encrypted file even on a computer with a Secret Service, so that no test writes to a real keyring. */
async function homeWithKeychain(config: Record<string, unknown> = {}, secrets: Record<string, string> = {}) {
  const home = makeHome(config, secrets);
  const keychain = new EncryptedFileKeychain(home.path);
  await keychain.set('test', 'marker');
  const saved = async (name: string) => {
    const path = join(home.path, 'vault.enc');
    if (!existsSync(path)) return null;
    const key = await keychain.get('vault-key');
    if (!key) throw new Error('Missing Vault key');
    const file = JSON.parse(readFileSync(path, 'utf8')) as { sealed: unknown };
    const contents = JSON.parse(unseal(Buffer.from(key, 'base64'), Sealed.parse(file.sealed), 'orbit-vault-v1')) as { entries: unknown };
    const fields = Entry.array().parse(contents.entries).find((entry) => entry.handle === name)?.fields;
    return fields?.category === 'form' ? fields.fields.map(({ name: field, value }) => [field, value]) : null;
  };
  return { home, saved };
}

async function ask(api: ApiClient, ...calls: string[]) {
  const session = await Session.create(api);
  const view = await session.send(calls.join('\n'));
  const callId = view.approvals[0]?.callId ?? '';
  const path = `/v1/sessions/${session.id}/vault-forms/${callId}`;
  return {
    session,
    view,
    callId,
    submit: (values: unknown) => api.call<{ result: string }>('POST', path, { values }),
    dismiss: () => api.call<{ result: string }>('POST', `${path}/dismiss`, {}),
  };
}

describe.concurrent('a Vault form', () => {
  it('saves a sign-in in the encrypted Vault and tells the turn only the names', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    const { session, view, submit } = await ask(api, call(VAULT_FORM_TOOL, LOGIN));
    expect(view).toMatchObject({ status: 'waiting_approval', approvals: [{ tool: VAULT_FORM_TOOL, input: LOGIN }] });

    expect(await submit({ username: ' ada ', password: PASSWORD, url: '' })).toEqual({ result: 'saved' });
    expect(await session.settled()).toMatchObject({ status: 'idle', lastTurn: { status: 'completed' } });
    expect(await saved('SITE_LOGIN')).toEqual([['SITE_LOGIN_USERNAME', 'ada'], ['SITE_LOGIN_PASSWORD', PASSWORD]]);
    const [result] = await session.results();
    expect(result).toEqual({ status: 'ok', output: expect.stringContaining('{{secret:SITE_LOGIN_USERNAME}}, {{secret:SITE_LOGIN_PASSWORD}}') });
    expect(JSON.stringify(provider.requests.at(-1)?.messages)).toContain('The user saved SITE_LOGIN in the Vault');
  });

  it('keeps the values out of the database, the model, the API and the logs, also after a restart', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const first = await spawnDaemon(home);
    const echo = shell({ sh: 'printf %s "$KEY" > used.txt; printf "%s" "$KEY"', js: "fs.writeFileSync('used.txt', process.env.KEY); process.stdout.write(process.env.KEY);" }, { env: { KEY: '{{secret:EXAMPLE_KEY}}' } });
    const { session, submit } = await ask(first.api, call(VAULT_FORM_TOOL, KEY), echo);
    const answers = [await submit({ api_key: API_KEY }), await submit({ api_key: API_KEY })];
    await session.approveAll();
    expect(home.read('used.txt')).toBe(API_KEY);
    expect((await session.results())[1]?.output).toContain('[redacted:EXAMPLE_KEY]');
    await session.send(`recall ${API_KEY}`);

    const seenBy = async (api: ApiClient) =>
      JSON.stringify([
        answers,
        await session.view(),
        await session.events(),
        ...(await Promise.all(['/v1/sessions', '/v1/approvals', '/v1/approvals/history', '/v1/tools', '/v1/search?query=sk-dummy'].map((path) => api.call('GET', path)))),
      ]);
    const before = await seenBy(first.api);
    await first.kill('SIGTERM');

    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    const resumed = new Session(api, session.id);
    await resumed.send(shell({ sh: 'printf %s "$KEY"', js: 'process.stdout.write(process.env.KEY);' }, { env: { KEY: '{{secret:EXAMPLE_KEY}}' } }));
    await resumed.approveAll();
    expect((await resumed.results()).at(-1)).toMatchObject({ status: 'ok', output: expect.stringContaining('[redacted:EXAMPLE_KEY]') });
    expect(provider.requests.length).toBeGreaterThan(0);
    expect(JSON.stringify(provider.requests)).toContain('The user saved EXAMPLE_KEY in the Vault');

    expect(leaks(before, API_KEY)).toEqual([]);
    expect(leaks(JSON.stringify(await resumed.events()), API_KEY)).toEqual([]);
    expect(leaks(JSON.stringify(provider.requests), API_KEY)).toEqual([]);
    expect(leaks(first.log.join('\n'), API_KEY)).toEqual([]);
    const files = filesOf(home);
    expect([...files.keys()]).toEqual(expect.arrayContaining(['agentd.sqlite', 'keychain/secrets.enc', 'vault.enc']));
    expect([...files].filter(([, text]) => leaks(text, API_KEY).length > 0).map(([name]) => name)).toEqual([]);
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', API_KEY]]);
  });

  it('writes nothing when it is dismissed, and stays closed', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    const { session, submit, dismiss } = await ask(api, call(VAULT_FORM_TOOL, KEY));
    expect(await dismiss()).toEqual({ result: 'dismissed' });
    await session.settled();
    expect(await session.results()).toEqual([{ status: 'denied', output: expect.stringContaining('nothing was saved') }]);
    expect(await dismiss()).toEqual({ result: 'already_dismissed' });
    await expect(submit({ api_key: API_KEY })).rejects.toThrow(/form is closed/);
    expect(await saved('EXAMPLE_KEY')).toBeNull();
  });

  it.for([
    [API_KEY, 'another-dummy-value'],
    ['another-dummy-value', API_KEY],
  ])('saves only the winning submission when %s is submitted first', async (values, { expect }) => {
    const { home, saved } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    const { session, submit, dismiss } = await ask(api, call(VAULT_FORM_TOOL, KEY));
    const together = await Promise.all(values.map((api_key) => submit({ api_key })));
    expect(together.map(({ result }) => result).sort()).toEqual(['already_saved', 'saved']);
    const winner = values[together.findIndex(({ result }) => result === 'saved')];
    await session.settled();
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', winner]]);
    expect(await submit({ api_key: 'a-third-dummy-value' })).toEqual({ result: 'already_saved' });
    await expect(dismiss()).rejects.toThrow(/already saved/);
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', winner]]);
    expect((await session.events()).filter(({ kind }) => kind === 'approval_decided' || kind === 'tool_result')).toHaveLength(2);
  });

  it('stays saved in the chat after a restart', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const first = await startInProcess(home);
    const { session, callId, submit } = await ask(first.api, call(VAULT_FORM_TOOL, KEY));
    await submit({ api_key: API_KEY });
    await session.settled();
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    expect(await api.call('POST', `/v1/sessions/${session.id}/vault-forms/${callId}`, { values: { api_key: 'another-dummy-value' } })).toEqual({ result: 'already_saved' });
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', API_KEY]]);
  });

  it('still waits after a restart, and can be filled in then', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const first = await spawnDaemon(home);
    const { session, callId } = await ask(first.api, call(VAULT_FORM_TOOL, KEY));
    await first.kill();
    const { api } = await startInProcess(home);
    expect(await api.call('POST', `/v1/sessions/${session.id}/vault-forms/${callId}`, { values: { api_key: API_KEY } })).toEqual({ result: 'saved' });
    expect(await new Session(api, session.id).settled()).toMatchObject({ lastTurn: { status: 'completed' } });
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', API_KEY]]);
  });

  it('replaces a saved entry only when the form says so', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain({}, { STORED_KEY: 'dummy-stored-value' });
    const { api } = await startInProcess(home);
    const both = await Promise.all([ask(api, call(VAULT_FORM_TOOL, KEY)), ask(api, call(VAULT_FORM_TOOL, KEY))]);
    await both[0].submit({ api_key: API_KEY });
    await expect(both[1].submit({ api_key: 'another-dummy-value' })).rejects.toThrow(/already uses the name EXAMPLE_KEY/);
    await both[1].session.settled();
    expect(await both[1].session.results()).toEqual([{ status: 'denied', output: expect.stringContaining('the Vault already has EXAMPLE_KEY') }]);
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', API_KEY]]);

    const refused = await ask(api, call(VAULT_FORM_TOOL, KEY), call(VAULT_FORM_TOOL, { ...KEY, name: 'STORED_KEY' }));
    expect(refused.view.approvals).toEqual([]);
    expect((await refused.session.results()).map(({ output }) => output)).toEqual([expect.stringContaining('already has EXAMPLE_KEY'), expect.stringContaining('another secret already has the name STORED_KEY')]);

    const replacing = await ask(api, call(VAULT_FORM_TOOL, { ...KEY, replace: true }));
    expect(await replacing.submit({ api_key: 'another-dummy-value' })).toEqual({ result: 'saved' });
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', 'another-dummy-value']]);
  });

  it('refuses values that it cannot keep safe, without repeating them, and stays open', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const daemon = await spawnDaemon(home);
    const { submit, session } = await ask(daemon.api, call(VAULT_FORM_TOOL, LOGIN));
    const refusals: [Record<string, string>, RegExp][] = [
      [{ username: 'ada' }, /Password is empty/],
      [{ password: PASSWORD }, /Username or email is empty/],
      [{ username: 'ada', password: 'short77' }, /at least 8 characters/],
      [{ username: 'ada', password: `${PASSWORD}\nmore` }, /one line/],
      [{ username: 'ada', password: 'password' }, /too common a word/],
      [{ username: 'ada', password: 'tool_call' }, /too common a word/],
      [{ username: 'ada', password: 'run_command' }, /too common a word/],
      [{ username: 'ada', password: 'SITE_LOGIN_PASSWORD' }, /too common a word/],
      [{ username: 'ada', password: 'x'.repeat(4_001) }, /too long to save/],
      [{ username: 'ä'.repeat(1_500), password: 'ä'.repeat(1_500) }, /too long to save/],
      [{ username: 'ada', password: PASSWORD, other: PASSWORD }, /no such field/],
    ];
    for (const [values, reason] of refusals) {
      const message = await submit(values).then(() => 'saved', (error: Error) => error.message);
      expect(message).toMatch(reason);
      expect(Object.values(values).filter((value) => value.length > 6 && value !== 'password' && message.includes(value))).toEqual([]);
    }
    expect((await session.view()).status).toBe('waiting_approval');
    expect(await saved('SITE_LOGIN')).toBeNull();
    expect(await submit({ username: 'ada', password: PASSWORD })).toEqual({ result: 'saved' });
    await daemon.kill('SIGTERM');
    expect(leaks(daemon.log.join('\n'), PASSWORD)).toEqual([]);
  });

  it('gives one name to one value, also when two forms ask at the same time', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    const [one, several] = await Promise.all([
      ask(api, call(VAULT_FORM_TOOL, { ...KEY, name: 'SITE_LOGIN_PASSWORD' })),
      ask(api, call(VAULT_FORM_TOOL, LOGIN)),
    ]);
    const results = await Promise.allSettled([one.submit({ api_key: API_KEY }), several.submit({ username: 'ada', password: PASSWORD })]);
    expect(results.map(({ status }) => status).sort()).toEqual(['fulfilled', 'rejected']);
    expect([await saved('SITE_LOGIN_PASSWORD'), await saved('SITE_LOGIN')].filter((entry) => entry !== null)).toHaveLength(1);
  });

  it('stays saved when the turn stops before the call gets its turn', async ({ expect }) => {
    class Both extends FakeProvider {
      override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        const reply = await super.complete(request, signal);
        const form = { type: 'tool_use' as const, id: 'form', name: VAULT_FORM_TOOL, input: KEY };
        return reply.stopReason === 'tool_use' ? { ...reply, content: [...reply.content, form] } : reply;
      }
    }
    const { home, saved } = await homeWithKeychain();
    const { api } = await startInProcess(home, new Both());
    const session = await Session.create(api);
    expect((await session.send(call('write_file', { path: 'a.txt', content: 'a' }))).approvals).toHaveLength(2);
    const submit = () => api.call('POST', `/v1/sessions/${session.id}/vault-forms/form`, { values: { api_key: API_KEY } });
    expect(await submit()).toEqual({ result: 'saved' });
    await api.call('POST', `/v1/sessions/${session.id}/stop`, {});
    expect(await submit()).toEqual({ result: 'already_saved' });
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', API_KEY]]);
  });

  it('refuses a field that asks for a secret without masking it', async ({ expect }) => {
    const { home } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    const { session, view } = await ask(api, call(VAULT_FORM_TOOL, { ...LOGIN, fields: [...LOGIN.fields, { name: 'backup', label: 'Recovery code', kind: 'text' }] }));
    expect(view.approvals).toEqual([]);
    expect(await session.results()).toEqual([{ status: 'error', output: expect.stringContaining('must be of the kind secret') }]);
  });

  it('answers only for a form that waits', async ({ expect }) => {
    const { home } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    const { session, callId } = await ask(api, call('write_file', { path: 'a.txt', content: 'a' }));
    for (const id of [callId, 'unknown']) {
      await expect(api.call('POST', `/v1/sessions/${session.id}/vault-forms/${id}`, { values: {} })).rejects.toThrow(/no such form/);
      await expect(api.call('POST', `/v1/sessions/${session.id}/vault-forms/${id}/dismiss`, {})).rejects.toThrow(/no such form/);
    }
    expect((await session.view()).status).toBe('waiting_approval');
    expect(home.read('a.txt')).toBeNull();

    const stopped = await ask(api, call(VAULT_FORM_TOOL, KEY));
    await api.call('POST', `/v1/sessions/${stopped.session.id}/stop`, {});
    await expect(stopped.submit({ api_key: API_KEY })).rejects.toThrow(/form is closed/);
    await expect(stopped.dismiss()).rejects.toThrow(/form is closed/);
  });

  it('cannot be approved without its values, or by a rule', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    const { session, callId, submit } = await ask(api, call(VAULT_FORM_TOOL, KEY));
    await expect(session.decide(callId, 'approve')).rejects.toThrow(/Fill in its form/);
    expect((await session.view()).status).toBe('waiting_approval');
    await expect(api.call('PUT', `/v1/tools/${VAULT_FORM_TOOL}/rule`, { rule: 'allow' })).rejects.toThrow(/Always asks/);
    expect(await saved('EXAMPLE_KEY')).toBeNull();
    expect(await submit({ api_key: API_KEY })).toEqual({ result: 'saved' });
  });
});

describe('a Vault form and a keychain that is slow or fails', () => {
  it('takes the value back when the turn stops during the save', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    const { session, submit } = await ask(api, call(VAULT_FORM_TOOL, KEY));
    const set = EncryptedFileKeychain.prototype.set;
    const slow = vi.spyOn(EncryptedFileKeychain.prototype, 'set').mockImplementationOnce(async function (this: EncryptedFileKeychain, name, value) {
      await api.call('POST', `/v1/sessions/${session.id}/stop`, {});
      return set.call(this, name, value);
    });
    await expect(submit({ api_key: API_KEY })).rejects.toThrow(/closed while it was being saved/);
    slow.mockRestore();
    expect(await saved('EXAMPLE_KEY')).toBeNull();
  });

  it('stays open after a failed save, and hides the value in the error', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    const { submit } = await ask(api, call(VAULT_FORM_TOOL, KEY));
    const broken = vi.spyOn(EncryptedFileKeychain.prototype, 'set').mockRejectedValueOnce(new Error(`cannot store ${API_KEY}`));
    await expect(submit({ api_key: API_KEY })).rejects.toThrow(/503: The Vault could not save this form/);
    broken.mockRestore();
    expect(await submit({ api_key: API_KEY })).toEqual({ result: 'saved' });
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', API_KEY]]);
  });

  it.for([
    ['a new entry', KEY, null],
    ['a replaced entry', { ...KEY, replace: true }, [['EXAMPLE_KEY', 'dummy-first-value']]],
  ] as const)('takes back %s after a crash between the save and the approval', async ([, form, before], { expect }) => {
    const { home, saved } = await homeWithKeychain();
    const first = await startInProcess(home);
    if (before) await (await ask(first.api, call(VAULT_FORM_TOOL, KEY))).submit({ api_key: 'dummy-first-value' });
    const { session, callId, submit } = await ask(first.api, call(VAULT_FORM_TOOL, form));
    const rename = fs.renameSync;
    const interrupted = vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
      rename(from, to);
      throw new Error('interrupted after the write');
    });
    await expect(submit({ api_key: API_KEY })).rejects.toThrow(/503/);
    interrupted.mockRestore();
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', API_KEY]]);
    await first.daemon.stop();

    const { api } = await startInProcess(home);
    await api.call('GET', '/v1/vault');
    expect(await saved('EXAMPLE_KEY')).toEqual(before);
    expect(await api.call('POST', `/v1/sessions/${session.id}/vault-forms/${callId}/dismiss`, {})).toEqual({ result: 'dismissed' });
    expect(await saved('EXAMPLE_KEY')).toEqual(before);
  });

  it('takes the value back after a restart when the rollback write failed', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const { api, daemon } = await startInProcess(home);
    const { session, submit } = await ask(api, call(VAULT_FORM_TOOL, KEY));
    const set = EncryptedFileKeychain.prototype.set;
    vi.spyOn(EncryptedFileKeychain.prototype, 'set').mockImplementationOnce(async function (this: EncryptedFileKeychain, name, value) {
      await api.call('POST', `/v1/sessions/${session.id}/stop`, {});
      return set.call(this, name, value);
    });
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementationOnce(rename).mockImplementationOnce(() => { throw new Error('locked'); });
    await expect(submit({ api_key: API_KEY })).rejects.toThrow();
    vi.restoreAllMocks();
    await daemon.stop();
    await (await startInProcess(home)).api.call('GET', '/v1/vault');
    expect(await saved('EXAMPLE_KEY')).toBeNull();
  });

  it('keeps every replaced value out of the chat after a restart', async ({ expect }) => {
    const { home } = await homeWithKeychain();
    const { api, daemon } = await startInProcess(home);
    await (await ask(api, call(VAULT_FORM_TOOL, KEY))).submit({ api_key: 'dummy-first-value' });
    for (const value of ['dummy-second-value', API_KEY]) await (await ask(api, call(VAULT_FORM_TOOL, { ...KEY, replace: true }))).submit({ api_key: value });
    mkdirSync(home.workspace, { recursive: true });
    writeFileSync(home.file('old.txt'), 'dummy-first-value');
    await daemon.stop();
    const later = await Session.create((await startInProcess(home)).api);
    await later.send(call('read_file', { path: 'old.txt' }));
    expect((await later.results())[0]?.output).toBe('[redacted:EXAMPLE_KEY]');
  });

  it('migrates a keychain form and its older redactions into the encrypted Vault', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const keychain = new EncryptedFileKeychain(home.path);
    const legacy = (value: string) => savedFrom(VaultForm.parse(KEY), { api_key: value }, { sessionId: 'legacy', callId: 'legacy' }, []);
    await keychain.set('vault:EXAMPLE_KEY', JSON.stringify({ ...legacy(API_KEY), replaced: legacy('dummy-previous-value') }));
    await keychain.set('vault-old:earlier', JSON.stringify(legacy('dummy-earliest-value')));
    writeFileSync(join(home.path, 'vault-in-use'), '');
    const first = await startInProcess(home);
    await first.api.call('GET', '/v1/vault');
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', API_KEY]]);
    expect(await keychain.get('vault:EXAMPLE_KEY')).toBeNull();
    expect(await keychain.get('vault-old:earlier')).toBeNull();
    await first.daemon.stop();
    const { api } = await startInProcess(home);
    const session = await Session.create(api);
    await session.send(`${API_KEY} dummy-previous-value dummy-earliest-value`);
    expect(JSON.stringify(await session.events())).not.toMatch(/sk-dummy|dummy-previous|dummy-earliest/);
  });

  it('retries an interrupted keychain migration without duplicating a form', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const keychain = new EncryptedFileKeychain(home.path);
    const entry = savedFrom(VaultForm.parse(KEY), { api_key: API_KEY }, { sessionId: 'legacy', callId: 'legacy' }, []);
    await keychain.set('vault:EXAMPLE_KEY', JSON.stringify(entry));
    writeFileSync(join(home.path, 'vault-in-use'), '');
    const locked = vi.spyOn(EncryptedFileKeychain.prototype, 'delete').mockRejectedValue(new Error('locked'));
    const { api } = await startInProcess(home);
    await expect(api.call('GET', '/v1/vault')).rejects.toThrow('503');
    locked.mockRestore();
    expect(await keychain.get('vault:EXAMPLE_KEY')).not.toBeNull();
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', API_KEY]]);
    expect(await api.call('GET', '/v1/vault')).toMatchObject({ entries: [{ title: 'EXAMPLE_KEY' }] });
    expect(await keychain.get('vault:EXAMPLE_KEY')).toBeNull();
  });

  it('runs no turn while the keyring is locked, and still starts at once', async ({ expect }) => {
    const { home } = await homeWithKeychain();
    const first = await startInProcess(home);
    const earlier = await ask(first.api, call(VAULT_FORM_TOOL, KEY));
    await earlier.submit({ api_key: API_KEY });
    await earlier.session.settled();
    mkdirSync(home.workspace, { recursive: true });
    writeFileSync(home.file('env.txt'), API_KEY);
    await first.daemon.stop();

    const locked = vi.spyOn(EncryptedFileKeychain.prototype, 'get').mockRejectedValue(new Error('it is locked'));
    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    const session = new Session(api, earlier.session.id);
    const read = call('read_file', { path: 'env.txt' });
    await expect(session.send(`${API_KEY} ${read}`)).rejects.toThrow(/503: .*Unlock it and try again/);
    await expect(Session.create(api)).rejects.toThrow(/503/);
    await expect(api.call('POST', '/v1/rooms', { title: API_KEY, members: [] })).rejects.toThrow(/503/);
    await expect(api.call('POST', '/v1/rooms/example/messages', { text: API_KEY })).rejects.toThrow(/503/);
    await expect(api.call('POST', `/v1/sessions/${session.id}/question-cards/example`, {})).rejects.toThrow(/503/);
    await expect(api.call('PATCH', '/v1/draft-cards/example', { changes: { body: API_KEY } })).rejects.toThrow(/503/);
    expect(JSON.stringify(await session.events())).not.toContain('env.txt');
    expect(provider.requests).toEqual([]);
    locked.mockRestore();
    expect((await session.send(read)).lastTurn).toMatchObject({ status: 'completed' });
    expect((await session.results()).at(-1)?.output).toBe('[redacted:EXAMPLE_KEY]');
  });

  it('hides a value that an open turn already holds when the keyring opens late', async ({ expect }) => {
    const { home } = await homeWithKeychain();
    class Stalls extends FakeProvider {
      override async complete(request: ModelRequest, signal: AbortSignal): Promise<ModelReply> {
        if (JSON.stringify(request.messages).includes('my key is')) await new Promise((_, reject) => signal.addEventListener('abort', reject));
        return super.complete(request, signal);
      }
    }
    const first = await startInProcess(home, new Stalls());
    const open = await Session.create(first.api);
    await open.post(`my key is ${API_KEY}`);
    await (await ask(first.api, call(VAULT_FORM_TOOL, KEY))).submit({ api_key: API_KEY });
    await first.daemon.stop();

    let unlock = () => {};
    const unlocked = new Promise<void>((resolve) => (unlock = resolve));
    const get = EncryptedFileKeychain.prototype.get;
    vi.spyOn(EncryptedFileKeychain.prototype, 'get').mockImplementationOnce(async function (this: EncryptedFileKeychain, name) {
      await unlocked;
      return get.call(this, name);
    });
    const provider = new FakeProvider();
    const { api } = await startInProcess(home, provider);
    const session = new Session(api, open.id);
    expect((await session.view()).status).toBe('running');
    unlock();
    expect((await session.settled()).lastTurn).toMatchObject({ status: 'completed' });
    expect(provider.requests.length).toBeGreaterThan(0);
    expect(leaks(JSON.stringify(provider.requests), API_KEY)).toEqual([]);
    vi.restoreAllMocks();
  });

  it('asks for the keyring only when the Vault has an entry', async ({ expect }) => {
    const { home } = await homeWithKeychain();
    const get = vi.spyOn(EncryptedFileKeychain.prototype, 'get');
    const { api } = await startInProcess(home);
    await (await Session.create(api)).send('hello');
    expect(get).not.toHaveBeenCalled();
    get.mockRestore();
  });

  it('recovers a replacement after a failed write before accepting another form', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    await (await ask(api, call(VAULT_FORM_TOOL, KEY))).submit({ api_key: 'dummy-first-value' });
    const { submit, dismiss } = await ask(api, call(VAULT_FORM_TOOL, { ...KEY, replace: true }));
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
      rename(from, to);
      throw new Error('the disk is full');
    });
    await expect(submit({ api_key: API_KEY })).rejects.toThrow(/503/);
    expect(await dismiss()).toEqual({ result: 'dismissed' });
    expect(await saved('EXAMPLE_KEY')).toEqual([['EXAMPLE_KEY', 'dummy-first-value']]);
    expect((await ask(api, call(VAULT_FORM_TOOL, KEY))).view.approvals).toEqual([]);
    vi.restoreAllMocks();
  });

  it('does not dismiss a form until the interrupted write is rolled back', async ({ expect }) => {
    const { home, saved } = await homeWithKeychain();
    const { api } = await startInProcess(home);
    const { submit, dismiss } = await ask(api, call(VAULT_FORM_TOOL, KEY));
    const rename = fs.renameSync;
    vi.spyOn(fs, 'renameSync').mockImplementationOnce((from, to) => {
      rename(from, to);
      throw new Error('the disk is full');
    });
    vi.mocked(fs.renameSync).mockImplementationOnce(() => { throw new Error('locked'); });
    await expect(submit({ api_key: API_KEY })).rejects.toThrow(/503/);
    await expect(dismiss()).rejects.toThrow(/503/);
    expect(await dismiss()).toEqual({ result: 'dismissed' });
    expect(await saved('EXAMPLE_KEY')).toBeNull();
    vi.restoreAllMocks();
  });
});

it('refuses every word that saved events are built from', async ({ expect }) => {
  const { home } = await homeWithKeychain();
  const { api } = await startInProcess(home);
  const session = await Session.create(api);
  await session.post(`${call('write_file', { path: 'a.txt', content: 'a' })}\n${call('read_file', { path: 'missing.txt' })}`);
  await session.approveAll();
  await session.send(call('write_file', { path: 'b.txt', content: 'b' }));
  await api.call('POST', `/v1/sessions/${session.id}/stop`, {});

  const words = new Set<string>();
  const collect = (node: unknown): void => {
    if (Array.isArray(node)) return node.forEach(collect);
    if (node === null || typeof node !== 'object') return;
    for (const [key, value] of Object.entries(node)) {
      words.add(key);
      if (['kind', 'type', 'status', 'access', 'decision', 'stopReason', 'name', 'tool'].includes(key) && typeof value === 'string') words.add(value);
      if (key !== 'input' && key !== 'properties') collect(value);
    }
  };
  const events: AgentEvent[] = await session.events();
  collect(events);
  const toolNames = events.flatMap((event) => (event.kind === 'segment_started' ? event.tools.map(({ name }) => name) : []));
  const long = [...words].filter((word) => word.length >= 8);
  expect(long).toEqual(expect.arrayContaining(['tool_call', 'write_file', 'inputSchema', 'needs_approval', 'cancelled']));
  const accepted = long.filter((word) => {
    try {
      return savedFrom(VaultForm.parse(KEY), { api_key: word }, { sessionId: 's', callId: 'c' }, toolNames).fields.length > 0;
    } catch {
      return false;
    }
  });
  expect(accepted).toEqual([]);
});

it('protects command names in saved events when the sandbox is unavailable', ({ expect }) => {
  for (const name of ['run_command', 'run_command_with_network']) {
    expect(() => savedFrom(VaultForm.parse(KEY), { api_key: name }, { sessionId: 's', callId: 'c' }, [])).toThrow(/too common a word/);
  }
});

it('protects the names of optional fields in events', ({ expect }) => {
  for (const value of ['userStarted', 'assisted', 'restrictedRead', 'summaryCall', 'failedCall', 'estimated', 'revision']) {
    expect(() => savedFrom(VaultForm.parse(KEY), { api_key: value }, { sessionId: 's', callId: 'c' }, [])).toThrow(/too common a word/);
  }
});

it('refuses a secret that hides in an id in another encoding', ({ expect }) => {
  const callId = `call_${Buffer.from(API_KEY).toString('hex')}`;
  expect(() => savedFrom(VaultForm.parse(KEY), { api_key: API_KEY }, { sessionId: 's', callId }, [])).toThrow(/too common a word/);
});
