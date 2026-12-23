import { EventLog } from '../dist/events.js';

const { transaction } = EventLog.prototype;
const crashIfStopped = (result, when) => {
  if (result === 'stopped' && process.env.CRASH_WHEN === when) process.kill(process.pid, 'SIGKILL');
  return result;
};

EventLog.prototype.transaction = function (work) {
  return crashIfStopped(transaction.call(this, () => crashIfStopped(work(), 'before')), 'after');
};

await import('../dist/main.js');
