import { EventLog } from '../dist/events.js';

const crashAt = Number(process.env.CRASH_AT);
const when = process.env.CRASH_WHEN;
const { append } = EventLog.prototype;
let count = 0;

EventLog.prototype.append = function (...args) {
  count++;
  if (count === crashAt && when === 'before') process.kill(process.pid, 'SIGKILL');
  append.apply(this, args);
  if (count === crashAt && when === 'after') process.kill(process.pid, 'SIGKILL');
};

await import('../dist/main.js');
