import { useEffect, useRef, useState } from "react";
import { placeUnder } from "../../ui/arrange";
import { closePanes } from "../../ui/actions";
import { closeDialog, openDialog, toast, type MenuEntry } from "../../ui/overlay-state";
import { core, useWorld } from "../../ui/session";
import { Avatar } from "../Avatar";
import { ask, Field, FormButtons, SubmitForm, textIn } from "../dialogs/form";
import type { RoomSummary } from "./client";
import { changeRoom, memberLabel, makeRoom, openRoom, removeRoom, setSpeaker, team, tell } from "./state";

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
      <p className="fine">In Auto, the Bots decide who should respond. Use @ to ask one or more Bots directly.</p>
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
          const isChosen = chosen.includes(bot.id);
          return (
            <li key={bot.id}>
              <label>
                <input type="checkbox" data-pick={bot.id} checked={isChosen} disabled={!isChosen && chosen.length >= MEMBERS_LIMIT} onChange={() => toggle(bot.id)} />
                <Avatar bot={bot} size="24px" />
                <span className="room-pick-name">{bot.name}</span>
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
export const openRoomBots = (room: RoomSummary) =>
  openDialog({ className: "dialog-create dialog-room", title: `Bots in ${room.title}`, body: <RoomForm room={room} /> });

export const askRoomTitle = (room: RoomSummary) =>
  ask({
    title: "Rename room",
    fields: <Field label="Title" name="title" defaultValue={room.title} maxLength={TITLE_LIMIT} required />,
    confirm: "Save",
    onSubmit: (form) => {
      const title = textIn(form, "title").trim();
      if (title && title !== room.title) void changeRoom(room.id, { title }).catch(tell);
    },
  });

export const askDeleteRoom = (room: RoomSummary) =>
  ask({
    title: `Delete ${room.title}?`,
    text: "The messages in the room go too. The conversations of the Bots stay. You can't undo this.",
    confirm: "Delete",
    danger: true,
    onSubmit: () => void removeRoom(room.id).catch(tell),
  });

export function whoRepliesEntry(room: RoomSummary): MenuEntry[] {
  const { id, members, speakerId, replyMode } = room;
  if (speakerId === undefined) return [];
  const speaker = members.find((member) => member.id === speakerId);
  return [{
    label: "Who replies",
    icon: "reply",
    sub: [
      ...(replyMode ? [{ label: "Auto", checked: replyMode === "auto", run: () => void changeRoom(id, { replyMode: "auto" }).catch(tell) }] : []),
      { label: "Everyone", checked: speakerId === null && replyMode !== "auto", run: () => void setSpeaker(id, null).catch(tell) },
      {
        label: "Speaker",
        ...(speaker && { value: memberLabel(speaker, members) }),
        disabled: !members.length,
        sub: members.map((member) => ({ label: memberLabel(member, members), checked: speakerId === member.id, run: () => void setSpeaker(id, member.id).catch(tell) })),
      },
    ],
  }];
}

const botOf = (id: string) => core.snapshot().bots.find((bot) => bot.id === id);

function MakeRoom({ names, existing, create }: { names: string; existing: RoomSummary | undefined; create: (title: string) => Promise<void> }) {
  return (
    <SubmitForm confirm="Create new room" busyLabel="Creating…" troubleClass="form-trouble" submit={(form) => create(textIn(form, "title").trim() || names)}>
      <Field label="Room name" name="title" defaultValue={names} maxLength={TITLE_LIMIT} autoFocus onFocus={({ currentTarget }) => currentTarget.select()} />
      {existing && (
        <p className="room-existing">
          <span>{`${existing.title} already has just these two Bots.`}</span>
          <button
            type="button" className="link-button" data-action="open-existing-room"
            onClick={() => {
              closeDialog();
              openRoom(existing.id);
              closePanes();
            }}
          >
            Open existing room
          </button>
        </p>
      )}
    </SubmitForm>
  );
}

/** Asks before it makes a room of two Bots. The room goes under the Bot that the other one was dropped on. */
export function openMakeRoom(dragged: string, target: string) {
  const [one, other] = [botOf(dragged), botOf(target)];
  if (!one || !other) return;
  const existing = team.get().rooms.find(({ members }) => members.length === 2 && members.every(({ id }) => id === dragged || id === target));
  openDialog({
    className: "dialog-small",
    title: `Create a room with ${one.name} and ${other.name}?`,
    body: (
      <MakeRoom
        names={`${one.name} & ${other.name}`.slice(0, TITLE_LIMIT)}
        existing={existing}
        create={async (title) => {
          const room = await makeRoom(title, [target, dragged]);
          if (room) placeUnder(room, target);
          closePanes();
        }}
      />
    ),
  });
}

export function openJoinRoom(botId: string, roomId: string) {
  const bot = botOf(botId);
  const room = team.get().rooms.find(({ id }) => id === roomId);
  if (!bot || !room) return;
  if (room.members.some(({ id }) => id === botId)) return toast(`${bot.name} is already in ${room.title}`);
  if (room.members.length >= MEMBERS_LIMIT) return toast(`A room holds ${MEMBERS_LIMIT} Bots at most`);
  openDialog({
    className: "dialog-small",
    title: `Add ${bot.name} to ${room.title}?`,
    body: (
      <SubmitForm
        confirm="Add to room" busyLabel="Adding…" troubleClass="form-trouble"
        submit={async () => {
          const members = team.get().rooms.find(({ id }) => id === roomId)?.members ?? room.members;
          await changeRoom(roomId, { members: [...members.map(({ id }) => id), botId] });
          toast(`${bot.name} is in ${room.title}`);
        }}
      >
        <p>{`${bot.name} can read up to the last 40 messages of this room. You can still message ${bot.name} on its own.`}</p>
      </SubmitForm>
    ),
  });
}
