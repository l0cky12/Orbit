import { closePanes } from "../../ui/actions";
import { useWorld } from "../../ui/session";
import { Avatar, cssVars } from "../Avatar";
import { Icon } from "../Icon";
import { Entry } from "../sidebar/Entry";
import type { RoomMember, RoomSummary } from "./client";
import "./multi-agent.css";
import { openRoom, refreshRooms, usePolling, useTeam } from "./state";

const POLL_MS = 5_000;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

export const memberAsks = ({ status, asks }: RoomMember) => status === "waiting_approval" || asks === true;
export const roomAsks = (room: RoomSummary) => room.members.some(memberAsks);

function detailOf(room: RoomSummary) {
  const asking = room.members.filter(memberAsks).map(({ name }) => name);
  if (asking.length > 0) return `${asking.join(", ")} ${asking.length === 1 ? "needs" : "need"} you`;
  const working = room.members.filter(({ status }) => status === "running").map(({ name }) => name);
  if (working.length > 0) return `${working.join(", ")} ${working.length === 1 ? "is" : "are"} working`;
  if (room.routing) return "Choosing who should respond…";
  const last = room.lastMessage;
  return last ? `${last.authorName}: ${oneLine(last.text)}` : "No messages yet";
}

function Faces({ room }: { room: RoomSummary }) {
  const bots = useWorld((world) => world.bots);
  const faces = room.members.flatMap((member) => {
    const bot = bots.find(({ id }) => id === member.id);
    return bot ? [{ bot, state: member.status === "running" ? "working" as const : "idle" as const }] : [];
  }).slice(0, 2);
  return (
    <span className="room-face" style={cssVars({ "--faces": String(faces.length) })} aria-hidden="true">
      {faces.length === 0 ? <Icon name="people" size={16} /> : faces.map(({ bot, state }) => <Avatar bot={bot} size="var(--room-avatar)" state={state} key={bot.id} />)}
    </span>
  );
}

export function RoomRow({ room, selected }: { room: RoomSummary; selected: boolean }) {
  const draft = useTeam((team) => team.drafts.get(room.id)?.trim() ?? "");
  return (
    <Entry
      kind="room"
      id={room.id}
      name={room.title}
      detail={detailOf(room)}
      selected={selected}
      face={<Faces room={room} />}
      asks={roomAsks(room)}
      busy={room.routing || room.members.some(({ status }) => status === "running")}
      draft={draft}
      onSelect={() => {
        openRoom(room.id);
        closePanes();
      }}
    />
  );
}

/** Keeps the rooms of the sidebar fresh. An older agentd has no rooms, and then nothing is read. */
export function RoomPolling() {
  usePolling(refreshRooms, POLL_MS);
  return null;
}
