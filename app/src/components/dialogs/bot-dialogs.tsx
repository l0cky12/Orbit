import { useEffect, useRef, useState } from "react";
import { SHAPES, type Bot, type Look, type Routine } from "../../core/types";
import { createBot, deleteBot, resetToSample } from "../../ui/actions";
import { openDialog } from "../../ui/overlay-state";
import { core, useWorld } from "../../ui/session";
import { Icon } from "../Icon";
import { Switch } from "../Switch";
import { ask, Field, FormButtons, textIn } from "./form";
import { DraftFace, LookPicker, useDraftLook, type Face } from "./look-picker";

const findBot = (id: string) => core.snapshot().bots.find((bot) => bot.id === id);

function CreateBot({ first }: { first: Face }) {
  const { look, choices, choose } = useDraftLook(first);
  const [name, setName] = useState("");
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  return (
    <form method="dialog" onSubmit={() => createBot({ ...look, name: name.trim() })}>
      <DraftFace id="draft" look={look} choices={choices} />
      <Field
        label="Name" name="name" placeholder="Name your Bot" maxLength={40} required ref={input}
        value={name} onChange={(event) => setName(event.target.value)}
      />
      <div className="field">
        <span>Avatar</span>
        <LookPicker look={look} onChoose={choose} />
      </div>
      <FormButtons confirm="Create" disabled={!name.trim()} />
    </form>
  );
}

export function openCreateBot(preset: Partial<Look> = {}) {
  const taken = new Set(core.snapshot().bots.map((bot) => bot.shape));
  const { shape = SHAPES.find((free) => !taken.has(free)) ?? "nova", color = "blue" } = preset;
  openDialog({ className: "dialog-create", title: "Create new Bot", body: <CreateBot first={{ shape, color }} /> });
}

function EditAvatar({ bot }: { bot: Bot }) {
  const { look, choices, choose } = useDraftLook({ shape: bot.shape, color: bot.color });
  return (
    <form method="dialog" onSubmit={() => core.updateBot({ botId: bot.id, patch: look })}>
      <DraftFace id={bot.id} look={look} choices={choices} />
      <div className="field">
        <LookPicker look={look} onChoose={choose} />
      </div>
      <FormButtons confirm="Save" />
    </form>
  );
}

export function openEditAvatar(botId: string) {
  const bot = findBot(botId);
  if (bot) openDialog({ className: "dialog-create is-avatar", title: `${bot.name}'s avatar`, body: <EditAvatar bot={bot} /> });
}

/** Works on a draft. Nothing changes, the connections included, until Save. */
function Manage({ bot }: { bot: Bot }) {
  const apps = useWorld((world) => world.apps);
  const [changed, setChanged] = useState<Readonly<Record<string, boolean>>>({});
  const save = (form: FormData) => {
    core.updateBot({ botId: bot.id, patch: { name: textIn(form, "name").trim() || bot.name, about: textIn(form, "about").trim() } });
    for (const app of apps) {
      const on = changed[app.name] ?? app.on;
      if (on !== app.on) core.setApp({ name: app.name, on });
    }
  };
  return (
    <form method="dialog" onSubmit={(event) => save(new FormData(event.currentTarget))}>
      <Field label="Name" name="name" defaultValue={bot.name} maxLength={40} required />
      <label className="field">
        <span>{`What ${bot.name} does`}</span>
        <textarea name="about" rows={4} maxLength={400} defaultValue={bot.about} />
      </label>
      <div className="field">
        <span>Can use</span>
        <ul className="app-switches">
          {apps.map(({ name, icon, note, on: saved }) => {
            const on = changed[name] ?? saved;
            return (
              <li key={name}>
                <Icon name={icon} size={16} />
                <span>
                  <b>{name}</b>
                  <small>{note}</small>
                </span>
                <Switch type="button" on={on} label={name} data={{ "data-app": name }} onToggle={() => setChanged({ ...changed, [name]: !on })} />
              </li>
            );
          })}
        </ul>
      </div>
      <p className="fine">These connections are fictional. Switching one on does not contact a service.</p>
      <FormButtons confirm="Save" />
    </form>
  );
}

export function openManage(botId: string) {
  const bot = findBot(botId);
  if (bot) openDialog({ className: "dialog-manage", title: `Manage ${bot.name}`, body: <Manage bot={bot} /> });
}

export function confirmDelete(botId: string) {
  const bot = findBot(botId);
  if (!bot) return;
  ask({
    title: `Delete ${bot.name}?`,
    text: "The conversation, its Library and its routines go too. You can't undo this.",
    confirm: "Delete",
    danger: true,
    onSubmit: () => deleteBot(botId),
  });
}

export const confirmReset = () =>
  ask({
    title: "Go back to the sample data?",
    text: "Your Bots, messages and settings on this computer are replaced. You can't undo this.",
    confirm: "Reset",
    danger: true,
    onSubmit: resetToSample,
  });

export const askNewSection = (botId: string) =>
  ask({
    title: "New section",
    fields: <Field label="Name" name="name" maxLength={30} required />,
    confirm: "Create",
    onSubmit: (form) => {
      const section = textIn(form, "name").trim();
      if (section) core.moveBot({ botId, section });
    },
  });

/** Adds a routine, or edits the one it is given. */
export function askRoutine(botId: string, routine?: Routine) {
  const usual = routine?.when || "Weekdays at 9:00 AM";
  ask({
    ...(routine
      ? { title: "Edit routine", confirm: "Save" }
      : { title: "New routine", text: "Routines don't run in this prototype.", confirm: "Create" }),
    fields: (
      <>
        <Field label="What should happen" name="title" defaultValue={routine?.title} maxLength={60} required />
        <Field label="When" name="when" defaultValue={usual} required />
      </>
    ),
    onSubmit: (form) => {
      const title = textIn(form, "title").trim() || routine?.title;
      const when = textIn(form, "when").trim() || usual;
      if (title) core.saveRoutine({ botId, routine: { on: true, ...routine, title, when } });
    },
  });
}
