import { readFileSync } from 'node:fs';
import { afterAll, beforeAll, expect, test, vi } from 'vitest';
import { Routines, Runs, type Routine, type RoutineDraft, type Schedule } from '../src/api/schema';
import { nextRunText, routineControls, scheduleText } from '../src/lib/when';
import { draftOf, isChanged, isComplete, isScheduleChanged, saveDraft } from '../src/routines/edit';
import { chooseRepeat, newSchedule, scheduleDraftOf, typeCron, writeSchedule, type ScheduleDraft } from '../src/routines/schedule-draft';
import { previewOf } from '../src/routines/schedule-preview';

const zone = 'America/Chicago';
const before = process.env.TZ;
beforeAll(() => void (process.env.TZ = zone));
afterAll(() => {
  if (before === undefined) delete process.env.TZ;
  else process.env.TZ = before;
});

const cron = (expression: string, timezone = zone): Schedule => ({ kind: 'cron', expression, timezone });
const every = (everySeconds: number): Schedule => ({ kind: 'interval', everySeconds });
const draft = (part: Partial<ScheduleDraft>): ScheduleDraft => ({ ...scheduleDraftOf(newSchedule()), ...part });
const thursday = new Date('2026-12-03T15:10:00Z');
const runsOf = (schedule: Schedule, now: Date, planned: Date | null = null) => {
  const preview = previewOf({ schedule }, now, planned);
  return 'problem' in preview ? preview.problem : preview.runs.map((run) => run.toISOString().slice(0, 16));
};

test.each<[string, Partial<ScheduleDraft>, Schedule]>([
  ['every day', { repeat: 'daily', time: '9:00 AM' }, cron('0 9 * * *')],
  ['weekdays', { repeat: 'weekdays', time: '14:30' }, cron('30 14 * * 1-5')],
  ['chosen days, in order', { repeat: 'days', time: '7:05 pm', days: [5, 1] }, cron('5 19 * * 1,5')],
  ['midnight', { repeat: 'daily', time: '12am' }, cron('0 0 * * *')],
  ['noon', { repeat: 'daily', time: ' 12:00 PM ' }, cron('0 12 * * *')],
  ['minutes', { repeat: 'interval', count: '45', unit: 'minute' }, every(2_700)],
  ['hours', { repeat: 'interval', count: '2', unit: 'hour' }, every(7_200)],
  ['a cron schedule', { repeat: 'advanced', advanced: cron(' 0 9 1 * * ') }, cron('0 9 1 * *')],
])('writes %s', (_, part, schedule) => {
  expect(writeSchedule(draft(part))).toEqual({ schedule });
});

test.each<[string, Partial<ScheduleDraft>, string]>([
  ...['', '9', '25:00', '9:60', '13:00 PM', '0:30 AM', 'noon'].map((time): [string, Partial<ScheduleDraft>, string] => [`the time "${time}"`, { repeat: 'daily', time }, 'Write a time, such as 9:00 AM or 14:30.']),
  ...['', '0', '1.5', '-2', 'two'].map((count): [string, Partial<ScheduleDraft>, string] => [`the count "${count}"`, { repeat: 'interval', count, unit: 'hour' }, 'Choose a whole number of hours, 1 or more.']),
  ['no days', { repeat: 'days', days: [] }, 'Choose at least one day.'],
  ['no cron schedule', { repeat: 'advanced', advanced: cron('  ') }, 'Write a cron schedule.'],
])('explains %s', (_, part, problem) => {
  expect(previewOf(writeSchedule(draft(part)), thursday)).toEqual({ problem });
});

test.each<[Schedule, Partial<ScheduleDraft>]>([
  [cron('0 9 * * *'), { repeat: 'daily', time: '9:00 AM' }],
  [cron('30 14 * * 1-5'), { repeat: 'weekdays', time: '2:30 PM' }],
  [cron('0 0 * * MON-FRI'), { repeat: 'weekdays', time: '12:00 AM' }],
  [cron('0 9 * * 7,3'), { repeat: 'days', days: [0, 3] }],
  [cron('0 9 * * sun,wed'), { repeat: 'days', days: [0, 3] }],
  [cron('0 9 * * TUE-THU'), { repeat: 'days', days: [2, 3, 4] }],
  [cron('0 9 * * 1,5-7'), { repeat: 'days', days: [0, 1, 5, 6] }],
  [every(5_400), { repeat: 'interval', count: '90', unit: 'minute' }],
  [every(86_400), { repeat: 'interval', count: '24', unit: 'hour' }],
])('opens %j on its own choice', (schedule, expected) => {
  expect(scheduleDraftOf(schedule)).toMatchObject(expected);
});

test.each([cron('0 9 1 * *'), cron('*/15 9-17 * * 1-5'), cron('0 0 9 * * *'), cron('99 9 * * *'), cron('0 9 * * 5-1'), cron('0 9 * * 1-5', 'Europe/Paris'), every(90)])(
  'opens %j in Advanced, unchanged',
  (schedule) => {
    const opened = scheduleDraftOf(schedule);
    expect(opened.repeat).toBe('advanced');
    expect(writeSchedule(opened)).toEqual({ schedule });
  },
);

test('Advanced starts with the chosen schedule and keeps one that only it can show', () => {
  const fromDays = chooseRepeat(draft({ repeat: 'days', time: '8:00 AM', days: [2] }), 'advanced');
  expect(writeSchedule(fromDays)).toEqual({ schedule: cron('0 8 * * 2') });
  const again = chooseRepeat({ ...chooseRepeat(fromDays, 'daily'), time: '6:00 AM' }, 'advanced');
  expect(writeSchedule(again)).toEqual({ schedule: cron('0 6 * * *') });
  const monthly = typeCron(fromDays, '0 9 1 * *');
  expect(writeSchedule(chooseRepeat(chooseRepeat(monthly, 'interval'), 'advanced'))).toEqual({ schedule: cron('0 9 1 * *') });
});

test('typing a cron schedule replaces an interval and keeps a time zone', () => {
  expect(writeSchedule(typeCron(scheduleDraftOf(every(90)), '0 8 1 * *'))).toEqual({ schedule: cron('0 8 1 * *') });
  expect(writeSchedule(typeCron(scheduleDraftOf(cron('0 9 1 * *', 'Europe/Paris')), '0 8 1 * *'))).toEqual({ schedule: cron('0 8 1 * *', 'Europe/Paris') });
});

test.each<[string, Schedule, string, string[]]>([
  ['weekdays', cron('0 9 * * 1-5'), '2026-12-03T15:00:00Z', ['2026-12-04T15:00', '2026-12-07T15:00', '2026-12-08T15:00', '2026-12-09T15:00', '2026-12-10T15:00']],
  ['chosen days', cron('30 14 * * 1,5'), '2026-12-03T15:00:00Z', ['2026-12-04T20:30', '2026-12-07T20:30', '2026-12-11T20:30', '2026-12-14T20:30', '2026-12-18T20:30']],
  ['an interval', every(7_200), '2026-12-03T15:10:00Z', ['2026-12-03T17:10', '2026-12-03T19:10', '2026-12-03T21:10', '2026-12-03T23:10', '2026-12-04T01:10']],
  ['9:00 when clocks go forward', cron('0 9 * * *'), '2027-03-12T16:00:00Z', ['2027-03-13T15:00', '2027-03-14T14:00']],
  ['2:30, which the change skips', cron('30 2 * * *'), '2027-03-13T12:00:00Z', ['2027-03-14T08:00', '2027-03-15T07:30']],
  ['1:30, which happens twice', cron('30 1 * * *'), '2026-10-31T12:00:00Z', ['2026-11-01T06:30', '2026-11-02T07:30']],
  ['another time zone', cron('0 9 * * 1-5', 'Europe/Paris'), '2026-12-03T15:00:00Z', ['2026-12-04T08:00']],
])('plans %s', (_, schedule, now, expected) => {
  const runs = runsOf(schedule, new Date(now));
  expect(runs).toHaveLength(5);
  expect(runs.slice(0, expected.length)).toEqual(expected);
});

test('an interval that did not change counts on from its planned run', () => {
  expect(runsOf(every(3_600), thursday, new Date('2026-12-03T15:30:00Z')).slice(0, 2)).toEqual(['2026-12-03T15:30', '2026-12-03T16:30']);
  expect(runsOf(every(3_600), thursday, new Date('2026-12-03T15:00:00Z')).slice(0, 1)).toEqual(['2026-12-03T16:10']);
});

test.each([
  [cron('99 9 * * *'), 'Invalid value for minute: 99'],
  [cron('nonsense'), 'This cron schedule doesn'],
  [cron('0 0 30 2 *'), 'This schedule never runs.'],
  [cron('0 9 * * *', 'Mars/Olympus'), 'the time zone Mars/Olympus'],
  [every(30), 'The shortest interval is 1 minute.'],
  [every(31_536_060), 'The longest interval is 365 days.'],
])('refuses %j', (schedule, problem) => {
  expect(runsOf(schedule, thursday)).toContain(problem);
});

test.each([
  [cron('0 9 * * 1-5'), 'Runs on weekdays at 9:00 AM'],
  [every(7_200), 'Runs every 2 hours'],
  [cron('0 9 1 * *'), 'Runs on the cron schedule 0 9 1 * *'],
])('sums up %j', (schedule, summary) => {
  expect(previewOf({ schedule }, thursday)).toMatchObject({ summary });
});

test('plans with the version of croner that agentd uses', () => {
  const versionIn = (lock: string) => JSON.parse(readFileSync(new URL(lock, import.meta.url), 'utf8')).packages['node_modules/croner'].version;
  expect(versionIn('../package-lock.json')).toBe(versionIn('../../../package-lock.json'));
});

const routine: Routine = { id: 'r1', title: 'Plan', prompt: 'Plan the day', schedule: every(7_200), paused: false, nextRunAt: '2026-12-03T16:00:00.000Z' } as Routine;
const fakeClient = () => ({
  createRoutine: vi.fn(async (made: RoutineDraft) => ({ ...routine, ...made })),
  updateRoutine: vi.fn(async (_id: string, change: Partial<RoutineDraft>) => ({ ...routine, ...change })),
});

test('a new routine needs a title and a prompt, and is sent whole', async () => {
  const empty = draftOf(null);
  expect([isChanged(empty, null), isComplete(empty), isComplete({ ...empty, title: 'Plan', prompt: '  ' })]).toEqual([false, false, false]);
  const filled = { ...empty, title: ' Plan ', prompt: ' Plan the day\n' };
  expect([isChanged(filled, null), isComplete(filled)]).toEqual([true, true]);
  const client = fakeClient();
  await saveDraft(client, filled, null);
  expect(client.createRoutine).toHaveBeenCalledWith({ title: 'Plan', prompt: 'Plan the day', schedule: cron('0 9 * * 1-5') });
});

test('start paused is sent at creation and editing never changes the saved pause state', async () => {
  const client = fakeClient();
  const draft = { ...draftOf(routine), startPaused: true, botId: 'pip' };
  const created = await saveDraft(client, draft, null);
  expect(client.createRoutine).toHaveBeenCalledWith(expect.objectContaining({ paused: true, botId: 'pip' }));
  await saveDraft(client, { ...draftOf(created), title: 'Updated' }, created);
  expect(client.updateRoutine).toHaveBeenCalledWith(created.id, { title: 'Updated' });
});

test('spaces around the title or prompt are not a change', () => {
  const opened = draftOf(routine);
  expect(isChanged({ ...opened, title: 'Plan ', prompt: ' Plan the day\n' }, routine)).toBe(false);
});

test('an edit sends only what changed', async () => {
  const opened = draftOf(routine);
  expect(isChanged(opened, routine)).toBe(false);
  const client = fakeClient();
  await saveDraft(client, { ...opened, title: 'Plan it' }, routine);
  await saveDraft(client, { ...opened, when: { ...opened.when, count: '3' } }, routine);
  expect(client.updateRoutine.mock.calls).toEqual([
    ['r1', { title: 'Plan it' }],
    ['r1', { schedule: every(10_800) }],
  ]);
});

test('edits change-only alerts independently of the schedule', async () => {
  const client = fakeClient();
  const draft = { ...draftOf(routine), changeAlerts: true };
  expect(isChanged(draft, routine)).toBe(true);
  const enabled = await saveDraft(client, draft, routine);
  const [loaded] = Routines.parse({ routines: [{ ...enabled, comparisonValue: 'OK' }] }).routines;
  expect(loaded).toMatchObject({ changeAlerts: true, comparisonValue: 'OK' });
  await saveDraft(client, { ...draftOf(enabled), changeAlerts: false }, enabled);
  expect(client.updateRoutine.mock.calls).toEqual([['r1', { changeAlerts: true }], ['r1', { changeAlerts: false }]]);
});

test('another way to write the same schedule is not a change', () => {
  const { when } = draftOf(routine);
  expect(isScheduleChanged({ ...when, count: '120', unit: 'minute' }, routine)).toBe(false);
  expect(isScheduleChanged(chooseRepeat(when, 'advanced'), routine)).toBe(false);
  expect(isScheduleChanged({ ...when, count: '' }, routine)).toBe(true);
});

test('a schedule that cannot be written is not sent', async () => {
  const client = fakeClient();
  const { when } = draftOf(routine);
  await expect(saveDraft(client, { ...draftOf(routine), when: { ...when, count: '0' } }, routine)).rejects.toThrow('whole number');
  expect(client.updateRoutine).not.toHaveBeenCalled();
});

test('only a Home event routine hides the schedule switch and explains how to run it', () => {
  const schedule = { kind: 'event', source: { kind: 'webhook', signing: 'standard' }, filter: [], cooldownSeconds: 0, maxRunsPerHour: 10 };
  const [moved] = Routines.parse({ routines: [{ ...routine, paused: true, schedule, nextRunAt: null }] }).routines;
  if (!moved) throw new Error('no routine');
  expect(routineControls(moved, true)).toEqual({
    canToggle: false,
    status: 'Paused. Event triggers stay on the original computer. You can still use Run now.',
  });
  expect(routineControls(moved, false)).toEqual({ canToggle: true, status: 'Paused' });
  expect(routineControls({ ...routine, paused: true }, true)).toEqual({ canToggle: true, status: 'Paused' });
});

test('shows a routine that starts on events, and saves its text without touching the events', async () => {
  const event = { kind: 'event', source: { kind: 'github', repository: 'ana/site', topics: ['issue'] }, filter: [], cooldownSeconds: 0, maxRunsPerHour: 10 };
  const [routine] = Routines.parse({ routines: [{ id: 'r1', title: 'Triage', prompt: 'Look', schedule: event, paused: false, nextRunAt: null }] }).routines;
  if (!routine) throw new Error('no routine');
  expect([scheduleText(routine.schedule), nextRunText(routine), nextRunText({ ...routine, paused: true })]).toEqual(['On GitHub events', 'Waiting for the next event', 'Paused']);
  expect(Runs.safeParse({ runs: [{ id: 't', sessionId: 's', trigger: 'event', startedAt: '2030-01-01T00:00:00Z', outcome: 'completed', reason: '' }] }).success).toBe(true);
  expect(isChanged(draftOf(routine), routine)).toBe(false);
  const client = fakeClient();
  await saveDraft(client, { ...draftOf(routine), prompt: 'Look twice' }, routine);
  expect(client.updateRoutine).toHaveBeenCalledWith('r1', { prompt: 'Look twice' });
});
