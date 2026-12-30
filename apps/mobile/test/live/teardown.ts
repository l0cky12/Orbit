import type { ChildProcess } from 'node:child_process';
import { once } from 'node:events';
import { rmSync } from 'node:fs';
import type { Server } from 'node:http';

export async function stopDaemon(child?: ChildProcess) {
  if (!child?.pid || child.exitCode !== null || child.signalCode !== null) return;
  const stopped = () => once(child, 'exit', { signal: AbortSignal.timeout(5_000) });
  child.kill();
  try {
    await stopped();
  } catch (error) {
    if (!(error instanceof Error && error.name === 'AbortError')) throw error;
    if (child.exitCode !== null || child.signalCode !== null) return;
    child.kill('SIGKILL');
    await stopped();
  }
}

export async function teardown(home: string, relay: Server, daemon?: ChildProcess) {
  try {
    if (relay.listening) {
      relay.closeAllConnections();
      relay.close();
    }
    await stopDaemon(daemon);
  } finally {
    rmSync(home, { recursive: true, force: true });
  }
}
