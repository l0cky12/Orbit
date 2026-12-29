import { randomUUID } from 'node:crypto';
import type { Server } from 'node:http';
import { z } from 'zod';
import type { ChatFollowUps } from '../chat-follow-ups.js';
import type { Db } from '../db.js';
import { hasGoogleHistory } from '../google/sharing.js';
import { addRoutes, HttpError, ok } from '../http.js';
import { Account, DeviceToken, homeOrigin } from './account.js';
import { hasRoomReplies, localLinks, pack, type Storage } from './snapshot.js';

const MOVE = '/v1/home/move';
const FOLLOW_UPS = MOVE + '/follow-ups';
const ReviewedMessage = z.strictObject({
  position: z.string().regex(/^[1-9][0-9]{0,18}$/),
  revision: z.string().regex(/^[0-9a-f]{64}$/),
});
const Identity = z.object({ account: Account });
const Receipt = z.object({ operationId: z.uuid(), state: z.enum(['installed', 'cancelled']) });
const ImportCapabilities = z.object({ changeAlerts: z.boolean().optional(), restrictedRoutines: z.boolean().optional(), googleSessions: z.boolean().optional(), roomReplies: z.boolean().optional(), roomModes: z.boolean().optional() });
const credentials = { server: z.string().max(2048), token: DeviceToken, accountId: z.uuid() };
type Departure = { operationId: string; accountId: string; server: string; payload: string | null };
type Background = { settle(): Promise<void>; pause(): void; resume(): void };

export class Moves {
  readonly #db: Db;
  readonly #followUps: ChatFollowUps;
  readonly #closing = new AbortController();
  #frozen: boolean;
  #writers = 0;
  #moving: Promise<void> | null = null;

  constructor(db: Db, followUps: ChatFollowUps) {
    this.#db = db;
    this.#followUps = followUps;
    db.exec(`
      CREATE TABLE IF NOT EXISTS home_departure (
        singleton INTEGER PRIMARY KEY CHECK (singleton = 1),
        operationId TEXT NOT NULL,
        accountId TEXT NOT NULL,
        server TEXT NOT NULL,
        payload TEXT
      ) STRICT;
    `);
    this.#frozen = !!db.prepare('SELECT 1 FROM home_departure').get();
  }

  get frozen() {
    return this.#frozen;
  }

  async writing(method: string, url: string, handle: () => Promise<void>): Promise<void> {
    if (method === 'GET' || (method === 'POST' && url === MOVE)) return handle();
    if (this.#frozen) throw new HttpError(409, 'This copy is paused for Skydocked Home. Sign in to the same Home and retry the move.');
    this.#writers++;
    try {
      return await handle();
    } finally {
      this.#writers--;
    }
  }

  async close() {
    this.#closing.abort();
    await this.#moving?.catch(() => {});
  }

  addRoutes(server: Server, storage: Storage, background: Background) {
    const followUps = this.#followUps;
    const Move = localLinks(storage.profile).extend(credentials);
    addRoutes(server, [
      ['GET', FOLLOW_UPS, async (request) => {
        await request.canStoreText();
        return ok(followUps.reviewForMove());
      }],
      ['POST', FOLLOW_UPS + '/cancel', async (request) => {
        const target = await request.body(ReviewedMessage);
        await request.canStoreText();
        request.signal.throwIfAborted();
        if (!followUps.cancelForMove(target)) throw new HttpError(409, 'This queued message changed. Refresh the list to review it again.');
        return ok(followUps.reviewForMove());
      }],
      ['POST', MOVE, async (request) => {
        const { server, token, accountId, ...local } = await request.body(Move, 8 * 1024 * 1024);
        await request.canStoreText();
        if (this.#moving) throw new HttpError(409, 'A move is already in progress.');
        let origin: string;
        try {
          origin = homeOrigin(server);
        } catch {
          throw new HttpError(400, 'Enter the HTTPS address of your Skydocked Home.');
        }
        this.#moving = this.#move(origin, token, accountId, background, (transfer, supported) => pack(storage, local, transfer, supported));
        try {
          await this.#moving;
          return ok({ ok: true });
        } finally {
          this.#moving = null;
        }
      }],
    ]);
  }

  async #move(server: string, token: string, accountId: string, background: Background, prepare: (transfer: { operationId: string; accountId: string }, supported: z.infer<typeof ImportCapabilities>) => string) {
    const db = this.#db;
    const previous = db.prepare<[], Departure>('SELECT * FROM home_departure').get();
    if (previous && (previous.server !== server || previous.accountId !== accountId)) throw new HttpError(409, 'Retry the move using the same server and account.');
    const contact = async (path: string, timeout: number, body?: string) => {
      const response = await fetch(server + '/v1/home/' + path, {
        headers: { authorization: 'Bearer ' + token, 'content-type': 'application/json' },
        ...(body && { method: 'POST', body }),
        redirect: 'error',
        signal: AbortSignal.any([this.#closing.signal, AbortSignal.timeout(timeout)]),
      });
      if (!response.ok) {
        await response.body?.cancel();
        throw new HttpError(response.status, 'Skydocked Home refused the move.');
      }
      return response.json();
    };
    const identity = Identity.safeParse(await contact('account', 15_000).catch(() => null));
    if (!identity.success || identity.data.account.id !== accountId) throw new HttpError(409, 'Could not verify the account. Sign in and try again.');
    if (previous?.payload === null) return;
    const transfer = { accountId, operationId: previous?.operationId ?? randomUUID() };
    let payload = previous?.payload;
    if (!payload) {
      if (this.#writers) throw new HttpError(409, 'Let the current changes finish saving and try again.');
      const blocker = this.#followUps.moveBlocker();
      if (blocker === 'unavailable') throw new HttpError(409, 'This copy has queued messages outside the current profile. Keep this copy and check the original profile before moving.');
      if (blocker === 'review') {
        throw new HttpError(409, 'Resume or cancel queued messages before moving. You can review them in Skydocked Home settings.');
      }
      this.#frozen = true;
      try {
        await background.settle();
        this.#closing.signal.throwIfAborted();
        let supported: z.infer<typeof ImportCapabilities> = {};
        const protectedChats = hasGoogleHistory(db);
        const hasRestrictedReads = !!db.prepare('SELECT 1 FROM routine_read_bindings LIMIT 1').get();
        const roomReplies = hasRoomReplies(db);
        if (roomReplies || protectedChats || hasRestrictedReads || db.prepare('SELECT 1 FROM routine_alerts LIMIT 1').get()) {
          const capabilities = await contact('import-capabilities', 15_000).catch((error: unknown) => {
            if (error instanceof HttpError && error.status === 404) return null;
            throw error;
          });
          supported = ImportCapabilities.safeParse(capabilities).data ?? {};
          if (hasRestrictedReads && !supported.restrictedRoutines) {
            throw new HttpError(409, 'Update Skydocked Home before moving routines with reviewed Google access. Your work is still on this device.');
          }
          if ((roomReplies && !supported.roomReplies) || (!supported.roomModes && db.prepare('SELECT 1 FROM room_speakers WHERE agent_id IS NULL LIMIT 1').get())) {
            throw new HttpError(409, 'Update Skydocked Home before moving your rooms. Your work is still on this device.');
          }
          if (protectedChats && !supported.googleSessions) {
            throw new HttpError(409, 'Update Skydocked Home before moving chats with Google data. Your work is still on this device.');
          }
        }
        payload = db.transaction(() => {
          const text = prepare(transfer, supported);
          db.prepare('INSERT INTO home_departure VALUES (1, ?, ?, ?, ?)').run(transfer.operationId, accountId, server, text);
          return text;
        }).immediate();
        background.pause();
      } catch (error) {
        this.#frozen = false;
        throw error;
      }
    }

    // A timeout may happen after commit. Only a receipt from this operation can restart the source.
    const receipt = async (route: string, timeout: number, body: string) => {
      const result = Receipt.parse(await contact(route, timeout, body));
      if (result.operationId !== transfer.operationId) throw new Error('Mismatched move receipt');
      return result.state;
    };
    let state: 'installed' | 'cancelled';
    let conflict = false;
    try {
      state = await receipt('import', 120_000, payload);
    } catch (error) {
      conflict = error instanceof HttpError && error.status === 409;
      try {
        state = await receipt('cancel', 15_000, JSON.stringify(transfer));
      } catch {
        throw new HttpError(503, 'The move is unconfirmed. This copy is paused. Sign in to the same Home and retry the move.');
      }
    }
    if (state === 'installed') {
      db.prepare('UPDATE home_departure SET payload = NULL').run();
      return;
    }
    db.prepare('DELETE FROM home_departure').run();
    this.#frozen = false;
    if (!this.#closing.signal.aborted) background.resume();
    throw new HttpError(409, conflict ? 'Move to an empty Skydocked Home. This account already has saved work.' : 'The move was cancelled. This device is still local. Check the server and try again.');
  }
}
