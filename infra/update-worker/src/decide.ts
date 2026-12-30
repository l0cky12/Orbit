import gt from 'semver/functions/gt.js';
import type { Manifest } from './manifest';

export interface Client {
  target: string;
  arch: string;
  bundleType?: string | undefined;
  currentVersion: string;
  /** 0 to 99, or null when the client did not identify itself. */
  bucket: number | null;
}

interface Update {
  version: string;
  notes: string;
  pub_date: string;
  url: string;
  signature: string;
}

export type Decision = { kind: 'offer'; update: Update } | { kind: 'unpublished' | 'killed' | 'current' | 'no-build' | 'held' };

export function decide(manifest: Manifest | null, client: Client): Decision {
  if (!manifest) return { kind: 'unpublished' };
  if (manifest.killed) return { kind: 'killed' };

  const { version, notes, pub_date, platforms, rollout } = manifest;
  if (!gt(version, client.currentVersion)) return { kind: 'current' };

  const platform = `${client.target}-${client.arch}`;
  const bundle = client.bundleType === undefined ? undefined : platforms[`${platform}-${client.bundleType}`];
  const build = bundle ?? platforms[platform];
  if (!build) return { kind: 'no-build' };

  const included = rollout === 100 || (client.bucket !== null && client.bucket < rollout);
  if (!included) return { kind: 'held' };

  return { kind: 'offer', update: { version, notes, pub_date, url: build.url, signature: build.signature } };
}
