import { useEffect, useRef, useState } from "react";
import { brandOf, modelsOf } from "../../core/providers/catalog";
import type { Selection } from "../../core/providers/types";
import type { BotDesign } from "../../core/bot-design";
import { ABOUT_LIMIT, BOT_NAME_LIMIT, INSTRUCTIONS_LIMIT, SHAPES, type Bot, type BotDraft, type Routine } from "../../core/types";
import { useStore } from "../../lib/store";
import { createBot, deleteBot, startOver } from "../../ui/actions";
import { providers, useProviders } from "../../ui/models";
import { openDialog, toast } from "../../ui/overlay-state";
import { build } from "../../ui/build";
import { chatChange, core, home, useWorld } from "../../ui/session";
import { AccountSelect } from "../models/AccountSelect";
import { Icon } from "../Icon";
import { RoutineForm } from "../routines/RoutineForm";
import { Switch } from "../Switch";
import { AreaField, ask, Field, FormButtons, textIn } from "./form";
import { DraftFace, LookPicker, useDraftLook, type Face } from "./look-picker";

const findBot = (id: string) => core.snapshot().bots.find((bot) => bot.id === id);

function CreateBot({ first, preset, repository }: { first: Face; preset: Partial<BotDraft>; repository?: string | undefined }) {
  const { look, choices, choose } = useDraftLook(first);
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
        <LookPicker look={look} onChoose={choose} />
      </div>
      {preset.about && <AreaField name="about" label="Description" defaultValue={preset.about} rows={2} maxLength={ABOUT_LIMIT} />}
      {preset.instructions && (
        <AreaField name="instructions" label="Instructions" defaultValue={preset.instructions} rows={5} maxLength={INSTRUCTIONS_LIMIT} />
      )}
      <FormButtons confirm={resetting ? "Checking chats…" : "Create"} disabled={resetting || !name.trim()} />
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

type ModelId = Pick<Selection, "provider" | "model">;
const SELECT = {
  display: "block", width: "100%", height: 37, padding: "0 10px", marginBottom: 6,
  border: "1px solid var(--field-border)", borderRadius: 12, background: "var(--menu)", color: "var(--text)",
} as const;
const keyOf = ({ provider, model }: ModelId) => `${provider}:${model}`;

function useModelChoices(current: ModelId | undefined): readonly { key: string; label: string; selection: ModelId }[] {
  const { overview } = useProviders();
  useEffect(() => {
    if (!providers.get().overview) void providers.load();
  }, []);
  const listed = (overview ? modelsOf(overview) : []).flatMap(({ key, provider, name, selection }) =>
    selection ? [{ key, label: `${overview?.cli.find((cli) => cli.provider === provider)?.name ?? brandOf(provider)?.name ?? provider} · ${name}`, selection }] : []);
  if (!current || listed.some(({ key }) => key === keyOf(current))) return listed;
  return [{ key: keyOf(current), label: current.model, selection: current }, ...listed];
}

function Manage({ bot }: { bot: Bot }) {
  const apps = useWorld((world) => world.apps);
  const [changed, setChanged] = useState<Readonly<Record<string, boolean>>>({});
  const [model, setModel] = useState(bot.selection ? keyOf(bot.selection) : "");
  const choices = useModelChoices(bot.selection);
  const selection = choices.find(({ key }) => key === model)?.selection;
  const [account, setAccount] = useState(bot.selection?.account ?? "");
  const allowed = { ...bot.apps, ...changed };
  const save = (form: FormData) =>
    core.updateBot({
      botId: bot.id,
      patch: {
        name: textIn(form, "name").trim() || bot.name,
        about: textIn(form, "about").trim(),
        instructions: textIn(form, "instructions").trim(),
        selection: selection && {
          provider: selection.provider, model: selection.model,
          ...(bot.selection?.effort && keyOf(bot.selection) === model && { effort: bot.selection.effort }),
          ...(account && { account }),
        },
        apps: allowed,
      },
    });
  return (
    <form method="dialog" onSubmit={(event) => save(new FormData(event.currentTarget))}>
      <Field label="Name" name="name" defaultValue={bot.name} maxLength={BOT_NAME_LIMIT} required />
      <label className="field">
        <span>{`What ${bot.name} does`}</span>
        <textarea name="about" rows={4} maxLength={ABOUT_LIMIT} defaultValue={bot.about} />
      </label>
      <label className="field">
        <span>Instructions</span>
        <textarea
          name="instructions" rows={5} maxLength={INSTRUCTIONS_LIMIT} defaultValue={bot.instructions ?? ""}
          placeholder={`Who ${bot.name} is and how it should answer. ${bot.name} follows these in every chat.`}
        />
      </label>
      <label className="field">
        <span>Model</span>
        <select
          name="model" aria-label="Model" aria-describedby="model-note" style={SELECT}
          value={model} onChange={(event) => {
            const key = event.target.value;
            if (choices.find((each) => each.key === key)?.selection.provider !== selection?.provider) setAccount("");
            setModel(key);
          }}
        >
          <option value="">agentd's configured model</option>
          {choices.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
        </select>
        <span id="model-note">A model you pick in the chat bar comes first.</span>
      </label>
      {selection && <AccountSelect provider={selection.provider} account={account} onChange={setAccount} />}
      <div className="field">
        <span>Can use</span>
        <ul className="app-switches">
          {apps.map(({ name, icon, note, on: connected }) => {
            const on = allowed[name] ?? connected;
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
