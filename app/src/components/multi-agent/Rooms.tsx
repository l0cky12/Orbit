import { closePanes } from "../../ui/actions";
import { useWorld } from "../../ui/session";
import { Avatar, cssVars } from "../Avatar";
import { Icon } from "../Icon";
import type { RoomSummary } from "./client";
import "./multi-agent.css";
import { openRoom, refreshRooms, usePolling } from "./state";

const POLL_MS = 5_000;

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

function previewOf(room: RoomSummary) {
  const working = room.members.filter(({ status }) => status !== "idle").map(({ name }) => name);
  if (working.length > 0) return { busy: true, text: `${working.join(", ")} ${working.length === 1 ? "is" : "are"} working` };
  if (room.routing) return { busy: true, text: "Choosing who should respond…" };
  const asking = room.members.filter(({ asks }) => asks).map(({ name }) => name);
  if (asking.length > 0) return { busy: false, text: `${asking.join(", ")} ${asking.length === 1 ? "needs" : "need"} you` };
  const last = room.lastMessage;
  return { busy: false, text: last ? `${last.authorName}: ${oneLine(last.text)}` : "No messages yet" };
}

function Faces({ room }: { room: RoomSummary }) {
  const bots = useWorld((world) => world.bots);
  const faces = room.members.flatMap(({ id }) => bots.find((bot) => bot.id === id) ?? []).slice(0, 2);
  return (
    <span className="row-face room-face" style={cssVars({ "--faces": String(faces.length) })} aria-hidden="true">
      {faces.length === 0 ? <Icon name="people" size={16} /> : faces.map((bot) => <Avatar bot={bot} size="var(--room-avatar)" key={bot.id} />)}
    </span>
  );
}

export function RoomRow({ room, selected, compact }: { room: RoomSummary; selected: boolean; compact: boolean }) {
  const { busy, text } = previewOf(room);
  return (
    <button
      className="row room-row"
      data-room={room.id}
      title={compact ? room.title : undefined}
      aria-current={selected || undefined}
      onClick={() => {
        openRoom(room.id);
        closePanes();
      }}
    >
      <Faces room={room} />
      <span className="row-text">
        <span className="row-name">{room.title}</span>
        <span className="row-preview">{busy ? <span className="shimmer">{text}</span> : text}</span>
      </span>
    </button>
  );
}

/** Keeps the rooms of the sidebar fresh. An older agentd has no rooms, and then nothing is read. */
export function RoomPolling() {
  usePolling(refreshRooms, POLL_MS);
  return null;
}
