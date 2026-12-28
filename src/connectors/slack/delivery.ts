import type { Db } from '../../db.js';
import { blankSystemPrompt } from '../../engine.js';
import type { AgentEvent, EventLog } from '../../events.js';
import { isToolUse } from '../../provider.js';
import type { Routines } from '../../routines/routines.js';
import { plainName } from './directory.js';
import { MAX_POST_LENGTH } from './tools.js';
import type { Channel, Workspace } from './workspaces.js';

const LINE = /^[ \t]*deliver to slack:[ \t]*(#?[\w.-]+)(?:[ \t]+in[ \t]+([\w.-]+))?[ \t]*$/im;
const HELD = 'an event from Slack started the run, and it knew your memory, your skills or the names of your secrets, or used a tool without asking you. Read the reply in Skydocked.';
const CHANGED = 'the instructions of the routine changed while it ran. Read the reply in Skydocked.';
const GONE = 'its channel is no longer on the delivery list of a connected Slack workspace. Read the reply in Skydocked.';
const CUT = '\n_The reply was cut here. Skydocked has all of it._';

type Target = { workspace: Workspace; channel: Channel };

/** Finds the channel that the user named in the instructions of a routine. Only a channel on the delivery list of a workspace counts. */
export function deliveryTarget(prompt: string, workspaces: Workspace[]): Target | { problem: string } | null {
  const [, wanted, host] = LINE.exec(prompt) ?? [];
  if (wanted === undefined) return null;
  const name = plainName(wanted);
  const found = workspaces
    .filter((workspace) => host === undefined || workspace.host === host || workspace.host.split('.')[0] === host)
    .flatMap((workspace) => workspace.deliverTo.filter((channel) => channel.id === wanted || channel.name === name).map((channel) => ({ workspace, channel })));
  const [target, another] = found;
  if (!target) return { problem: `${wanted} is not on the delivery list of a connected Slack workspace` };
  if (another) return { problem: `${wanted} is on the delivery list of several workspaces; add "in" and the name of one, such as "in ${target.workspace.host.split('.')[0]}"` };
  return target;
}

/** Escapes what Slack reads as a command, so a reply cannot notify a whole channel or hide the address of a link. */
export function toSlackText(reply: string): string {
  const text = reply
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replace(/\*\*(?=\S)(.+?)(?<=\S)\*\*/g, '*$1*')
    .replace(/^#{1,6} +(.+)$/gm, '*$1*');
  return text.length <= MAX_POST_LENGTH ? text : `${text.slice(0, MAX_POST_LENGTH - CUT.length).replace(/&[a-z]{0,3}$/, '')}${CUT}`;
}

/** Only the last message is the reply. One that calls a tool is a note, also when the tool ends the run with a question for the user. */
function replyOf(events: AgentEvent[], turnId: string): string {
  const last = events.findLast((event) => event.kind === 'assistant_message' && event.turnId === turnId);
  if (last?.kind !== 'assistant_message' || last.content.some(isToolUse)) return '';
  return last.content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])).join('').trim();
}

/** Whoever wrote an event could talk the model into telling what it knows, so its reply is public only if the model saw nothing that the user did not approve. */
function couldTell(events: AgentEvent[], turnId: string): boolean {
  const created = events[0];
  if (created?.kind !== 'session_created') return true;
  const blank = blankSystemPrompt(created.origin);
  const asked = new Set(events.flatMap((event) => (event.kind === 'waiting_approval' ? [event.callId] : [])));
  return events.some((event) => {
    if (event.kind === 'segment_started') return Boolean(event.memory) || event.system !== blank;
    if (event.kind === 'turn_started') return Boolean(event.memory);
    return event.kind === 'tool_call' && event.turnId === turnId && event.access !== 'rejected' && !asked.has(event.callId);
  });
}

const LOST = 'Skydocked stopped while it posted the reply of a routine. Look in Slack if it arrived. The reply is also in Skydocked.';

export const NOT_SENT = 'The last routine delivery did not reach Slack:';
export const UNSURE = 'Slack did not confirm the last routine delivery. Look in Slack if it arrived. The reply is also in Skydocked.';
export const UNPLANNED = 'Skydocked could not save where the reply of a routine goes, so that reply stays in Skydocked.';

/** A post that was cut off may have reached Slack, so nothing posts it again. The user has to look. */
export const cutOffDelivery = (db: Db): string | null => (db.prepare('DELETE FROM deliveries WHERE is_posting = 1').run().changes > 0 ? LOST : null);
export const settleDelivery = (db: Db, sessionId: string): void => void db.prepare('DELETE FROM deliveries WHERE session_id = ?').run(sessionId);
export const plannedDeliveries = (db: Db): string[] => db.prepare<[], string>('SELECT session_id FROM deliveries WHERE is_posting = 0').pluck().all();

type Destination = { workspace: string; channel: string } | { problem: string };
type Planned = { turnId: string; routine: string; prompt: string; destination: string };
type Deps = { db: Db; events: EventLog; routines: Routines; workspaces: Workspace[] };

/** Records what a run may deliver, and where, when it starts. A later edit can stop that delivery, but cannot add one or send it elsewhere. */
export function planDelivery(sessionId: string, { db, events, routines, workspaces }: Deps): void {
  const [created] = events.read(sessionId, 0, 1);
  if (created?.kind !== 'session_created' || (created.origin.kind !== 'cron' && !(created.origin.kind === 'trigger' && created.origin.source === 'slack'))) return;
  if (routines.isRestricted(created.origin.jobId)) return;
  const routine = routines.get(created.origin.jobId);
  const target = routine && deliveryTarget(routine.prompt, workspaces);
  if (!target) return;
  const soFar = events.read(sessionId);
  const started = soFar.find((event) => event.kind === 'turn_started');
  if (started?.kind !== 'turn_started' || soFar.some(({ kind }) => kind === 'assistant_message' || kind === 'turn_ended')) return;
  // The text of an event follows the instructions.
  if (started.text !== routine.prompt && !started.text.startsWith(`${routine.prompt}\n\n`)) return;
  const destination: Destination = 'problem' in target ? target : { workspace: target.workspace.id, channel: target.channel.id };
  db.prepare('INSERT OR IGNORE INTO deliveries (session_id, turn_id, routine, prompt, destination) VALUES (?, ?, ?, ?, ?)').run(sessionId, started.turnId, routine.id, routine.prompt, JSON.stringify(destination));
}

type Delivery = { workspace: string; channel: string; text: string } | { problem: string };

/** Answers what a session has to deliver now that its run has ended, and claims it, so no reply is posted twice. Until the tokens of the workspace are loaded, the delivery stays planned. */
export function claimDelivery(sessionId: string, deps: Deps & { isLoaded(workspace: string): boolean }): Delivery | null {
  const planned = deps.db.prepare<[string], Planned>('SELECT turn_id AS turnId, routine, prompt, destination FROM deliveries WHERE session_id = ? AND is_posting = 0').get(sessionId);
  if (!planned) return null;
  const events = deps.events.read(sessionId);
  const end = events.findIndex((event) => event.kind === 'turn_ended' && event.turnId === planned.turnId);
  const ended = events[end];
  if (ended?.kind !== 'turn_ended') return null;
  // What follows the run in its session is a chat with the user.
  const run = events.slice(0, end);
  const reply = ended.status === 'completed' ? replyOf(run, planned.turnId) : '';
  if (reply === '') {
    settleDelivery(deps.db, sessionId);
    return null;
  }
  const delivery = decide(planned, run, reply, deps);
  if ('workspace' in delivery && !deps.isLoaded(delivery.workspace)) return null;
  deps.db.prepare('UPDATE deliveries SET is_posting = 1 WHERE session_id = ?').run(sessionId);
  return delivery;
}

function decide({ turnId, routine, prompt, destination }: Planned, run: AgentEvent[], reply: string, { routines, workspaces }: Deps): Delivery {
  if (routines.get(routine)?.prompt !== prompt) return { problem: CHANGED };
  const to = JSON.parse(destination) as Destination;
  if ('problem' in to) return to;
  if (!workspaces.some(({ id, deliverTo }) => id === to.workspace && deliverTo.some((channel) => channel.id === to.channel))) return { problem: GONE };
  if (routines.run(routine, turnId)?.trigger === 'event' && couldTell(run, turnId)) return { problem: HELD };
  return { ...to, text: toSlackText(reply) };
}
