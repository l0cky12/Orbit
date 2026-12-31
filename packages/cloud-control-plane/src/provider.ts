import { randomBytes } from 'node:crypto';

/** What the host called the server of a box. It outlives a deletion that failed or was cut off. */
export interface Deletion {
  readonly server: string | null;
  remember(server: string): void;
}

export interface BoxProvider {
  /** `homeAccountId` is given only for the private Home box of that account, and never for an ordinary box. */
  createBox(id: string, homeAccountId?: string): Promise<{ url: string }>;
  startBox(id: string): Promise<void>;
  stopBox(id: string): Promise<void>;
  destroyBox(id: string, deletion: Deletion): Promise<void>;
}

export const upstreamName = (id: string) => `orbit-box-${id}`;

export interface BoxImage {
  readonly image: string;
  readonly port: number;
  readonly issuer: string;
  /** Lets the owner of each Home sign in to Claude Code, Codex and Grok there. */
  readonly homeCli?: boolean;
}

const ACCOUNT_ID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/** The value ends up in an env file with one line for each variable, so it must be a plain UUID and nothing else. */
export function homeAccountOf(homeAccountId: string): string {
  if (!ACCOUNT_ID.test(homeAccountId)) throw new Error('the Home account of a box must be a lowercase UUID');
  return homeAccountId;
}

export const newBoxEnv = (id: string, { issuer, port, homeCli }: BoxImage, homeAccountId?: string) => ({
  ORBIT_BOX_ID: id,
  ORBIT_BOX_PORT: String(port),
  ORBIT_BOX_TOKEN: randomBytes(32).toString('hex'),
  ORBIT_CLOUD_ISSUER: issuer,
  ...(homeAccountId !== undefined && { ORBIT_HOME_ACCOUNT_ID: homeAccountOf(homeAccountId), ...(homeCli && { ORBIT_PRIVATE_HOME_CLI: '1' }) }),
});
