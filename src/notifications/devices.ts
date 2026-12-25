import { existsSync, readFileSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import type { Secrets } from '../secrets.js';
import { Alert, collapseIdOf } from './alerts.js';
import { Registration, topicOf } from './registration.js';

const MAX_WAITING = 50;

const Waiting = z.strictObject({ number: z.number().int().positive(), alert: Alert });
export type Waiting = z.infer<typeof Waiting>;
const Device = Registration.extend({ id: z.string(), lastNumber: z.number().int().nonnegative(), waiting: z.array(Waiting) });
export type Device = z.infer<typeof Device>;
const DevicesFile = z.strictObject({ devices: z.array(Device) });

export class Devices {
  readonly #path: string;
  readonly #secrets: Secrets;
  #devices: readonly Device[];

  constructor(home: string, secrets: Secrets) {
    this.#path = join(home, 'notifications.json');
    this.#secrets = secrets;
    this.#devices = existsSync(this.#path) ? this.#read() : [];
    this.#hideTargets();
  }

  all = (): readonly Device[] => this.#devices;
  get = (id: string): Device | null => this.#devices.find((device) => device.id === id) ?? null;

  /** An iPhone that lost its id registers again with the same target, so the new entry replaces the old one and no alert comes twice. */
  register(id: string, registration: Registration): Device {
    const { lastNumber = 0, waiting = [] } = this.get(id) ?? {};
    const device = { ...registration, id, lastNumber, waiting };
    const { apnsToken, webhook } = device;
    const others = this.#devices.filter((other) => other.id !== id && !(apnsToken && other.apnsToken === apnsToken) && !(webhook && other.webhook === webhook));
    this.#save([...others, device]);
    return device;
  }

  remove(id: string): boolean {
    if (!this.get(id)) return false;
    this.#save(this.#devices.filter((device) => device.id !== id));
    return true;
  }

  forgetToken(id: string, token: string): void {
    this.#change(id, (device) => (device.apnsToken === token ? { ...device, apnsToken: null } : device));
  }

  /** Returns the number of the new entry. A later alert about the same chat or card replaces the earlier one. */
  queue({ id }: Device, alert: Alert): number {
    const number = (this.get(id)?.lastNumber ?? 0) + 1;
    this.#change(id, (device) => {
      const waiting = [...device.waiting.filter((other) => collapseIdOf(other.alert) !== collapseIdOf(alert)), { number, alert }];
      return { ...device, lastNumber: number, waiting: waiting.slice(-MAX_WAITING) };
    });
    return number;
  }

  dropWaiting(id: string, isDone: (waiting: Waiting) => boolean): void {
    this.#change(id, (device) => (device.waiting.some(isDone) ? { ...device, waiting: device.waiting.filter((entry) => !isDone(entry)) } : device));
  }

  #change(id: string, change: (device: Device) => Device): void {
    const next = this.#devices.map((device) => (device.id === id ? change(device) : device));
    if (next.some((device, index) => device !== this.#devices[index])) this.#save(next);
  }

  #save(devices: readonly Device[]): void {
    const draft = `${this.#path}.new`;
    rmSync(draft, { force: true });
    writeFileSync(draft, `${JSON.stringify({ devices }, null, 2)}\n`, { mode: 0o600, flag: 'wx', flush: true });
    renameSync(draft, this.#path);
    this.#devices = devices;
    this.#hideTargets();
  }

  #hideTargets(): void {
    const targets = this.#devices.flatMap(({ apnsToken, webhook }) => [...(apnsToken ? [apnsToken] : []), ...(webhook ? [topicOf(webhook)] : [])]);
    this.#secrets.hideRotating('PUSH_TARGET', targets);
  }

  #read(): Device[] {
    try {
      return DevicesFile.parse(JSON.parse(readFileSync(this.#path, 'utf8'))).devices;
    } catch {
      throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again. If you delete it, open Settings, Notifications on each iPhone to register it again.`);
    }
  }
}
