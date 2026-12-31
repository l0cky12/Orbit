import { useEffect, useRef, useState } from "react";
import type { BotDesign } from "../../core/bot-design";
import { ABOUT_LIMIT, BOT_NAME_LIMIT, INSTRUCTIONS_LIMIT, SHAPES, type Bot, type BotDraft, type Routine } from "../../core/types";
import { useStore } from "../../lib/store";
import { createBot, deleteBot, startOver } from "../../ui/actions";
import { openDialog, toast } from "../../ui/overlay-state";
import { build } from "../../ui/build";
import { chatChange, core, home } from "../../ui/session";
import { RoutineForm } from "../routines/RoutineForm";
import { AreaField, ask, Field, FormButtons, textIn } from "./form";
import { DraftFace, LookPicker, useDraftLook, type Face } from "./look-picker";

const findBot = (id: string) => core.snapshot().bots.find((bot) => bot.id === id);

function CreateBot({ first, preset, repository }: { first: Face; preset: Partial<BotDraft>; repository?: string | undefined }) {
  const { look, choices, choose, busy, setBusy } = useDraftLook(first);
  const resetting = useStore(chatChange, (state) => state.pending === "reset");
  const [name, setName] = useState(preset.name ?? "");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <form method="dialog" onSubmit={(event) => {
      const form = new FormData(event.currentTarget);
      const instructions = textIn(form, "instructions").trim();
      const about = textIn(form, "about").trim();
      createBot({ ...look, name: name.trim(), ...(instructions && { instructions }), ...(about && { about }) });
    }}>
      <DraftFace id="draft" look={look} choices={choices} />
      {repository && <p className="template-source">Template from {repository}</p>}
      <Field
        label="Name" name="name" placeholder="Name your Bot" maxLength={BOT_NAME_LIMIT} required ref={input}
        value={name} onChange={(event) => setName(event.target.value)}
      />
      <div className="field">
        <span>Avatar</span>
        <LookPicker look={look} onChoose={choose} busy={busy} setBusy={setBusy} />
      </div>
      {preset.about && <AreaField name="about" label="Description" defaultValue={preset.about} rows={2} maxLength={ABOUT_LIMIT} />}
      {preset.instructions && (
        <AreaField name="instructions" label="Instructions" defaultValue={preset.instructions} rows={5} maxLength={INSTRUCTIONS_LIMIT} />
      )}
      <FormButtons confirm={resetting ? "Checking chats…" : "Create"} disabled={busy || resetting || !name.trim()} />
    </form>
  );
}

function freeFace(): Face {
  const taken = new Set(core.snapshot().bots.map((bot) => bot.shape));
  return { shape: SHAPES.find((free) => !taken.has(free)) ?? "nova", color: "blue" };
}

export function openCreateBot(preset: Partial<BotDraft> = {}, repository?: string) {
  const { shape, color } = { ...freeFace(), ...preset };
  openDialog({ className: "dialog-create", title: "Create new Bot", body: <CreateBot first={{ shape, color }} preset={preset} repository={repository} /> });
}

/** A Bot proposed in chat. Its text is long and came from a model, so it gets the wider dialog and a title that says to read it. */
export function openBotReview(design: BotDesign) {
  openDialog({ className: "dialog-manage", title: "Review bot", body: <CreateBot first={freeFace()} preset={design} /> });
}

function EditAvatar({ bot }: { bot: Bot }) {
  const { look, choices, choose, busy, setBusy } = useDraftLook({ shape: bot.shape, color: bot.color, ...(bot.photo && { photo: bot.photo }) });
  return (
    <form method="dialog" onSubmit={() => core.updateBot({ botId: bot.id, patch: look })}>
      <DraftFace id={bot.id} look={look} choices={choices} />
      <div className="field">
        <LookPicker look={look} onChoose={choose} busy={busy} setBusy={setBusy} />
      </div>
      <FormButtons confirm="Save" disabled={busy} />
    </form>
  );
}

export function openEditAvatar(botId: string) {
  const bot = findBot(botId);
  if (bot) openDialog({ className: "dialog-create is-avatar", title: `${bot.name}'s avatar`, body: <EditAvatar bot={bot} /> });
}

export function confirmDelete(botId: string) {
  const bot = findBot(botId);
  if (!bot) return;
  if (home && bot.routines.length) return toast("Remove this bot's routines before deleting it.");
  ask({
    title: `Delete ${bot.name}?`,
    text: home ? "This removes the bot from Skydocked Home on all your devices." : "The conversation, its Library and its routines go too. You can't undo this.",
    confirm: "Delete",
    danger: true,
    onSubmit: () => deleteBot(botId),
  });
}

export const confirmReset = () =>
  ask({
    title: build.reset.title,
    text: build.reset.text,
    confirm: "Reset",
    danger: true,
    onSubmit: startOver,
  });

export const askRoutine = (botId: string, routine?: Routine, onSaved?: (routineId: string) => void) =>
  openDialog({
    className: "dialog-small dialog-routine",
    title: routine ? "Edit routine" : "New routine",
    body: <RoutineForm botId={botId} routine={routine} onSaved={onSaved} />,
  });
