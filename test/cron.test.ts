import { join } from 'node:path';
import { describe, it } from 'vitest';
import type { CronJob, CronRun } from '../src/cron.js';
import { CronScheduler } from '../src/cron.js';
import { openDatabase } from '../src/db.js';
import type { SessionView } from '../src/engine.js';
import { Secrets } from '../src/secrets.js';
import { call, makeHome, onFileFinished, Session, startInProcess, until } from './helpers.js';

const at = (time: string) => new Date(`2030-01-01T${time}Z`);
const everyFiveMinutes = { expression: '*/5 * * * *', timezone: 'UTC', prompt: 'check mail' };

function makeScheduler(wake?: (job: CronJob) => string) {
  const db = openDatabase(join(makeHome().path, 'agentd.sqlite'));
  onFileFinished(async () => db.close());
  const woken: string[] = [];
  const errors: string[] = [];
  const open = () =>
    new CronScheduler({
      db,
      secrets: new Secrets({ DEMO: 'Secret/Zone' }),
      logger: { info: () => {}, error: (_message, fields) => void errors.push(String(fields?.error)) },
      wake(job, scheduledFor) {
        const sessionId = wake?.(job) ?? `session-${woken.length + 1}`;
        woken.push(scheduledFor);
        return sessionId;
      },
    });
  return { open, woken, errors };
}

describe('cron scheduler', () => {
  it('runs a slot once, however often it ticks and however many schedulers share the database', ({ expect }) => {
    const { open, woken } = makeScheduler();
    const [first, second] = [open(), open()];
    const job = first.add(everyFiveMinutes, at('10:02:00'));
    expect(job.nextRunAt).toBe('2030-01-01T10:05:00.000Z');
    first.tick(at('10:04:59'));
    expect(woken).toEqual([]);
    for (const scheduler of [first, second, first, open()]) scheduler.tick(at('10:05:00'));
    first.tick(at('10:06:00'));
    expect(woken).toEqual(['2030-01-01T10:05:00.000Z']);
    first.tick(at('10:10:01'));
    expect(first.runs(job.id).map((run) => run.scheduledFor)).toEqual(['2030-01-01T10:10:00.000Z', '2030-01-01T10:05:00.000Z']);
  });

  it('runs once for the latest slot it missed while the daemon was down', ({ expect }) => {
    const { open, woken } = makeScheduler();
    const job = open().add(everyFiveMinutes, at('10:02:00'));
    open().tick(at('13:33:33'));
    expect(woken).toEqual(['2030-01-01T13:30:00.000Z']);
    expect(open().list()).toMatchObject([{ id: job.id, nextRunAt: '2030-01-01T13:35:00.000Z' }]);
  });

  it('keeps the slot due when waking the agent fails, and still runs the other jobs', ({ expect }) => {
    let broken = true;
    const { open, errors } = makeScheduler((job) => {
      if (broken && job.prompt === 'check mail') throw new Error('disk full');
      return 'session';
    });
    const scheduler = open();
    const job = scheduler.add(everyFiveMinutes, at('10:02:00'));
    const other = scheduler.add({ ...everyFiveMinutes, prompt: 'check news' }, at('10:02:01'));
    scheduler.tick(at('10:05:00'));
    expect(errors).toEqual(['disk full']);
    expect(scheduler.runs(job.id)).toEqual([]);
    expect(scheduler.runs(other.id)).toHaveLength(1);
    broken = false;
    scheduler.tick(at('10:05:02'));
    expect(scheduler.runs(job.id)).toMatchObject([{ scheduledFor: '2030-01-01T10:05:00.000Z', sessionId: 'session' }]);
  });

  it('follows the time zone of the job', ({ expect }) => {
    const { open } = makeScheduler();
    const job = open().add({ expression: '0 9 * * *', timezone: 'America/New_York', prompt: 'brief me' }, at('00:00:00'));
    expect(job.nextRunAt).toBe('2030-01-01T14:00:00.000Z');
  });

  it('refuses a schedule that holds a secret, without repeating it', ({ expect }) => {
    const { open } = makeScheduler();
    for (const field of ['expression', 'timezone']) expect(() => open().add({ ...everyFiveMinutes, [field]: 'Secret/Zone' })).toThrow(/^invalid schedule: it contains a secret$/);
  });

  it('refuses schedules that are wrong or can never run', ({ expect }) => {
    const { open } = makeScheduler();
    expect(() => open().add({ ...everyFiveMinutes, expression: 'soon' })).toThrow('invalid schedule');
    expect(() => open().add({ ...everyFiveMinutes, expression: '0 0 31 2 *' })).toThrow('never runs');
    expect(() => open().add({ ...everyFiveMinutes, timezone: 'Mars/Base' })).toThrow('invalid schedule');
  });
});

it('wakes the agent in its own session, where writes still need approval', async ({ expect }) => {
  const home = makeHome();
  const { api } = await startInProcess(home);
  const job = await api.call<CronJob>('POST', '/v1/cron', { expression: '* * * * * *', prompt: call('write_file', { path: 'report.txt', content: 'x' }) });
  const [run] = await until('the first run', async () => {
    const { runs } = await api.call<{ runs: CronRun[] }>('GET', `/v1/cron/${job.id}/runs`);
    return runs.length > 0 && runs;
  });
  await api.call('DELETE', `/v1/cron/${job.id}`);
  const session = new Session(api, run?.sessionId ?? '');
  expect(await session.settled()).toMatchObject({ status: 'waiting_approval', origin: { kind: 'cron', jobId: job.id, scheduledFor: run?.scheduledFor } });
  expect(home.read('report.txt')).toBeNull();
  const { sessions } = await api.call<{ sessions: SessionView[] }>('GET', '/v1/sessions');
  const { runs } = await api.call<{ runs: CronRun[] }>('GET', `/v1/cron/${job.id}/runs`);
  expect(sessions).toHaveLength(runs.length);
});

it('hides a secret that the title of a scheduled session would cut in half', async ({ expect }) => {
  const secret = 'dummy-secret-of-some-length';
  const home = makeHome({}, { DEMO: secret });
  const db = openDatabase(join(home.path, 'agentd.sqlite'));
  const before = new CronScheduler({ db, secrets: new Secrets({}), logger: { info: () => {}, error: () => {} }, wake: () => 'unused' });
  before.add({ expression: '* * * * * *', timezone: 'UTC', prompt: `${'x'.repeat(50)}${secret}` });
  db.close();
  const { api } = await startInProcess(home);
  const [session] = await until('the first run', async () => {
    const { sessions } = await api.call<{ sessions: SessionView[] }>('GET', '/v1/sessions');
    return sessions.length > 0 && sessions;
  });
  expect(session?.title).toBe(`Scheduled: ${'x'.repeat(50)}[redacted:`);
});
