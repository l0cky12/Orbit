import type { Box, BoxConnection, BoxRuntime, BoxSpec, HostHealth } from './types.js';

/** Each method rejects with a `BoxError`. Starting a running box, stopping a stopped one and destroying one that is gone all succeed. */
export interface BoxProvider {
  health(): Promise<HostHealth>;
  listBoxes(): Promise<Box[]>;
  createBox(spec: BoxSpec, privateBot?: string): Promise<Box>;
  /** Begins to set up everything that the box needs, and answers before that is done. `listBoxes` shows how far it is. */
  provision(name: string, privateBot?: string): Promise<Box>;
  startBox(name: string): Promise<Box>;
  stopBox(name: string): Promise<Box>;
  /** Deletes the workspace of the box too. */
  destroyBox(name: string): Promise<void>;
  status(name: string): Promise<Box>;
  runtime(name: string, bot: string): Promise<BoxRuntime>;
  connectUrl(name: string, bot?: string): Promise<BoxConnection>;
  /** Closes the links to the host. The boxes keep running. */
  close(): void;
}
