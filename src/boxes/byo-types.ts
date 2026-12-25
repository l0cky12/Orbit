import { createHmac } from 'node:crypto';
import { z } from 'zod';

const TICKET_LIFE_MS = 10 * 60_000;

export const BoxName = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/, 'must be 1 to 32 lowercase letters, digits or hyphens');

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
  sizes: (Choice & { price: string })[];
};

export const CLOUDS: Record<CloudId, Cloud> = {
  fly: {
    id: 'fly',
    label: 'Fly.io',
    tokenUrl: 'https://fly.io/dashboard/personal/tokens',
    tokenHelp: 'Create an organization token on Fly.io. A deploy token for one app cannot create boxes.',
    needsTailscaleKey: false,
    wakesOnConnect: true,
    stoppedCost: 'No compute cost while asleep. The disk costs about $1.80 a month.',
    priceNote: 'The box sleeps when nobody is connected, even if a Bot is still working, and wakes when you open it. Prices are for Ashburn in December 2026. Other regions can cost up to 30% more.',
    connectHelp: 'The box can need a minute to wake up.',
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
      { id: '1x-1gb', label: '1 shared CPU, 1 GB', price: '$0.009 an hour awake, at most $6.70 a month, plus about $1.80 for the disk' },
      { id: '2x-2gb', label: '2 shared CPUs, 2 GB', price: '$0.019 an hour awake, at most $13.39 a month, plus about $1.80 for the disk' },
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

/** The bridge in the box checks the ticket: the time it ends, then a proof that needs the token. */
export function connectionTo(address: string, token: string): BoxConnection {
  const expires = Date.now() + TICKET_LIFE_MS;
  const ticket = `${expires}.${createHmac('sha256', token).update(`desktop:${expires}`).digest('hex')}`;
  const viewer = new URLSearchParams({ autoconnect: 'true', resize: 'scale', path: `socket?ticket=${ticket}` });
  return { desktopUrl: `${address}/desktop/vnc.html#${viewer}`, phone: { address, token } };
}
