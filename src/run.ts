import { defaultHome } from './config.js';
import { startDaemon } from './daemon.js';
import { bwrapProblem } from './cli-health.js';
import { collectDiagnostics, redactSecrets } from './diagnostics.js';
import { logFolder, openJournal } from './journal.js';
import { cleanText, describeError } from './log-fields.js';
import { createLogger, errorMessage } from './logger.js';
import { printReport } from './report.js';

/** The default report of Node.js would put the text of the error in a file as it is. */
function logCrashes() {
  const journal = openJournal(logFolder(defaultHome()));
  const logger = createLogger((value) => value, journal);
  process.on('uncaughtException', (error) => {
    logger.error('agentd crashed', describeError(error));
    process.stderr.write(`agentd: ${cleanText(errorMessage(error)) || 'it crashed'}\n`);
    process.exit(1);
  });
  return logger;
}

async function runDaemon() {
  const logger = logCrashes();

  const managedAccountId = process.env.ORBIT_HOME_ACCOUNT_ID;
  const daemon = await startDaemon(defaultHome(), managedAccountId === undefined ? {} : { managedAccountId }).catch((error: unknown) => {
    logger.error('agentd could not start', describeError(error));
    throw error;
  });
  let stopping = false;
  const stop = () => {
    if (stopping) return;
    stopping = true;
    void daemon.stop().then(() => process.exit(0));
  };
  process.on('SIGTERM', stop);
  process.on('SIGINT', stop);
  if (process.platform === 'win32' && process.env.SKYDOCKED_AGENTD_PARENT === '1') {
    process.stdin.once('end', stop).resume();
  }
}

const [command, logFile] = process.argv.slice(2);
try {
  if (command === 'diagnostics') process.stdout.write(`${JSON.stringify(await collectDiagnostics(logFile === undefined ? {} : { logFile }), null, 2)}\n`);
  else if (command === 'sandbox') process.stdout.write(`${(await bwrapProblem(defaultHome())) === null ? 'works' : 'fails'}\n`);
  else if (command === 'report') process.stdout.write(await printReport(logFile));
  else await runDaemon();
} catch (error) {
  // The app shows this as the reason, so it names the file and the setting. The next start empties the file that has it.
  process.stderr.write(`agentd: ${redactSecrets(errorMessage(error))}\n`);
  process.exit(1);
}
