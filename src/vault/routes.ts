import type { Server } from 'node:http';
import { z } from 'zod';
import { addRoutes, HttpError, ok, param, type Route } from '../http.js';
import { BundleText, openBackup, Passphrase, sealBackup } from './backup.js';
import { Draft } from './entries.js';
import { ImportText, MAX_IMPORT_CHARS } from './imports.js';
import { VaultProblem } from './problem.js';
import { presetList } from './providers.js';
import type { VaultStore } from './vault-store.js';

const MAX_IMPORT_BYTES = 4 * MAX_IMPORT_CHARS;
const MAX_BACKUP_BYTES = 80_000_000;

const Preview = z.strictObject({ text: ImportText });
const Rows = z.array(z.number().int().nonnegative()).max(100_000);
const Import = z.strictObject({ text: ImportText, rows: Rows, replace: Rows });
const Backup = z.strictObject({ passphrase: Passphrase });
const Restore = z.strictObject({ bundle: BundleText, passphrase: z.string().max(1_000) });
const STATUS: Record<VaultProblem['kind'], number> = { missing: 404, conflict: 409, invalid: 400, locked: 503 };

const routes = (vault: VaultStore): Route[] => [
  ['GET', '/v1/vault', async () => ok(vault.locked ? { locked: true, entries: [], presets: [] } : { entries: await vault.list(), presets: presetList })],
  [
    'PUT',
    '/v1/vault/lock',
    async (request) => {
      const { locked } = await request.body(z.strictObject({ locked: z.boolean() }));
      await vault.setLocked(locked);
      return ok({ locked: vault.locked });
    },
  ],
  ['POST', '/v1/vault/entries', async (request) => ok({ entry: await vault.add(await request.body(Draft)) }, 201)],
  ['PATCH', '/v1/vault/entries/:id', async (request) => ok({ entry: await vault.update(param(request, 'id'), await request.body(z.unknown())) })],
  [
    'DELETE',
    '/v1/vault/entries/:id',
    async (request) => {
      await vault.remove(param(request, 'id'));
      return ok({ removed: true });
    },
  ],
  ['POST', '/v1/vault/entries/:id/test', async (request) => ok(await vault.test(param(request, 'id')))],
  ['GET', '/v1/vault/entries/:id/code', async (request) => ok(await vault.code(param(request, 'id')))],
  [
    'POST',
    '/v1/vault/import/preview',
    async (request) => {
      const { source, rows } = await vault.previewImport((await request.body(Preview, MAX_IMPORT_BYTES)).text);
      return ok({ source, rows: rows.map(({ index, title, detail, status, note, isSuggested }) => ({ index, title, detail, status, note, isSuggested })) });
    },
  ],
  [
    'POST',
    '/v1/vault/import',
    async (request) => {
      const { text, rows, replace } = await request.body(Import, MAX_IMPORT_BYTES);
      return ok(await vault.import(text, rows, replace));
    },
  ],
  ['POST', '/v1/vault/backup', async (request) => ok({ bundle: await sealBackup(await vault.entries(), (await request.body(Backup)).passphrase) })],
  [
    'POST',
    '/v1/vault/restore',
    async (request) => {
      const { bundle, passphrase } = await request.body(Restore, MAX_BACKUP_BYTES);
      return ok(await vault.restore(await openBackup(bundle, passphrase)));
    },
  ],
];

const withStatus = ([method, path, handle]: Route): Route => [
  method,
  path,
  async (request) => {
    try {
      return await handle(request);
    } catch (error) {
      throw error instanceof VaultProblem ? new HttpError(STATUS[error.kind], error.message) : error;
    }
  },
];

export const addVaultRoutes = (server: Server, vault: VaultStore) => addRoutes(server, routes(vault).map(withStatus));
