import type { Session } from '../api/schema';
import { chipOf, tintIndex } from '../rooms/room';
import type { Agent, RoomSummary } from '../rooms/schema';
import { plain, type Preview } from './preview';
import type { Look, Looks } from './schema';

export type Face = { color: string; shape: string; photo: string | undefined; spare: number };
export type Status = 'Not sent' | 'Draft' | 'Needs you' | 'Working' | 'Idle';
export type BotRow = {
  key: string;
  kind: 'chat' | 'room';
  /** What opens: the chat of a Bot, or a room. */
  id: string;
  name: string;
  faces: readonly Face[];
  status: Status;
  preview: string;
  at: string | null;
  isUnread: boolean;
  isPinned: boolean;
  isHidden: boolean;
};

const ROUNDED = new Set(['tile', 'gem', 'crest', 'kite']);
export const isRounded = (shape: string): boolean => ROUNDED.has(shape);

const faceOf = (id: string, look: Look | undefined): Face => ({ color: look?.color ?? '', shape: look?.shape ?? 'pebble', photo: look?.photo, spare: tintIndex(id, 6) });

export function statusOf(status: Session['status'], isUnsent: boolean, hasDraft: boolean): Status {
  if (isUnsent) return 'Not sent';
  if (status === 'waiting_approval') return 'Needs you';
  if (status === 'running') return 'Working';
  return hasDraft ? 'Draft' : 'Idle';
}

type Input = {
  bots: readonly Agent[];
  rooms: readonly RoomSummary[];
  sessions: readonly Session[];
  looks: Looks;
  previews: ReadonlyMap<string, Preview>;
  unsent: Readonly<Record<string, unknown>>;
  drafts: Readonly<Record<string, unknown>>;
  seen: Readonly<Record<string, number>>;
};

export function rowsOf({ bots, rooms, sessions, looks, previews, unsent, drafts, seen }: Input): BotRow[] {
  const byId = new Map(sessions.map((session) => [session.id, session]));
  const botRows = bots.map(({ id, name, sessionId }): BotRow => {
    const session = byId.get(sessionId);
    const look = looks.get(id);
    const preview = previews.get(sessionId);
    const known = seen[sessionId];
    return {
      key: `bot:${id}`, kind: 'chat', id: sessionId, name, faces: [faceOf(id, look)],
      status: statusOf(session?.status ?? 'idle', sessionId in unsent, sessionId in drafts),
      preview: preview?.text ?? 'No messages yet', at: preview?.at ?? null,
      isUnread: session !== undefined && known !== undefined && session.lastSeq > known,
      isPinned: look?.pinned ?? false, isHidden: look?.hidden ?? false,
    };
  });
  const roomRows = rooms.map((room): BotRow => {
    const { id, title, members, lastMessage } = room;
    return {
      key: `room:${id}`, kind: 'room', id, name: title, faces: members.slice(0, 2).map((member) => faceOf(member.id, looks.get(member.id))),
      status: chipOf(room)?.text ?? 'Idle',
      preview: lastMessage ? `${lastMessage.authorName}: ${plain(lastMessage.text)}` : members.map(({ name }) => name).join(', '),
      at: lastMessage?.at ?? null, isUnread: false, isPinned: false, isHidden: false,
    };
  });
  const newest = (row: BotRow) => (row.at ? Date.parse(row.at) || 0 : 0);
  return [...botRows, ...roomRows].sort((one, other) => Number(other.isPinned) - Number(one.isPinned) || newest(other) - newest(one));
}

/** A Bot that the desktop app archived shows only in a search. */
export function findRows(rows: readonly BotRow[], query: string): BotRow[] {
  const needle = query.trim().toLowerCase();
  if (!needle) return rows.filter(({ isHidden }) => !isHidden);
  return rows.filter(({ name, preview, status }) => [name, preview, status].some((text) => text.toLowerCase().includes(needle)));
}

/** "9:12 AM" today, then "Yesterday", "Tue" and "Dec 4". */
export function rowTime(at: string, now = new Date()): string {
  const date = new Date(at);
  if (Number.isNaN(date.getTime())) return '';
  const midnight = (day: Date) => new Date(day.getFullYear(), day.getMonth(), day.getDate()).getTime();
  const days = Math.round((midnight(now) - midnight(date)) / 86_400_000);
  if (days <= 0) return date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
  if (days === 1) return 'Yesterday';
  return date.toLocaleDateString(undefined, days < 7 ? { weekday: 'short' } : { month: 'short', day: 'numeric' });
}
