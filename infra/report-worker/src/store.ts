import { DurableObject } from 'cloudflare:workers';

const RETENTION_MS = 30 * 24 * 60 * 60 * 1000;
const RECHECK_MS = 60_000;

export type Begin = { state: 'new' | 'pending' | 'conflict' | 'recheck' } | { state: 'done'; number: number };

interface Claim {
  hash: string;
  recheckAt: number;
  number?: number;
}

export class ReportRecord extends DurableObject {
  async begin(hash: string, now: number): Promise<Begin> {
    const record = this.ctx.storage.kv.get<Claim>('record');
    if (!record) {
      this.ctx.storage.kv.put('record', { hash, recheckAt: now + RECHECK_MS });
      await this.ctx.storage.setAlarm(Date.now() + RETENTION_MS);
      return { state: 'new' };
    }
    if (record.hash !== hash) return { state: 'conflict' };
    if (record.number !== undefined) return { state: 'done', number: record.number };
    if (now < record.recheckAt) return { state: 'pending' };
    this.ctx.storage.kv.put('record', { hash, recheckAt: now + RECHECK_MS });
    return { state: 'recheck' };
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
