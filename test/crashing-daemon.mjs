import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { EventLog } from '../dist/events.js';

const crashAt = Number(process.env.CRASH_AT);
const when = process.env.CRASH_WHEN;
const { append } = EventLog.prototype;
let count = 0;

const crash = (bodies) => {
  writeFileSync(join(process.env.AGENTD_HOME, 'crash.json'), JSON.stringify(bodies));
  if (process.platform === 'win32') writeFileSync(join(process.env.AGENTD_HOME, `killed-${process.pid}`), '');
  process.kill(process.pid, 'SIGKILL');
};

EventLog.prototype.append = function (sessionId, bodies) {
  count++;
  if (count === crashAt && when === 'before') crash(bodies);
  append.call(this, sessionId, bodies);
  if (count === crashAt && when === 'after') crash(bodies);
};

await import('../dist/main.js');
