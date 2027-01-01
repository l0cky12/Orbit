import type { Box, BoxConnection, BoxRuntime, BoxSpec, HostHealth } from './types.js';

/** Each method rejects with a `BoxError`. Starting a running box, stopping a stopped one and destroying one that is gone all succeed. */
export interface BoxProvider {
  health(): Promise<HostHealth>;
  listBoxes(): Promise<Box[]>;
  createBox(spec: BoxSpec, privateBot?: string): Promise<Box>;
  /** Commit placement after checking the host and name but before starting any background work. */
  provision(name: string, privateBot?: string, commitPlacement?: (instanceId: string) => void): Promise<Box>;
  startBox(name: string): Promise<Box>;
  stopBox(name: string): Promise<Box>;
  /** Check placement against the same computer whose workspace will be deleted. */
  destroyBox(name: string, check?: (box: Box | undefined) => void): Promise<void>;
  status(name: string): Promise<Box>;
  runtime(name: string, bot: string): Promise<BoxRuntime>;
  connectUrl(name: string, bot?: string): Promise<BoxConnection>;
  /** Closes the links to the host. The boxes keep running. */
  close(): void;
}
