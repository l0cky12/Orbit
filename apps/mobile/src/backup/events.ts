import type { AgentEvent } from '../api/schema';
import { field, oneLine, visible } from '../lib/calls';
import { workerLine, type Source } from '../rooms/source';
import type { Item, ItemOf } from './items';

const GAP_MS = 30 * 60_000;
const SHOWN_OUTPUT = 600;
const QUOTE = /^> (.+)\n\n([\s\S]+)$/;
const RUNNING = [{ label: 'Running', active: true }];
const OUTCOME = { ok: 'Done', error: 'Failed', denied: 'Denied', interrupted: 'Interrupted', cancelled: 'Stopped' } as const;

function describe(tool: string, input: unknown): { title: string; app: string } {
  const path = field(input, 'path');
  const slug = field(input, 'slug');
  switch (tool) {
    case 'read_file':
      return { title: `Read ${path}`, app: 'page' };
    case 'list_files':
      return { title: path ? `List the files in ${path}` : 'List files', app: 'page' };
    case 'write_file':
      return { title: `Write ${path}`, app: 'edit' };
    case 'run_command':
      return { title: `Run ${`${field(input, 'program')} ${field(input, 'args')}`.trim()}`, app: 'terminal' };
    case 'remember':
    case 'memory_write':
      return { title: 'Remember this', app: 'star' };
    case 'memory_forget':
      return { title: 'Forget a saved fact', app: 'star' };
    case 'memory_recall':
      return { title: 'Search memory', app: 'star' };
    case 'skill_list':
      return { title: 'List skills', app: 'page' };
    case 'skill_load':
      return { title: `Read the skill ${slug}`, app: 'page' };
    case 'skill_save':
      return { title: `Save the skill ${slug}`, app: 'edit' };
    case 'skill_delete':
      return { title: `Delete the skill ${slug}`, app: 'page' };
    default:
      return { title: `Use ${oneLine(tool)}`, app: 'apps' };
  }
}

function userMessage(seq: number, text: string): Item {
  const [, replyTo, md] = QUOTE.exec(text) ?? [];
  const message = { id: `t${seq}`, kind: 'text', from: 'user' } as const;
  return replyTo && md ? { ...message, md, replyTo } : { ...message, md: text };
}

/** A turn that the user did not write is not a message of the user. */
function otherMessage(seq: number, from: Source, md: string): Item {
  if (from.kind === 'subagent') return { id: `t${seq}`, kind: 'note', label: workerLine(from) };
  return { id: `t${seq}`, kind: 'text', from: 'bot', md, author: from.kind === 'teammate' ? from.name : 'Another source' };
}

const runOf = (callId: string) => `${callId}:run`;

/**
 * Copies `addEvents` in app/src/native/events.ts, item ids included, so that a backup from the phone and one from the desktop
 * hold the same conversation.
 */
export function itemsOf(events: readonly AgentEvent[]): Item[] {
  const items: Item[] = [];
  const places = new Map<string, number>();
  let lastAt = 0;

  const add = (item: Item) => void places.set(`${item.kind} ${item.id}`, items.push(item) - 1);
  const placeOf = (kind: Item['kind'], id: string) => places.get(`${kind} ${id}`) ?? -1;
  const find = <K extends Item['kind']>(kind: K, id: string) => items[placeOf(kind, id)] as ItemOf<K> | undefined;
  const edit = <K extends Item['kind']>(kind: K, id: string, change: (item: ItemOf<K>) => Partial<ItemOf<K>>) => {
    const item = find(kind, id);
    if (item) items[placeOf(kind, id)] = { ...item, ...change(item) };
  };

  for (const event of events) {
    const at = Date.parse(event.at);
    switch (event.kind) {
      case 'turn_started':
        if (at - lastAt > GAP_MS) add({ id: `time${event.seq}`, kind: 'time', label: new Date(at).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit' }), at });
        add(event.from ? otherMessage(event.seq, event.from, event.text) : userMessage(event.seq, event.text));
        break;
      case 'assistant_message': {
        const md = event.content.flatMap(({ type, text }) => (type === 'text' && text?.trim() ? [text] : [])).join('\n\n');
        if (md) add({ id: `t${event.seq}`, kind: 'text', from: 'bot', md });
        break;
      }
      case 'tool_call': {
        const { title, app } = describe(event.tool, event.input);
        const tool = { id: event.callId, kind: 'tool', at, title, app } as const;
        if (event.access === 'needs_approval') {
          const detail = visible(JSON.stringify(event.input, null, 2) ?? '');
          add({ id: event.callId, kind: 'approval', at, app: 'This computer', icon: app, state: 'open', title, detail, rule: title, expanded: true });
        } else if (event.access === 'rejected') add({ ...tool, state: 'done', took: 'Blocked', steps: [] });
        else add({ ...tool, state: 'running', steps: [{ label: 'Waiting' }] });
        break;
      }
      case 'waiting_approval':
        edit('approval', event.callId, () => ({ body: event.reason }));
        break;
      case 'approval_decided':
        edit('approval', event.callId, () => ({ state: event.decision === 'approve' ? 'allowed' : 'denied' }));
        break;
      case 'tool_started': {
        const approval = find('approval', event.callId);
        if (approval) add({ id: runOf(event.callId), kind: 'tool', at, title: approval.title, app: approval.icon, state: 'running', steps: RUNNING });
        edit('tool', event.callId, () => ({ steps: RUNNING }));
        break;
      }
      case 'tool_result': {
        const { callId, status } = event;
        const output = event.output.trim();
        const label = (output.length > SHOWN_OUTPUT ? `${output.slice(0, SHOWN_OUTPUT)}…` : output) || OUTCOME[status];
        for (const id of [callId, runOf(callId)]) {
          edit('tool', id, ({ took }) => ({ state: 'done', took: took ?? OUTCOME[status], steps: [{ label, done: status === 'ok' }] }));
        }
        edit('approval', callId, ({ state }) => (state === 'open' ? { state: status === 'cancelled' ? 'stopped' : 'denied' } : {}));
        break;
      }
      case 'turn_ended':
        if (event.status !== 'completed') add({ id: `end${event.seq}`, kind: 'note', label: event.status === 'cancelled' ? 'Stopped' : `This turn failed. ${event.reason}` });
        break;
    }
    lastAt = at;
  }
  return items;
}
