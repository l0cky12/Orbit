import { statSync } from 'node:fs';
import { createHash } from 'node:crypto';
import type { Workspace } from './workspace.js';
import type { Call } from './session.js';

type Waiter = { owner: string; key: string; start(): void };
/** Wait only for a runnable step. An approval, question or lock wait holds no model slot. */
export class Capacity {
  private waiting: Waiter[] = [];
  private running = new Map<string, number>();
  private count = 0;
  private order: string[] = [];
  constructor(
    private limit: number,
    private perKey: number,
    private overrides: Record<string, number> = {},
  ) {}

  private drain() {
    while (this.count < this.limit) {
      const ready = (w: Waiter) =>
        (this.running.get(w.key) ?? 0) < (Object.hasOwn(this.overrides, w.key) ? this.overrides[w.key]! : this.perKey);
      const next = this.order.map((owner) => this.waiting.find((w) => w.owner === owner && ready(w))).find(Boolean);
      if (!next) break;
      this.waiting.splice(this.waiting.indexOf(next), 1);
      this.order = this.order.filter((owner) => owner !== next.owner);
      if (this.waiting.some((w) => w.owner === next.owner)) this.order.push(next.owner);
      this.count++;
      this.running.set(next.key, (this.running.get(next.key) ?? 0) + 1);
      next.start();
    }
  }

  async run<T>(owner: string, key: string, signal: AbortSignal, work: () => Promise<T>) {
    signal.throwIfAborted();
    await new Promise<void>((resolve, reject) => {
      const cancel = () => {
        this.waiting.splice(this.waiting.indexOf(item), 1);
        if (!this.waiting.some((w) => w.owner === owner)) this.order = this.order.filter((id) => id !== owner);
        reject(signal.reason);
      };
      const item = {
        owner,
        key,
        start: () => {
          signal.removeEventListener('abort', cancel);
          resolve();
        },
      };
      signal.addEventListener('abort', cancel, { once: true });
      if (!this.order.includes(owner)) this.order.push(owner);
      this.waiting.push(item);
      this.drain();
    });
    try {
      signal.throwIfAborted();
      return await work();
    } finally {
      this.count--;
      const remaining = this.running.get(key)! - 1;
      if (remaining) this.running.set(key, remaining);
      else this.running.delete(key);
      this.drain();
    }
  }
}

export function fileVersion(workspace: Workspace, input: unknown) {
  if (!input || typeof input !== 'object') return;
  const path: unknown = Reflect.get(input, 'path');
  if (typeof path !== 'string') return;
  try {
    const file = workspace.resolve(path);
    const s = statSync(file, { bigint: true, throwIfNoEntry: false });
    return createHash('sha256')
      .update(JSON.stringify([file, s ? [s.dev, s.ino, s.ctimeNs, s.mtimeNs, s.size].map(String) : null]))
      .digest('hex');
  } catch {
    // Invalid paths are rejected by the workspace tool.
  }
}

/** Work on two computers does not wait for each other. In a box each Bot has a screen of its own, and the files are shared. */
export function resourceOf(call: Call, bot: string | null) {
  const key = exclusiveKey(call);
  if (!key || !call.computer || (key !== 'device' && key !== 'workspace')) return key;
  return [key, call.computer.host, call.computer.box, ...(key === 'device' ? [bot] : [])].join('/');
}

export function exclusiveKey(call: Pick<Call, 'tool' | 'access'>) {
  if (call.tool.startsWith('browser_') || call.tool.startsWith('computer_')) return 'device';
  if (call.tool.startsWith('mcp__') && call.access !== 'safe') return 'mcp:' + call.tool.split('__')[1];
  if (call.tool.startsWith('run_command') || call.tool === 'write_file') return 'workspace';
  if (['memory_write', 'memory_forget', 'remember'].includes(call.tool)) return 'memory';
}
