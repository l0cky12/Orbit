import { DurableObject } from 'cloudflare:workers';

const DAY_MS = 24 * 60 * 60 * 1000;
/** As long as the issue stays. scripts/delete-old-reports.mjs deletes that one. */
const RECORD_DAYS = 365;
const PRIVATE_DAYS = 90;
const RECHECK_MS = 60_000;

/** `token` names the private part of a report. Only the issue has it, never the sender. */
export type Begin =
  | { state: 'pending' }
  | { state: 'conflict' }
  | { state: 'new'; token: string }
  | { state: 'recheck'; token: string; startedAt: number }
  | { state: 'done'; number: number };

interface Claim {
  hash: string;
  token: string;
  startedAt: number;
  recheckAt: number;
  number?: number;
}

const newToken = (): string => Array.from(crypto.getRandomValues(new Uint8Array(32)), (byte) => byte.toString(16).padStart(2, '0')).join('');

export class ReportRecord extends DurableObject {
  async begin(hash: string, now: number): Promise<Begin> {
    const record = this.ctx.storage.kv.get<Claim>('record');
    if (!record) {
      const token = newToken();
      this.ctx.storage.kv.put('record', { hash, token, startedAt: now, recheckAt: now + RECHECK_MS });
      await this.ctx.storage.setAlarm(Date.now() + RECORD_DAYS * DAY_MS);
      return { state: 'new', token };
    }
    if (record.hash !== hash) return { state: 'conflict' };
    if (record.number !== undefined) return { state: 'done', number: record.number };
    if (now < record.recheckAt) return { state: 'pending' };
    this.ctx.storage.kv.put('record', { ...record, recheckAt: now + RECHECK_MS });
    return { state: 'recheck', token: record.token, startedAt: record.startedAt };
  }

  number(): number | undefined {
    return this.ctx.storage.kv.get<Claim>('record')?.number;
  }

  finish(number: number): void {
    const record = this.ctx.storage.kv.get<Claim>('record');
    if (record) this.ctx.storage.kv.put('record', { ...record, number });
  }

  async releaseIfUnfiled(): Promise<void> {
    if (this.ctx.storage.kv.get<Claim>('record')?.number === undefined) await this.ctx.storage.deleteAll();
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

export interface PrivatePart {
  email?: string | undefined;
  log?: string | undefined;
}

/** The log and the email of one report. An object of its own has an alarm of its own, so it goes before the record does. */
export class ReportPrivatePart extends DurableObject {
  async save(part: PrivatePart): Promise<void> {
    this.ctx.storage.kv.put('part', part);
    await this.ctx.storage.setAlarm(Date.now() + PRIVATE_DAYS * DAY_MS);
  }

  read(): PrivatePart | undefined {
    return this.ctx.storage.kv.get<PrivatePart>('part');
  }

  async remove(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }

  override async alarm(): Promise<void> {
    await this.ctx.storage.deleteAll();
  }
}

export type Take = { ok: true } | { ok: false; retryAfter: number };

export class ReportBudget extends DurableObject {
  take(limit: number, windowMs: number, now: number): Take {
    const window = Math.floor(now / windowMs);
    const row = this.ctx.storage.kv.get<{ window: number; count: number }>('budget');
    const count = row?.window === window ? row.count : 0;
    if (count >= limit) return { ok: false, retryAfter: Math.ceil(((window + 1) * windowMs - now) / 1000) };
    this.ctx.storage.kv.put('budget', { window, count: count + 1 });
    return { ok: true };
  }
}
