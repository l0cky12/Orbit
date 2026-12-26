import type { Db } from '../../db.js';
import { BLANK_SYSTEM_PROMPT } from '../../engine.js';
import type { AgentEvent, EventLog } from '../../events.js';
import type { Routines } from '../../routines/routines.js';
import { plainName } from './directory.js';
import { MAX_POST_LENGTH } from './tools.js';
import type { Channel, Workspace } from './workspaces.js';

const LINE = /^[ \t]*deliver to slack:[ \t]*(#?[\w.-]+)(?:[ \t]+in[ \t]+([\w.-]+))?[ \t]*$/im;
const HELD = 'an event from Slack started the run, and it knew your memory, your skills or the names of your secrets, or used a tool without asking you. Read the reply in Orbit.';
const CHANGED = 'the instructions of the routine changed while it ran. Read the reply in Orbit.';
const CUT = '\n_The reply was cut here. Orbit has all of it._';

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

function replyOf(events: AgentEvent[], turnId: string): string {
  const said = events.flatMap((event) => (event.kind === 'assistant_message' && event.turnId === turnId ? [event.content.flatMap((block) => (block.type === 'text' ? [String(block.text)] : [])).join('').trim()] : []));
  return said.findLast((text) => text !== '') ?? '';
}

/** Whoever wrote an event could talk the model into telling what it knows, so its reply is public only if the model saw nothing that the user did not approve. */
function couldTell(events: AgentEvent[], turnId: string): boolean {
  const asked = new Set(events.flatMap((event) => (event.kind === 'waiting_approval' ? [event.callId] : [])));
  return events.some((event) => {
    if (event.kind === 'segment_started') return Boolean(event.memory) || event.system !== BLANK_SYSTEM_PROMPT;
    if (event.kind === 'turn_started') return Boolean(event.memory);
    return event.kind === 'tool_call' && event.turnId === turnId && event.access !== 'rejected' && !asked.has(event.callId);
  });
}

const LOST = 'Orbit stopped while it posted the reply of a routine. Look in Slack if it arrived. The reply is also in Orbit.';

/** A post that was cut off may have reached Slack, so nothing posts it again. The user has to look. */
export const cutOffDelivery = (db: Db): string | null => (db.prepare('UPDATE deliveries SET is_settled = 1 WHERE is_settled = 0').run().changes > 0 ? LOST : null);
export const settleDelivery = (db: Db, turnId: string): void => void db.prepare('UPDATE deliveries SET is_settled = 1 WHERE turn_id = ?').run(turnId);

type Delivery = { turnId: string; to: (Target & { text: string }) | { problem: string } };

/** Answers what a session that just changed has to deliver, and claims it, so no reply is posted twice. */
export function claimDelivery(sessionId: string, deps: { db: Db; events: EventLog; routines: Routines; workspaces: Workspace[] }): Delivery | null {
  const [created] = deps.events.read(sessionId, 0, 1);
  if (created?.kind !== 'session_created' || created.origin.kind !== 'cron') return null;
  const routine = deps.routines.get(created.origin.jobId);
  const target = routine && deliveryTarget(routine.prompt, deps.workspaces);
  if (!target) return null;
  const events = deps.events.read(sessionId);
  const ended = events.at(-1);
  if (ended?.kind !== 'turn_ended' || ended.status !== 'completed') return null;
  // A later message in the same session is a chat with the user, and only the run itself has the ID of a run.
  const run = deps.routines.run(routine.id, ended.turnId);
  const started = events.find((event) => event.kind === 'turn_started' && event.turnId === ended.turnId);
  if (!run || started?.kind !== 'turn_started') return null;
  // Only the instructions that started this run can make its reply public. The text of an event follows them.
  const isUnchanged = run.trigger === 'event' ? started.text.startsWith(`${routine.prompt}\n\n`) : started.text === routine.prompt;
  if (!isUnchanged && !LINE.test(started.text)) return null;
  const reply = replyOf(events, ended.turnId);
  if (reply === '') return null;
  const isNew = deps.db.prepare('INSERT OR IGNORE INTO deliveries (turn_id, at) VALUES (?, ?)').run(ended.turnId, ended.at).changes > 0;
  if (!isNew) return null;
  if (!isUnchanged) return { turnId: run.id, to: { problem: CHANGED } };
  if (run.trigger === 'event' && couldTell(events, ended.turnId)) return { turnId: run.id, to: { problem: HELD } };
  return { turnId: run.id, to: 'problem' in target ? target : { ...target, text: toSlackText(reply) } };
}
