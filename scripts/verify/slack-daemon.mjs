import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { startDaemon } from '../../dist/daemon.js';
import { EncryptedFileKeychain } from '../../dist/keychain.js';

const home = process.env.AGENTD_HOME;
const daemon = await startDaemon(home, {
  slack: {
    settings: { api: readFileSync(join(home, 'slack-api'), 'utf8'), timing: { silenceMs: 45_000, firstRetryMs: 100, longestRetryMs: 1_000 } },
    openVault: async () => new EncryptedFileKeychain(home),
  },
});
const stop = () => void daemon.stop().then(() => process.exit(0));
process.once('SIGTERM', stop);
if (process.env.SKYDOCKED_AGENTD_PARENT === '1') process.stdin.once('end', stop).resume();
