import { z } from 'zod';
import { desktopLink } from './ticket.js';
import { BoxName } from './types.js';

export const ByoBoxSpec = z.strictObject({
  name: BoxName,
  region: z.string().max(20),
  size: z.string().max(20),
  tailscaleKey: z.string().trim().max(200).regex(/^tskey-auth-[A-Za-z0-9-]+$/, 'must be a Tailscale auth key, which starts with tskey-auth-').optional(),
});
export type ByoBoxSpec = z.infer<typeof ByoBoxSpec>;

export type BoxState = 'starting' | 'running' | 'stopping' | 'stopped' | 'unhealthy';
export type ByoBox = { name: string; state: BoxState; region: string | null; size: string | null };
export type BoxConnection = { desktopUrl: string; phone: { address: string; token: string } };

/** Each method rejects with a `ByoError`. Starting a running box, stopping a stopped one and destroying one that is gone all succeed. */
export interface ByoBoxProvider {
  /** Rejects a token that the cloud refuses or that covers one app only. No cloud says whether a token may write, so a read-only one passes. */
  checkToken(): Promise<void>;
  listBoxes(): Promise<ByoBox[]>;
  createBox(spec: ByoBoxSpec): Promise<ByoBox>;
  startBox(name: string): Promise<ByoBox>;
  stopBox(name: string): Promise<ByoBox>;
  /** Deletes the workspace of the box too. */
  destroyBox(name: string): Promise<void>;
  status(name: string): Promise<ByoBox>;
  connectUrl(name: string): Promise<BoxConnection>;
  /** Without it, a cloud may put the box to sleep while nobody is connected, also when a Bot is working there. */
  setAlwaysOn(name: string, on: boolean): Promise<void>;
}

/** The token that each box asks for. It never leaves the keychain except to reach the box and the user. */
export interface BoxTokens {
  create(box: string): Promise<string>;
  get(box: string): Promise<string>;
  forget(box: string): Promise<void>;
}

export type ByoProblem = 'invalid' | 'token_refused' | 'missing' | 'exists' | 'busy' | 'not_running' | 'image_missing' | 'out_of_stock' | 'limit' | 'unreachable' | 'failed';

export class ByoError extends Error {
  readonly kind: ByoProblem;
  constructor(kind: ByoProblem, message: string) {
    super(message);
    this.kind = kind;
  }
}

export const noSuchBox = (name: string) => new ByoError('missing', `there is no box named ${name}`);
export const alreadyExists = (name: string) => new ByoError('exists', `there is already a box named ${name}`);

export const CloudId = z.enum(['fly', 'hetzner']);
export type CloudId = z.infer<typeof CloudId>;

type Choice = { id: string; label: string };
export type Cloud = {
  id: CloudId;
  label: string;
  tokenUrl: string;
  tokenHelp: string;
  needsTailscaleKey: boolean;
  wakesOnConnect: boolean;
  /** What a stopped box still costs. */
  stoppedCost: string;
  priceNote: string;
  connectHelp: string;
  regions: Choice[];
  /** The first one costs the least. The form starts with the recommended one. */
  sizes: (Choice & { price: string; recommended?: true })[];
};

export const CLOUDS: Record<CloudId, Cloud> = {
  fly: {
    id: 'fly',
    label: 'Fly.io',
    tokenUrl: 'https://fly.io/dashboard/personal/tokens',
    tokenHelp: 'Create an organization token on Fly.io. A deploy token for one app cannot create boxes. Add a credit card there first. Without one, Fly.io stops every box after 5 minutes, even while you use it.',
    needsTailscaleKey: false,
    wakesOnConnect: true,
    stoppedCost: 'No compute cost while asleep. Storage costs about $1.80 a month.',
    priceNote: 'The box sleeps when nobody is connected, even if a Bot is still working, and wakes when you open it. Prices are for Ashburn in December 2026. Other regions can cost up to 30% more.',
    connectHelp: 'The box can need a minute to wake up. If it stops after 5 minutes, your Fly.io account has no credit card.',
    regions: [
      { id: 'iad', label: 'Ashburn, US' },
      { id: 'ord', label: 'Chicago, US' },
      { id: 'lax', label: 'Los Angeles, US' },
      { id: 'lhr', label: 'London, UK' },
      { id: 'fra', label: 'Frankfurt, Germany' },
      { id: 'sin', label: 'Singapore' },
      { id: 'syd', label: 'Sydney, Australia' },
    ],
    sizes: [
      { id: '1x-1gb', label: '1 shared CPU, 1 GB', price: '$0.009 an hour awake, at most $6.70 a month, plus $1.50 for the disk' },
      /* With 1 GB, Linux ended tabs of Chromium when six pages were open. */
      { id: '2x-2gb', label: '2 shared CPUs, 2 GB', price: '$0.019 an hour awake, at most $13.39 a month, plus $1.50 for the disk', recommended: true },
    ],
  },
  hetzner: {
    id: 'hetzner',
    label: 'Hetzner Cloud',
    tokenUrl: 'https://console.hetzner.cloud/projects',
    tokenHelp: 'Open a project on Hetzner, then Security, API tokens. The token needs read and write access.',
    needsTailscaleKey: true,
    wakesOnConnect: false,
    stoppedCost: 'A stopped server costs the same as a running one. Only Destroy ends the cost.',
    priceNote: 'The server is always on. Prices are from December 2026, without VAT.',
    connectHelp:
      'This computer must be in your tailnet. A new server needs a few minutes. If it never answers, the Tailscale key was probably used or expired. Then destroy the box and create it with a new key.',
    regions: [
      { id: 'nbg1', label: 'Nuremberg, Germany' },
      { id: 'hel1', label: 'Helsinki, Finland' },
      { id: 'fsn1', label: 'Falkenstein, Germany' },
    ],
    sizes: [
      { id: 'cx23', label: 'CX23, 2 CPUs, 4 GB', price: '€5.99 a month' },
      { id: 'cx33', label: 'CX33, 4 CPUs, 8 GB', price: '€8.99 a month' },
    ],
  },
};

export const connectionTo = (address: string, token: string): BoxConnection => ({ desktopUrl: desktopLink(address, token), phone: { address, token } });
