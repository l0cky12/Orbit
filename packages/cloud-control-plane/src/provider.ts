import { randomBytes } from 'node:crypto';

export interface BoxProvider {
  createBox(id: string): Promise<{ url: string }>;
  startBox(id: string): Promise<void>;
  stopBox(id: string): Promise<void>;
  destroyBox(id: string): Promise<void>;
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
