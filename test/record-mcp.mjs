import { appendFileSync } from 'node:fs';
import { join } from 'node:path';

const home = process.env.AGENTD_OWNER.split(':mcp:')[0];
appendFileSync(join(home, 'pids'), `${process.pid} ${performance.timeOrigin}\n`);
