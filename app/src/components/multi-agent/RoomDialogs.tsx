import { useEffect, useRef, useState } from "react";
import { openDialog, openMenu, type Anchor } from "../../ui/overlay-state";
import { useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { ask, Field, FormButtons, textIn } from "../dialogs/form";
import type { RoomSummary } from "./client";
import { changeRoom, makeRoom, removeRoom, tell } from "./state";

const MEMBERS_LIMIT = 20;
const TITLE_LIMIT = 200;

function Picks({ chosen, onChange }: { chosen: readonly string[]; onChange: (next: string[]) => void }) {
  const bots = useWorld((world) => world.bots);
  const [query, setQuery] = useState("");
  const term = query.trim().toLowerCase();
  const matches = bots.filter((bot) => bot.name.toLowerCase().includes(term));
  const toggle = (id: string) => onChange(chosen.includes(id) ? chosen.filter((each) => each !== id) : [...chosen, id]);
  return (
    <fieldset className="room-picks">
      <legend>Bots in the room</legend>
      <p className="fine">The first Bot you pick leads. It gets each message that names nobody.</p>
      <Field
        label="Find a Bot" value={query} onChange={(event) => setQuery(event.target.value)}
        onKeyDown={(event) => {
          if (event.nativeEvent.isComposing) return;
          if (event.key === "Enter") event.preventDefault();
          if (event.key === "Escape" && query) {
            event.preventDefault();
            setQuery("");
          }
        }}
      />
      <p className="fine" role="status">{matches.length ? "" : "No matching Bots. "}{chosen.length} selected</p>
      <ul>
        {matches.map((bot) => {
          const at = chosen.indexOf(bot.id);
          return (
            <li key={bot.id}>
              <label>
                <input type="checkbox" data-pick={bot.id} checked={at >= 0} disabled={at < 0 && chosen.length >= MEMBERS_LIMIT} onChange={() => toggle(bot.id)} />
                <Avatar bot={bot} size="24px" />
                <span className="room-pick-name">{bot.name}</span>
                {at >= 0 && <small className="room-pick-order">{at === 0 ? "Lead" : at + 1}</small>}
              </label>
            </li>
          );
        })}
      </ul>
    </fieldset>
  );
}

function RoomForm({ room }: { room?: RoomSummary }) {
  const [title, setTitle] = useState(room?.title ?? "");
  const [chosen, setChosen] = useState(room?.members.map(({ id }) => id) ?? []);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  const submit = () => void (room ? changeRoom(room.id, { members: chosen }) : makeRoom(title.trim(), chosen)).catch(tell);
  return (
    <form method="dialog" onSubmit={submit}>
      {!room && (
        <Field
          label="Title" name="title" placeholder="What is the room for?" maxLength={TITLE_LIMIT} required ref={input}
          value={title} onChange={(event) => setTitle(event.target.value)}
        />
      )}
      <Picks chosen={chosen} onChange={setChosen} />
      <FormButtons confirm={room ? "Save" : "Create room"} disabled={chosen.length < 2 || (!room && !title.trim())} />
    </form>
  );
}

export const openNewRoom = () => openDialog({ className: "dialog-create dialog-room", title: "New room", body: <RoomForm /> });
const openRoomBots = (room: RoomSummary) =>
  openDialog({ className: "dialog-create dialog-room", title: `Bots in ${room.title}`, body: <RoomForm room={room} /> });

const askTitle = (room: RoomSummary) =>
  ask({
    title: "Rename room",
    fields: <Field label="Title" name="title" defaultValue={room.title} maxLength={TITLE_LIMIT} required />,
    confirm: "Save",
    onSubmit: (form) => {
      const title = textIn(form, "title").trim();
      if (title && title !== room.title) void changeRoom(room.id, { title }).catch(tell);
    },
  });

const confirmDelete = (room: RoomSummary) =>
  ask({
    title: `Delete ${room.title}?`,
    text: "The messages in the room go too. The conversations of the Bots stay. You can't undo this.",
    confirm: "Delete",
    danger: true,
    onSubmit: () => void removeRoom(room.id).catch(tell),
  });

export const openRoomMenu = (anchor: Anchor, room: RoomSummary) =>
  openMenu(
    anchor,
    [
      { label: "Rename", icon: "edit", run: () => askTitle(room) },
      { label: "Change Bots", icon: "people", run: () => openRoomBots(room) },
      "-",
      { label: "Delete", icon: "trash", danger: true, run: () => confirmDelete(room) },
    ],
    { width: 199 },
  );
