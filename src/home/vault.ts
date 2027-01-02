import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { addRoutes, HttpError, ok } from '../http.js';
import type { Logger } from '../logger.js';
import { Secrets } from '../secrets.js';
import { BundleText, keyFrom, openBackup, Passphrase, sealBackup } from '../vault/backup.js';
import { Draft } from '../vault/entries.js';
import { ImportText } from '../vault/imports.js';
import { VaultProblem } from '../vault/problem.js';
import { presetList } from '../vault/providers.js';
import { VaultStore } from '../vault/vault-store.js';

const session = z.uuid();
const id = z.uuid();
const rows = z.array(z.int().nonnegative()).max(100_000);
const Action = z.discriminatedUnion('action', [
  z.strictObject({ action: z.literal('status') }),
  z.strictObject({ action: z.literal('unlock'), passphrase: Passphrase }),
  z.strictObject({ action: z.literal('lock'), session }),
  z.strictObject({ action: z.literal('list'), session }),
  z.strictObject({ action: z.literal('add'), session, entry: Draft }),
  z.strictObject({ action: z.literal('update'), session, id, change: z.unknown() }),
  z.strictObject({ action: z.literal('remove'), session, id }),
  z.strictObject({ action: z.literal('test'), session, id }),
  z.strictObject({ action: z.literal('code'), session, id }),
  z.strictObject({ action: z.literal('preview'), session, text: ImportText }),
  z.strictObject({ action: z.literal('import'), session, text: ImportText, rows, replace: rows }),
  z.strictObject({ action: z.literal('backup'), session, passphrase: Passphrase }),
  z.strictObject({ action: z.literal('restore'), session, bundle: BundleText, passphrase: Passphrase }),
]);

type Open = { device: string; session: string; key: Buffer; store: VaultStore; expires: number };
const locked = () => new HttpError(403, 'Home Vault is locked. Unlock it with your Vault passphrase.');
const lifetime = 15 * 60_000;

// The Bot-facing Secrets instance never attaches this store. Only a signed-in device
// with a second, short-lived grant can choose a fixed credential-consuming operation.
export function addHomeVault(server: Parameters<typeof addRoutes>[0], deps: { home: string; accountId: string; logger: Logger; fetch: typeof fetch | undefined }) {
  const home = join(deps.home, 'home-vault', deps.accountId);
  const saltFile = join(home, 'salt');
  const initialized = () => existsSync(join(home, 'vault.enc'));
  let open: Open | undefined;
  let busy = false;
  let attempts: number[] = [];
  let timer: NodeJS.Timeout | undefined;
  const lock = () => {
    clearTimeout(timer);
    open?.key.fill(0);
    open = undefined;
  };
  server.once('close', lock);

  async function unlock(passphrase: string, device: string) {
    const now = Date.now();
    attempts = attempts.filter((at) => at > now - 60_000);
    if (attempts.length >= 6) throw new HttpError(429, 'Too many Vault attempts. Try again in a minute.');
    attempts.push(now);
    mkdirSync(home, { recursive: true, mode: 0o700 });
    if (!existsSync(saltFile) && !initialized()) writeFileSync(saltFile, randomBytes(16), { mode: 0o600, flag: 'wx', flush: true });
    const salt = readFileSync(saltFile);
    if (salt.length !== 16) throw locked();
    const key = await keyFrom(passphrase, salt);
    const store = new VaultStore({ home, sessionKey: key, secrets: new Secrets({}), logger: deps.logger, fetch: deps.fetch, isUnfinished: () => false });
    try {
      if (initialized()) await store.ready();
      else await store.restore([]);
    } catch {
      key.fill(0);
      throw locked();
    }
    lock();
    attempts = [];
    open = { device, session: randomUUID(), store, key, expires: Date.now() + lifetime };
    timer = setTimeout(lock, lifetime);
    timer.unref();
    return { session: open.session };
  }

  async function perform(input: z.infer<typeof Action>, device: string) {
    if (input.action === 'status') return { initialized: initialized() };
    if (input.action === 'unlock') return unlock(input.passphrase, device);
    if (!open || open.device !== device || open.expires <= Date.now() || input.session !== open.session) throw locked();
    const { store } = open;
    switch (input.action) {
      case 'lock': lock(); return {};
      case 'list': return { entries: await store.list(), presets: presetList };
      case 'add': return { id: (await store.add(input.entry)).id };
      case 'update': await store.update(input.id, input.change); return {};
      case 'remove': await store.remove(input.id); return {};
      case 'test': return store.test(input.id);
      case 'code': return store.code(input.id);
      case 'preview': {
        const preview = await store.previewImport(input.text);
        return { source: preview.source, rows: preview.rows.map(({ index, title, detail, status, note, isSuggested }) => ({ index, title, detail, status, note, isSuggested })) };
      }
      case 'import': return store.import(input.text, input.rows, input.replace);
      case 'backup': return { bundle: await sealBackup(await store.entries(), input.passphrase) };
      case 'restore': {
        const entries = await openBackup(input.bundle, input.passphrase);
        if (!open || open.session !== input.session) throw locked();
        if (entries.some(({ fields }) => fields.category === 'form')) throw new HttpError(400, 'Restore Bot forms in the local Vault.');
        return store.restore(entries);
      }
    }
  }

  addRoutes(server, [['POST', '/v1/home/vault', async (request) => {
    if (!request.viaHome) throw new HttpError(403, 'Sign in to Home to open its Vault.');
    const { input, client } = await request.body(z.strictObject({ client: z.uuid(), input: Action }), 80_000_000);
    const exclusive = input.action !== 'list' && input.action !== 'lock' && input.action !== 'status';
    if (exclusive && busy) throw new HttpError(409, 'Another Vault operation is in progress. Try again shortly.');
    if (exclusive) busy = true;
    try {
      const result = await perform(input, request.homeDevice + '/' + client);
      if (input.action !== 'list' && input.action !== 'status') deps.logger.info('Home Vault operation', { kind: input.action });
      return ok(result);
    } catch (error) {
      if (error instanceof VaultProblem) throw new HttpError({ missing: 404, conflict: 409, invalid: 400, locked: 403 }[error.kind], error.message);
      throw error;
    } finally {
      if (exclusive) busy = false;
    }
  }]]);
}
