#!/usr/bin/env node
import { defaultHome } from './config.js';
import { startDaemon } from './daemon.js';
import { collectDiagnostics } from './diagnostics.js';
import { errorMessage } from './logger.js';

async function runDaemon() {
  const managedAccountId = process.env.ORBIT_HOME_ACCOUNT_ID;
  const daemon = await startDaemon(defaultHome(), managedAccountId === undefined ? {} : { managedAccountId });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void daemon.stop().then(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  if (process.platform === 'win32' && process.env.ORBIT_AGENTD_PARENT === '1') {
    process.stdin.once('end', stop).resume();
  }
}

const [command, logFile] = process.argv.slice(2);
try {
  if (command === 'diagnostics') process.stdout.write(`${JSON.stringify(await collectDiagnostics(logFile === undefined ? {} : { logFile }), null, 2)}\n`);
  else await runDaemon();
} catch (error) {
  process.stderr.write(`agentd: ${errorMessage(error)}\n`);
  process.exit(1);
}
