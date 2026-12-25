#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { parseArgs } from 'node:util';
import { createBackup, renderBackup, renderRestore, restore } from './cli-backup.js';
import { completionScript } from './cli-completions.js';
import { readStatus, renderDoctor, renderStatus, runDoctor } from './cli-health.js';
import { findLogFile, readLogLines } from './cli-logs.js';
import { ApiClient } from './client.js';
import { defaultHome } from './config.js';
import type { CronJob, CronRun } from './cron.js';
import type { DecideResult, PendingApproval, SessionView } from './engine.js';
import type { AgentEvent } from './events.js';
import { errorMessage } from './logger.js';
import type { Memory } from './memory.js';
import { composeSkill, parseSkill } from './skills/skill-file.js';
import { renderSkills, type Skill, type SkillList } from './skills/skills.js';

const USAGE = `Usage: agentctl <command>

  new [title]                          create a session and print its id
  send <session> <text>                send a message and follow the turn
  watch [session]                      follow the events of one session, or of all
  sessions                             list sessions
  approvals                            list calls that wait for a decision
  approve <session> <call> [note]      approve a call and follow the turn
  deny <session> <call> [note]         deny a call and follow the turn
  cron add <schedule> <prompt> [--timezone <name>]
  cron list | cron runs <job> | cron remove <job>
  memory list | memory search <text>   either takes [--category <name>] [--subject <name>]
  memory add <fact> [--category <name>] [--subject <name>]
  memory remove <id>
  skill list | skill show <slug> | skill remove <slug>
  skill save <slug> <file>             save a SKILL.md file as a skill, or replace the skill
  doctor [--json]                      check the setup, and print a fix for each problem
  status [--json]                      show whether the daemon runs, and what it holds
  logs [--follow] [--lines <n>] [--file <path>]
                                       print the daemon log without secrets, the newest 100 lines by default
  completion <bash|zsh|fish>           print a completion script for the shell
  backup [file] [--json]               save the database and the skills in one file, without secrets
  restore <file> [--dry-run] [--json]  check a backup, then restore it while agentd is stopped

A memory category is user_profile, world, behavior or workstream.
Set AGENTD_HOME to use a daemon home other than ~/.agentd.
`;

const UNPRINTABLE = /(?![\n\t])[\p{Cc}\p{Cf}\u2028\u2029]/gu;

const visible = (text: string) =>
  text.replace(UNPRINTABLE, (character) => Array.from({ length: character.length }, (_, index) => `\\u${character.charCodeAt(index).toString(16).padStart(4, '0')}`).join(''));

const print = (line: string) => void process.stdout.write(`${visible(line)}\n`);

// A reader such as head closes the pipe once it has enough, and that is no failure.
process.stdout.on('error', (error: NodeJS.ErrnoException) => {
  if (error.code !== 'EPIPE') throw error;
  process.exit(0);
});

function describe(event: AgentEvent): string | null {
  switch (event.kind) {
    case 'turn_started':
      return `> ${event.text}`;
    case 'turn_steered':
      return `> ${event.text}`;
    case 'assistant_message':
      return event.content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])).join('\n') || null;
    case 'tool_call':
      return `[call ${event.callId}] ${event.tool} ${JSON.stringify(event.input)}`;
    case 'waiting_approval':
      return `[needs approval] ${event.reason}. Run: agentctl approve ${event.sessionId} ${event.callId}`;
    case 'approval_decided':
      return `[${event.decision === 'approve' ? 'approved' : 'denied'}] ${event.callId}`;
    case 'tool_result':
      return `[${event.status}] ${event.output}`;
    case 'turn_ended':
      return event.status === 'failed' ? `[turn failed] ${event.reason}` : '[turn completed]';
    case 'session_created':
    case 'segment_started':
    case 'tool_started':
    case 'request_rejected':
      return null;
    default:
      return event satisfies never;
  }
}

const COMMAND_GROUPS = new Set(['cron', 'memory', 'skill']);
const skillPath = (slug: string) => `/v1/skills/${encodeURIComponent(slug)}`;
const sessionPath = (sessionId: string) => `/v1/sessions/${encodeURIComponent(sessionId)}`;
const getSession = (api: ApiClient, sessionId: string) => api.call<SessionView>('GET', sessionPath(sessionId));

async function follow(api: ApiClient, sessionId: string, after: number): Promise<void> {
  const before = await getSession(api, sessionId);
  if (before.status !== 'running' && before.lastSeq <= after) return;
  const stop = new AbortController();
  for await (const event of api.events(sessionId, after, stop.signal)) {
    const line = describe(event);
    if (line !== null) print(line);
    if (event.kind === 'turn_ended') {
      if (event.status === 'failed') process.exitCode = 1;
      break;
    }
    const session = await getSession(api, sessionId);
    if (session.status === 'waiting_approval' && session.lastSeq === event.seq) break;
  }
  stop.abort();
}

async function decide(api: ApiClient, sessionId: string, callId: string, decision: 'approve' | 'deny', note = ''): Promise<void> {
  const { lastSeq } = await getSession(api, sessionId);
  const { result } = await api.call<{ result: DecideResult }>('POST', `${sessionPath(sessionId)}/approvals/${encodeURIComponent(callId)}`, { decision, note });
  if (result === 'already_decided') print(`[already ${decision === 'approve' ? 'approved' : 'denied'}] ${callId}`);
  await follow(api, sessionId, lastSeq);
}

const describeMemory = ({ id, category, subject, text }: Memory) => `${id}  [${category}] ${subject ? `${subject}: ` : ''}${text}`;

type Options = { timezone?: string | undefined; category?: string | undefined; subject?: string | undefined };

async function run(api: ApiClient, positionals: string[], { timezone, category, subject }: Options): Promise<void> {
  const [command, first, second, third] = positionals;
  const need = (value: string | undefined): string => {
    if (value === undefined) throw new Error(`missing argument\n\n${USAGE}`);
    return value;
  };
  const about = { ...(category === undefined ? {} : { category }), ...(subject === undefined ? {} : { subject }) };
  switch (command !== undefined && COMMAND_GROUPS.has(command) ? `${command} ${first ?? ''}` : command) {
    case 'new':
      return print((await api.call<SessionView>('POST', '/v1/sessions', { title: first ?? '' })).id);
    case 'send': {
      const sessionId = need(first);
      const text = need(second);
      const { lastSeq } = await getSession(api, sessionId);
      await api.call('POST', `${sessionPath(sessionId)}/messages`, { text, turnId: randomUUID() });
      return follow(api, sessionId, lastSeq);
    }
    case 'watch':
      for await (const event of api.events(first ?? null)) print(JSON.stringify(event));
      return;
    case 'sessions':
      for (const session of (await api.call<{ sessions: SessionView[] }>('GET', '/v1/sessions')).sessions) print(`${session.id}  ${session.status}  ${session.title}`);
      return;
    case 'approvals':
      for (const call of (await api.call<{ approvals: PendingApproval[] }>('GET', '/v1/approvals')).approvals) {
        print(`${call.sessionId} ${call.callId}  ${call.reason}: ${call.tool} ${JSON.stringify(call.input)}`);
      }
      return;
    case 'approve':
    case 'deny':
      return decide(api, need(first), need(second), command === 'approve' ? 'approve' : 'deny', third);
    case 'cron add': {
      const job = await api.call<CronJob>('POST', '/v1/cron', { expression: need(second), prompt: need(third), ...(timezone === undefined ? {} : { timezone }) });
      return print(`${job.id}  next run ${job.nextRunAt}`);
    }
    case 'cron list':
      for (const job of (await api.call<{ jobs: CronJob[] }>('GET', '/v1/cron')).jobs) print(`${job.id}  ${job.expression} (${job.timezone})  next ${job.nextRunAt}  ${job.prompt}`);
      return;
    case 'cron runs':
      for (const cronRun of (await api.call<{ runs: CronRun[] }>('GET', `/v1/cron/${encodeURIComponent(need(second))}/runs`)).runs) print(`${cronRun.scheduledFor}  session ${cronRun.sessionId}`);
      return;
    case 'cron remove':
      await api.call('DELETE', `/v1/cron/${encodeURIComponent(need(second))}`);
      return;
    case 'memory list':
    case 'memory search': {
      const filter = new URLSearchParams({ ...about, ...(first === 'search' ? { query: need(second) } : {}) });
      for (const memory of (await api.call<{ memories: Memory[] }>('GET', `/v1/memories?${filter}`)).memories) print(describeMemory(memory));
      return;
    }
    case 'memory add':
      return print(describeMemory(await api.call<Memory>('POST', '/v1/memories', { text: need(second), ...about })));
    case 'memory remove':
      await api.call('DELETE', `/v1/memories/${encodeURIComponent(need(second))}`);
      return;
    case 'skill list':
      return print(renderSkills(await api.call<SkillList>('GET', '/v1/skills')));
    case 'skill show': {
      const { name, description, instructions, files } = await api.call<Skill>('GET', skillPath(need(second)));
      print(composeSkill({ name, description, instructions }).trimEnd());
      if (files.length > 0) process.stderr.write(`Helper files: ${visible(files.join(', '))}\n`);
      return;
    }
    case 'skill save': {
      const path = skillPath(need(second));
      const { name, description, instructions } = parseSkill(readFileSync(need(third), 'utf8'));
      await api.call('PUT', path, { name, description, instructions });
      return;
    }
    case 'skill remove':
      await api.call('DELETE', skillPath(need(second)));
      return;
    default:
      throw new Error(USAGE);
  }
}

const OPTIONS = {
  timezone: { type: 'string' },
  category: { type: 'string' },
  subject: { type: 'string' },
  json: { type: 'boolean', default: false },
  follow: { type: 'boolean', default: false },
  lines: { type: 'string', default: '100' },
  file: { type: 'string' },
  'dry-run': { type: 'boolean', default: false },
  help: { type: 'boolean', short: 'h' },
} as const;

const parse = () => parseArgs({ allowPositionals: true, options: OPTIONS });
type Values = ReturnType<typeof parse>['values'];
type WithoutDaemon = (home: string, args: string[], values: Values) => Promise<void>;

function lineCount(text: string): number {
  if (!/^[1-9]\d*$/.test(text)) throw new Error(`--lines must be a whole number above 0, not ${JSON.stringify(text)}`);
  return Number(text);
}

const report = (json: boolean, value: unknown, text: string) => print(json ? JSON.stringify(value, null, 2) : text);

const WITHOUT_DAEMON = new Map<string, WithoutDaemon>([
  [
    'doctor',
    async (home, _, { json }) => {
      const doctor = await runDoctor(home);
      report(json, doctor, renderDoctor(doctor));
      process.exitCode = doctor.ok ? 0 : 1;
    },
  ],
  [
    'status',
    async (home, _, { json }) => {
      const status = await readStatus(home);
      report(json, status, renderStatus(status));
      process.exitCode = status.state === 'running' ? 0 : 1;
    },
  ],
  [
    'logs',
    async (home, _, { follow, lines, file }) => {
      for await (const line of readLogLines(findLogFile(home, file), { home, lines: lineCount(lines), follow })) print(line);
    },
  ],
  ['completion', async (_, [shell]) => void process.stdout.write(completionScript(shell))],
  [
    'backup',
    async (home, [file], { json }) => {
      const backup = createBackup(home, file);
      report(json, backup, renderBackup(backup));
    },
  ],
  [
    'restore',
    async (home, [file], { json, 'dry-run': dryRun }) => {
      const outcome = restore(home, file, { dryRun });
      report(json, outcome, renderRestore(outcome));
      process.exitCode = outcome.state === 'invalid' ? 1 : 0;
    },
  ],
]);

try {
  const { values, positionals } = parse();
  const [command = '', ...rest] = positionals;
  const home = defaultHome();
  const withoutDaemon = WITHOUT_DAEMON.get(command);
  if (values['dry-run'] && command !== 'restore') throw new Error('only agentctl restore takes --dry-run');
  if (values.help) process.stdout.write(USAGE);
  else if (withoutDaemon) await withoutDaemon(home, rest, values);
  else await run(ApiClient.fromHome(home), positionals, values);
} catch (error) {
  process.stderr.write(`agentctl: ${visible(errorMessage(error))}\n`);
  process.exitCode = 1;
}
