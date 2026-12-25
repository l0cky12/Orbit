import type { AgentEvent, Decision, EventLog } from './events.js';

const PAGE = 1_000;

export type AuditEntry = { at: string; sessionId: string; callId: string; tool: string; decision: Decision; decidedBy: 'user' | 'rule'; reason: string; note: string };

type Seen = { tool: string; reason: string | null; deniedByUser: boolean };

/* The engine records a rule's allow as an approval_decided without a waiting_approval, and a rule's deny as a denied result that the user did not ask for. */
export function approvalHistory(events: Iterable<AgentEvent>): AuditEntry[] {
  const calls = new Map<string, Seen>();
  const entries: AuditEntry[] = [];
  for (const event of events) {
    if (!('callId' in event)) continue;
    const key = `${event.sessionId}/${event.callId}`;
    const seen = calls.get(key);
    const entry = (decision: Decision, decidedBy: AuditEntry['decidedBy'], note: string) =>
      seen && entries.push({ at: event.at, sessionId: event.sessionId, callId: event.callId, tool: seen.tool, decision, decidedBy, reason: seen.reason ?? '', note });
    if (event.kind === 'tool_call') calls.set(key, { tool: event.tool, reason: null, deniedByUser: false });
    if (event.kind === 'waiting_approval' && seen) seen.reason = event.reason;
    if (event.kind === 'approval_decided') {
      entry(event.decision, seen?.reason === null ? 'rule' : 'user', event.note);
      if (seen && event.decision === 'deny') seen.deniedByUser = true;
    }
    if (event.kind === 'tool_result' && event.status === 'denied' && seen && !seen.deniedByUser) entry('deny', 'rule', event.output);
  }
  return entries;
}

export function* everyEvent(log: EventLog): Generator<AgentEvent> {
  let after = 0;
  for (;;) {
    const page = log.readAll(after, PAGE);
    const last = page.at(-1);
    if (!last) return;
    yield* page;
    after = last.seq;
  }
}

const COLUMNS = ['at', 'sessionId', 'callId', 'tool', 'decision', 'decidedBy', 'reason', 'note'] as const satisfies readonly (keyof AuditEntry)[];

/* A leading = + - @, a full-width form of one, a tab or a line break makes a spreadsheet run the cell as a formula. */
function cell(value: string): string {
  const inert = /^[=+\-@\t\r\n\uFF1D\uFF0B\uFF0D\uFF20]/.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(inert) ? `"${inert.replaceAll('"', '""')}"` : inert;
}

export const toCsv = (entries: AuditEntry[]): string => [COLUMNS, ...entries.map((entry) => COLUMNS.map((column) => entry[column]))].map((row) => `${row.map(cell).join(',')}\r\n`).join('');
