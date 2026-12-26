import { z } from 'zod';
import { parseHostAddress } from './address.js';

export const BoxName = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/, 'must be 1 to 32 lowercase letters, digits or hyphens');

export const BoxSpec = z.strictObject({ name: BoxName });
export type BoxSpec = z.infer<typeof BoxSpec>;

export const BoxHost = z.strictObject({
  name: BoxName,
  address: z.string().max(500).refine((text) => parseHostAddress(text) !== null, 'must look like ssh://orbit@box-host or unix:///var/run/docker.sock'),
});
export type BoxHost = z.infer<typeof BoxHost>;

export type BoxState = 'starting' | 'running' | 'unhealthy' | 'stopped';
export type Box = { name: string; state: BoxState };

export type HostHealth = { engine: string; hasImage: boolean; phoneReady: boolean };

/** `desktopUrl` opens on this computer only. `phone` reaches the box itself, so it also works while this computer is off. */
export type BoxConnection = { desktopUrl: string; phone: { address: string; token: string } | null };

export type BoxProblem = 'host_unreachable' | 'host_denied' | 'engine_failed' | 'image_missing' | 'missing' | 'exists' | 'not_running' | 'no_free_port';

export class BoxError extends Error {
  readonly kind: BoxProblem;
  constructor(kind: BoxProblem, message: string) {
    super(message);
    this.kind = kind;
  }
}
