#!/usr/bin/env node
import { defaultHome } from './config.js';
import { startDaemon } from './daemon.js';
import { errorMessage } from './logger.js';

try {
  const daemon = await startDaemon(defaultHome());
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void daemon.stop().then(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
} catch (error) {
  process.stderr.write(`agentd: ${errorMessage(error)}\n`);
  process.exit(1);
}
