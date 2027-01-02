import { z } from 'zod';
import { DaemonError, type DaemonClient } from '../api/client';
import { Code, KeyTest, Listing, LONG_MS, Preview, Saved, UNLOCK_MS, type VaultCalls } from './api';

const Done = z.unknown();
const Opened = z.object({ session: z.string() });

/** `isNew` means that no Vault exists in this Home, so the first passphrase makes one. */
export class VaultLocked extends DaemonError {
  readonly isNew: boolean;
  constructor(isNew: boolean) {
    super('rejected', 'Your Home Vault is locked. Go back to the Vault and unlock it.', 403);
    this.isNew = isNew;
  }
}

export type HomeVault = { calls: VaultCalls; unlock(passphrase: string): Promise<void>; lock(): Promise<void> };

/** The Vault of a Skydocked Home. It opens with its own passphrase for 15 minutes, and only the memory of the app holds the open session. */
export function createHomeVault({ request }: Pick<DaemonClient, 'request'>, clientId: string): HomeVault {
  let session: string | null = null;
  const send = <T>(schema: z.ZodType<T>, input: object, timeoutMs = UNLOCK_MS) => request('/v1/home/vault', schema, { method: 'POST', body: { client: clientId, input }, timeoutMs });
  const locked = async () => new VaultLocked(!(await send(z.object({ initialized: z.boolean() }), { action: 'status' })).initialized);

  const act = async <T>(action: string, schema: z.ZodType<T>, input: object = {}, timeoutMs?: number): Promise<T> => {
    const used = session;
    if (!used) throw await locked();
    try {
      return await send(schema, { action, session: used, ...input }, timeoutMs);
    } catch (error) {
      if (!(error instanceof DaemonError) || error.status !== 403) throw error;
      // An answer to an old session must not end the one that was opened after it.
      if (session === used) session = null;
      throw await locked();
    }
  };

  return {
    calls: {
      list: () => act('list', Listing),
      add: (entry) => act('add', Done, { entry }),
      change: (id, change) => act('update', Done, { id, change }),
      remove: (id) => act('remove', Done, { id }),
      test: (id) => act('test', KeyTest, { id }),
      code: (id) => act('code', Code, { id }),
      preview: (text) => act('preview', Preview, { text }, LONG_MS),
      import: (text, rows, replace) => act('import', Saved, { text, rows, replace }, LONG_MS),
      backup: async (passphrase) => (await act('backup', z.object({ bundle: z.string() }), { passphrase }, LONG_MS)).bundle,
      restore: (bundle, passphrase) => act('restore', Saved, { bundle, passphrase }, LONG_MS),
    },
    unlock: async (passphrase) => {
      try {
        ({ session } = await send(Opened, { action: 'unlock', passphrase }));
      } catch (error) {
        throw error instanceof DaemonError && error.status === 403 ? new DaemonError('rejected', 'That passphrase did not open the Vault.', 403) : error;
      }
    },
    lock: async () => {
      const open = session;
      session = null;
      if (open) await send(Done, { action: 'lock', session: open });
    },
  };
}
