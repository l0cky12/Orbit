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
import { chatChange, core, home } from "../../ui/session";
import { AccountSelect } from "../models/AccountSelect";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { useOpenMeetings } from "../meetings/Meetings";
import { Devices, Knowledge } from "./bot-sections";
import { openShare } from "./share";
import { BotApps, saveBlocks } from "./bot-apps";
import { RoutineForm } from "../routines/RoutineForm";
import { AreaField, ask, Field, FormButtons, SubmitForm, textIn } from "./form";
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

function Manage({ bot, meetings, initial }: { bot: Bot; meetings: () => void; initial: "settings" | "knowledge" }) {
  const [knowledge, setKnowledge] = useState(initial === "knowledge");
  const [changed, setChanged] = useState<Record<string, boolean>>({});
  const [model, setModel] = useState(bot.selection ? keyOf(bot.selection) : "");
  const choices = useModelChoices(bot.selection);
  const selection = choices.find(({ key }) => key === model)?.selection;
  const [account, setAccount] = useState(bot.selection?.account ?? "");
  const save = async (form: FormData) => {
    await saveBlocks(bot.id, changed);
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
      },
    });
  };
  return (
    <SubmitForm lockFields confirm="Save" busyLabel="Saving…" troubleClass="fine" submit={save}>
      <button type="button" className="pill bot-share" onClick={openShare}>Share</button>
      <div className="bot-profile">
        <Avatar bot={bot} size="60px" />
        <input aria-label="Name" name="name" defaultValue={bot.name} maxLength={BOT_NAME_LIMIT} required />
        <span><Icon name="shield" size={15} />{bot.shared ? "Shared" : "Private to you"}</span>
      </div>
      <div className="bot-tabs" role="group" aria-label="Manage Bot">
        <button type="button" aria-pressed={!knowledge} onClick={() => setKnowledge(false)}>Settings</button>
        <button type="button" aria-pressed={knowledge} onClick={() => setKnowledge(true)}>Knowledge</button>
      </div>
      <div hidden={!knowledge}>
        {knowledge && <Knowledge bot={bot} />}
        <AreaField name="about" label="Profile" rows={2} maxLength={ABOUT_LIMIT} defaultValue={bot.about} placeholder="Describe this Bot" />
        <AreaField name="instructions" label="Rules" rows={4} maxLength={INSTRUCTIONS_LIMIT} defaultValue={bot.instructions ?? ""} placeholder="How should this Bot respond in every chat?" />
      </div>
      <div hidden={knowledge}>
        <BotApps botId={bot.id} changes={changed} change={setChanged} />
        <Devices bot={bot} meetings={meetings} />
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
      </div>
    </SubmitForm>
  );
}

export function useManage(bot: Bot, initial: "settings" | "knowledge" = "settings") {
  const meetings = useOpenMeetings(bot);
  return () => openDialog({ className: "bot-manager", label: `Manage ${bot.name}`, body: <Manage bot={bot} initial={initial} meetings={meetings} /> });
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
