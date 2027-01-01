import { z } from 'zod';
import { parseHostAddress } from './address.js';

export const BoxName = z.string().regex(/^[a-z0-9](?:[a-z0-9-]{0,30}[a-z0-9])?$/, 'must be 1 to 32 lowercase letters, digits or hyphens');

export const BoxSpec = z.strictObject({ name: BoxName });
export type BoxSpec = z.infer<typeof BoxSpec>;

export const BotKey = z.string().regex(/^[A-Za-z0-9_-]{1,200}$/, 'must be a Bot id');
export const Target = z.strictObject({ host: BoxName, box: BoxName });
export type Target = z.infer<typeof Target>;
export const ReviewedTarget = Target.extend({ instanceId: z.string().min(1) });
export type ReviewedTarget = z.infer<typeof ReviewedTarget>;
export const Assignment = z.strictObject({ bot: BotKey, target: Target });
export const Placement = z.strictObject({
  defaultBox: Target.nullable(),
  assignments: z.array(Assignment),
  privateBoxes: z.array(Assignment),
});
export type Placement = z.infer<typeof Placement>;

export const Platform = z.enum(['docker', 'hv', 'vb', 'pve', 'nas', 'vs']);
export type Platform = z.infer<typeof Platform>;
const Settings = z.partialRecord(z.enum(['image', 'storage', 'template', 'user', 'network', 'node', 'bridge', 'certificate']), z.string().max(1024).regex(/^[^\x00-\x1f]*$/));
const hostFields = {
  name: BoxName,
  address: z.string().min(1).max(500),
  platform: Platform.optional(),
  settings: Settings.optional(),
};

function validHost({ platform = 'docker', address }: { platform?: Platform | undefined; address: string }) {
  if (platform === 'docker') return parseHostAddress(address) !== null;
  if (platform === 'hv' || platform === 'vb') return address === 'local' || parseHostAddress(address)?.kind === 'ssh';
  if (!URL.canParse(address)) return false;
  const url = new URL(address);
  return url.protocol === 'https:' && !url.username && !url.password && !url.search && !url.hash && url.pathname === '/';
}

export const BoxHost = z.strictObject(hostFields).refine(validHost, 'Use a local socket, SSH host, or HTTPS management URL appropriate to the platform.');
export const NewHost = z.strictObject({ ...hostFields, token: z.string().min(1).max(8000).regex(/^[^\r\n]+$/).optional() }).refine(validHost, 'Invalid address for this platform');
export type BoxHost = z.infer<typeof BoxHost>;
export type NewHost = z.infer<typeof NewHost>;
export const Provision = z.strictObject({ name: BoxName, bot: BotKey.nullable(), isPrivate: z.boolean() })
  .refine((input) => !input.isPrivate || input.bot !== null, 'Choose a Bot for a private computer.');
export type Provision = z.infer<typeof Provision>;

export type BoxState = 'starting' | 'running' | 'unhealthy' | 'stopped';
/** `detail` tells what a computer that is being set up is doing, or why its setup failed. A `lost` one holds no work, because its setup failed or its VM is gone. */
export type Box = { name: string; instanceId: string; state: BoxState; privateBot?: string; detail?: string; lost?: true; conflict?: true };

/** How agentd reaches the agentd of a box. The token stays inside agentd. `port` is the one the box proves. */
export type BoxRuntime = { url: string; token: string; port: number };

export type HostHealth = { engine: string; hasImage: boolean; phoneReady: boolean };

/** `desktopUrl` opens on this computer only. `phone` reaches the box itself, so it also works while this computer is off. */
export type BoxConnection = { desktopUrl: string; phone: { address: string; token: string } | null };

export type BoxProblem = 'host_unreachable' | 'host_denied' | 'engine_failed' | 'image_missing' | 'missing' | 'exists' | 'not_running' | 'no_free_port' | 'in_use';

export class BoxError extends Error {
  readonly kind: BoxProblem;
  constructor(kind: BoxProblem, message: string) {
    super(message);
    this.kind = kind;
  }
}
