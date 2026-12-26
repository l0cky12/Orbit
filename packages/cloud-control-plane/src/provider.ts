import { randomBytes } from 'node:crypto';

/** What the host called the server of a box. It outlives a deletion that failed or was cut off. */
export interface Deletion {
  readonly server: string | null;
  remember(server: string): void;
}

export interface BoxProvider {
  createBox(id: string): Promise<{ url: string }>;
  startBox(id: string): Promise<void>;
  stopBox(id: string): Promise<void>;
  destroyBox(id: string, deletion: Deletion): Promise<void>;
}

export const upstreamName = (id: string) => `orbit-box-${id}`;

export interface BoxImage {
  readonly image: string;
  readonly port: number;
  readonly issuer: string;
}

export const newBoxEnv = (id: string, { issuer, port }: BoxImage) => ({
  ORBIT_BOX_ID: id,
  ORBIT_BOX_PORT: String(port),
  ORBIT_BOX_TOKEN: randomBytes(32).toString('hex'),
  ORBIT_CLOUD_ISSUER: issuer,
});
