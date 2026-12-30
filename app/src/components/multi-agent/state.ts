import { useEffect } from "react";
import { createStore, useStore } from "../../lib/store";
import { troubleOf } from "../../native/bridge";
import { view } from "../../ui/session";
import type { RoomPick } from "../../ui/state";
import { toast } from "../../ui/overlay-state";
import type { NoteItem, TextItem } from "../../core/types";
import { client, isMissing, type RoomChange, type RoomMember, type RoomMessage, type RoomSummary, type RoomView, type Subagent } from "./client";

interface Outgoing {
  readonly roomId: string;
  readonly id: string;
  readonly text: string;
  readonly error?: string;
}

interface Team {
  readonly drafts: ReadonlyMap<string, string>;
  readonly outgoing: readonly Outgoing[];
  readonly supported: boolean;
  readonly rooms: readonly RoomSummary[];
  readonly open: string | null;
  readonly room: RoomView | null;
  readonly workers: Readonly<Record<string, readonly Subagent[]>>;
}

export const team = createStore<Team>({
  drafts: new Map(Object.entries(view.get().roomDrafts ?? {})),
  outgoing: (view.get().roomOutbox ?? []).map((post) => ({ ...post, error: "Delivery unconfirmed. Retry to check or send." })),
  supported: client !== null, rooms: [], open: null, room: null, workers: {},
});

// Keep the original message id for a safe manual retry after a restart.
let { drafts: previousDrafts, outgoing: previousOutgoing } = team.get();
team.subscribe(() => {
  const { drafts, outgoing } = team.get();
  if (drafts === previousDrafts && outgoing === previousOutgoing) return;
  previousDrafts = drafts;
  previousOutgoing = outgoing;
  view.set({
    roomDrafts: Object.fromEntries(drafts),
    roomPicks: Object.fromEntries(Object.entries(view.get().roomPicks ?? {}).filter(([id]) => drafts.has(id))),
    roomOutbox: outgoing.map(({ roomId, id, text }) => ({ roomId, id, text })),
  });
});

/** False in the simulated page and with an agentd that is older than rooms. */
export const roomsWork = () => client !== null && team.get().supported;
export const useTeam = <S>(select: (value: Team) => S): S => useStore(team, select);

const RECENT_MS = 5 * 60_000;
export const tell = (error: unknown) => toast(troubleOf(error));

/** Workers that run or wait for an answer, and those that ended in the last five minutes. */
export const shownWorkers = (workers: readonly Subagent[], now: number): Subagent[] =>
  workers.filter(({ status, finishedAt, cards }) => status === "running" || !!cards?.length || (finishedAt !== null && now - Date.parse(finishedAt) < RECENT_MS));

export function itemOf({ id, kind, authorId, text }: RoomMessage): TextItem | NoteItem {
  if (kind === "note") return { id, kind, label: text };
  return kind === "user" ? { id, kind: "text", from: "user", md: text } : { id, kind: "text", from: "bot", md: text, ...(authorId && { author: authorId }) };
}

export const joined = (names: readonly string[]) => (names.length > 1 ? `${names.slice(0, -1).join(", ")} and ${names.at(-1)}` : (names[0] ?? ""));

/** Who works in a room, in a line like "Quill is working". Empty when nobody does. */
export function workingLine(members: readonly RoomMember[]): string {
  const busy = members.filter(({ status }) => status !== "idle");
  const names = joined(busy.map(({ name }) => name));
  if (busy.length === 0) return "";
  if (busy.every(({ status }) => status === "waiting_approval")) return `${names} ${busy.length > 1 ? "wait" : "waits"} for your approval`;
  return `${names} ${busy.length > 1 ? "are" : "is"} working`;
}

const differs = (one: unknown, other: unknown) => JSON.stringify(one) !== JSON.stringify(other);

export interface Mention {
  readonly start: number;
  readonly query: string;
}

export function mentionAt(text: string, caret: number): Mention | null {
  const typed = /(?:^|\s)@([^\s@]*)$/.exec(text.slice(0, caret))?.[1];
  return typed === undefined ? null : { start: caret - typed.length - 1, query: typed };
}

export const withMention = (text: string, { start, query }: Mention, name: string) => {
  const rest = text.slice(start + 1 + query.length);
  return { text: `${text.slice(0, start)}@${name} ${rest.replace(/^ /, "")}`, caret: start + name.length + 2 };
};

export const findMembers = <T extends { readonly name: string }>(members: readonly T[], query: string): T[] => {
  const wanted = query.toLowerCase();
  return members.filter(({ name }) => name.toLowerCase().split(/\s+/).some((word) => word.startsWith(wanted)) || name.toLowerCase().startsWith(wanted));
};

export function memberLabel(member: RoomMember, members: readonly RoomMember[]) {
  const name = member.name.trim().toLowerCase();
  return members.some((other) => other.id !== member.id && other.name.trim().toLowerCase() === name)
    ? `${member.name} (@${member.id})` : member.name;
}

let newestRooms = 0;
export async function refreshRooms() {
  if (!client) return;
  const mine = ++newestRooms;
  try {
    const rooms = await client.rooms();
    if (mine === newestRooms && differs(rooms, team.get().rooms)) {
      const drafts = new Map(team.get().drafts);
      const remaining = new Set(rooms.map(({ id }) => id));
      for (const id of drafts.keys()) {
        if (!remaining.has(id)) drafts.delete(id);
      }
      team.set({ rooms, drafts, outgoing: team.get().outgoing.filter((post) => remaining.has(post.roomId)) });
    }
  } catch (error) {
    if (isMissing(error)) team.set({ supported: false, rooms: [] });
  }
}

const summaryOf = ({ messages: _messages, gathers: _gathers, approvals: _approvals, cards: _cards, subagents: _subagents, ...summary }: RoomView): RoomSummary => summary;

let newestRoom = 0;
export async function refreshRoom() {
  const id = team.get().open;
  if (!client || id === null) return;
  const mine = ++newestRoom;
  try {
    const room = await client.room(id);
    if (mine !== newestRoom || team.get().open !== id || !differs(room, team.get().room)) return;
    newestRooms++;
    const confirmed = new Set(room.messages.map((message) => message.id));
    const outgoing = team.get().outgoing.filter((post) => post.roomId !== id || !confirmed.has(post.id));
    team.set({ room, outgoing, rooms: team.get().rooms.map((row) => (row.id === id ? summaryOf(room) : row)) });
  } catch (error) {
    if (isMissing(error) && team.get().open === id) closeRoom();
  }
}

export async function refreshWorkers(botId: string) {
  if (!client) return;
  const workers = await client.subagents(botId).catch(() => null);
  if (workers && differs(workers, team.get().workers[botId])) team.set({ workers: { ...team.get().workers, [botId]: workers } });
}

function withRoomDraft(roomId: string, text: string) {
  const drafts = new Map(team.get().drafts);
  if (text) drafts.set(roomId, text);
  else drafts.delete(roomId);
  return drafts;
}

// Shift picks past an edit and drop a binding if the user edits the mention itself.
function editedPicks(before: string, after: string, picks: readonly RoomPick[]) {
  let left = 0;
  while (left < before.length && before[left] === after[left]) left++;
  let right = before.length;
  const delta = after.length - before.length;
  while (right > left && right + delta > left && before[right - 1] === after[right + delta - 1]) right--;
  return picks.flatMap((pick) => {
    const start = pick.start >= right ? pick.start + delta : pick.start + pick.token.length <= left ? pick.start : -1;
    if (start < 0 || /[\p{L}\p{N}_.@]$/u.test(after.slice(0, start)) || /^[\p{L}\p{N}_]/u.test(after.slice(start + pick.token.length))) return [];
    return [{ ...pick, start }];
  });
}

export function writeRoomDraft(roomId: string, text: string, picked?: RoomPick) {
  const roomPicks = { ...view.get().roomPicks };
  const previous = roomPicks[roomId] ?? [];
  if (picked || previous.length) {
    const picks = editedPicks(team.get().drafts.get(roomId) ?? "", text, previous);
    if (picked) {
      const index = picks.findIndex((pick) => pick.start === picked.start);
      if (index < 0) picks.push(picked);
      else picks[index] = picked;
    }
    if (picks.length) roomPicks[roomId] = picks;
    else delete roomPicks[roomId];
    view.set({ roomPicks });
  }
  team.set({ drafts: withRoomDraft(roomId, text) });
}

// Keep delivery separate from the editable draft, even when the user changes rooms.
export function dismissPost(id: string) {
  team.set({ outgoing: team.get().outgoing.filter((post) => post.id !== id) });
}

export async function postMessage(roomId: string, text: string, retryId?: string) {
  if (!client) return;
  const id = retryId ?? crypto.randomUUID();
  const { outgoing, drafts } = team.get();
  if (outgoing.some((post) => post.id === id && post.error === undefined)) return;
  const draft = drafts.get(roomId);
  const fromDraft = retryId === undefined && draft?.trim() === text;
  if (fromDraft && draft) {
    const room = team.get().room;
    const picks = view.get().roomPicks?.[roomId] ?? [];
    let addressed = draft;
    for (const { start, token, id: botId } of [...picks].sort((a, b) => b.start - a.start)) {
      const member = room?.id === roomId && room.members.find((candidate) => candidate.id === botId);
      if (!member) {
        return toast(`${token} is no longer in this room. Remove the mention or choose another Bot.`);
      }
      if (!addressed.startsWith(token, start) || (token !== "@" + member.name.trim() && token !== "@" + botId)) {
        return toast("The mention changed. Choose the Bot again before sending.");
      }
      addressed = addressed.slice(0, start) + "@" + botId + addressed.slice(start + token.length);
    }
    text = addressed.trim();
  }
  const sending = { roomId, id, text };
  team.set({
    outgoing: [...outgoing.filter((post) => post.id !== id), sending],
    ...(fromDraft && { drafts: withRoomDraft(roomId, "") }),
  });
  try {
    await client.post(roomId, text, id);
    dismissPost(id);
    if (team.get().open === roomId) void refreshRoom();
  } catch (error) {
    if (!team.get().outgoing.includes(sending)) return;
    const reason = troubleOf(error);
    team.set({ outgoing: team.get().outgoing.map((post) => post === sending ? { ...post, error: reason } : post) });
    if (team.get().open === roomId) toast(reason);
  }
}

export function openRoom(id: string) {
  const { room } = team.get();
  if (team.get().open !== id && view.get().find) view.set({ find: null });
  team.set({ open: id, room: room?.id === id ? room : null });
}

export function closeRoom() {
  if (team.get().open === null) return;
  if (view.get().find) view.set({ find: null });
  team.set({ open: null, room: null });
}

export async function makeRoom(title: string, members: readonly string[]) {
  if (!client) return null;
  const room = await client.createRoom(title, members);
  await refreshRooms();
  openRoom(room.id);
  return room.id;
}

const adopt = (room: RoomView | undefined) => {
  if (room && team.get().open === room.id) team.set({ room });
  return refreshRooms();
};

export const setSpeaker = async (id: string, speaker: string | null) => adopt(await client?.setSpeaker(id, speaker));

export async function changeRoom(id: string, change: RoomChange) {
  await adopt(await client?.updateRoom(id, change));
}

export async function removeRoom(id: string) {
  await client?.deleteRoom(id);
  team.set({ drafts: withRoomDraft(id, ""), outgoing: team.get().outgoing.filter((post) => post.roomId !== id) });
  if (team.get().open === id) closeRoom();
  await refreshRooms();
}

/** Reads again and again, one read at a time, and only while the window is visible. */
export function usePolling(read: () => Promise<unknown>, every: number) {
  useEffect(() => {
    let stopped = false;
    let timer = 0;
    let wake = () => {};
    const onVisible = () => {
      if (document.hidden) return;
      window.clearTimeout(timer);
      wake();
    };
    const loop = async () => {
      while (!stopped) {
        if (!document.hidden) await read().catch(() => undefined);
        await new Promise<void>((resolve) => {
          wake = resolve;
          timer = window.setTimeout(resolve, every);
        });
      }
    };
    document.addEventListener("visibilitychange", onVisible);
    void loop();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      wake();
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [read, every]);
}
