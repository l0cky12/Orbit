import { useState, type ReactNode } from "react";
import type { NewSlackWorkspace, SlackEventType, SlackMode, SlackOverview, SlackPlace, SlackTrigger, SlackTriggerDraft, SlackWorkspace } from "../../../core/slack/types";
import { troubleOf } from "../../../native/bridge";
import { closeDialog, openDialog } from "../../../ui/overlay-state";
import { Field, FormButtons, textIn } from "../../dialogs/form";
import { Select } from "../ConnectorForm";
import { Secret } from "../Secret";
import type { SlackClient } from "./client";
import { changeSlack } from "./state";
import { EVENT_LABELS, MODE_LABELS, NEW_APP_URL, readTerms } from "./words";

const MODES = [
  { value: "socket", label: `${MODE_LABELS.socket}, needs no public address` },
  { value: "events", label: `${MODE_LABELS.events}, needs a public address` },
];
const PLACES: readonly { value: SlackPlace; label: string }[] = [
  { value: "anywhere", label: "Anywhere" },
  { value: "channels", label: "Only channels" },
  { value: "dms", label: "Only direct messages" },
];
const EVENTS = Object.keys(EVENT_LABELS) as SlackEventType[];

interface SlackFormProps {
  confirm: string;
  busyLabel: string;
  change: (client: SlackClient, form: FormData) => Promise<unknown>;
  children: ReactNode;
}
function SlackForm({ confirm, busyLabel, change, children }: SlackFormProps) {
  const [busy, setBusy] = useState(false);
  const [trouble, setTrouble] = useState("");
  const submit = async (form: FormData) => {
    setBusy(true);
    setTrouble("");
    try {
      await changeSlack((client) => change(client, form));
      closeDialog();
    } catch (error) {
      setTrouble(troubleOf(error));
      setBusy(false);
    }
  };
  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit(new FormData(event.currentTarget));
      }}
    >
      {children}
      {trouble && <p className="connector-trouble" role="alert">{trouble}</p>}
      <FormButtons confirm={busy ? busyLabel : confirm} disabled={busy} />
    </form>
  );
}

function readWorkspace(form: FormData): NewSlackWorkspace {
  const text = (name: string) => textIn(form, name).trim();
  const botToken = text("botToken");
  return text("mode") === "events" ? { mode: "events", botToken, signingSecret: text("signingSecret") } : { mode: "socket", botToken, appToken: text("appToken") };
}

export function WorkspaceForm({ mode: first = "socket" }: { mode?: SlackMode }) {
  const [mode, setMode] = useState<string>(first);
  return (
    <SlackForm confirm="Connect" busyLabel="Connecting" change={(client, form) => client.connect(readWorkspace(form))}>
      <p>
        <a href={NEW_APP_URL} target="_blank" rel="noreferrer">Create the Slack app</a>{" "}
        with its permissions filled in, and install it to your workspace. Then copy its tokens here. They go to the keychain of this computer.
      </p>
      <Select label="How events arrive" name="mode" options={MODES} value={mode} onPick={setMode} />
      <Secret label="Bot token, from OAuth & Permissions (xoxb-)" name="botToken" />
      {mode === "events" ? (
        <>
          <Secret label="Signing secret, from Basic Information" name="signingSecret" />
          <p>Turn Socket Mode off in the Slack app. After you connect, Orbit shows the path for its request URL.</p>
        </>
      ) : (
        <Secret label="App-level token with connections:write, from Basic Information (xapp-)" name="appToken" />
      )}
    </SlackForm>
  );
}

const DeliveryForm = ({ workspace: { id, deliverTo } }: { workspace: SlackWorkspace }) => (
  <SlackForm confirm="Save" busyLabel="Saving" change={(client, form) => client.setDelivery(id, readTerms(textIn(form, "channels")))}>
    <p>Orbit posts here without asking, but only the last reply of a routine whose instructions have a line such as <code>Deliver to Slack: #daily</code>.</p>
    <Field label="Channels, separated by commas" name="channels" placeholder="#daily, #team-news" defaultValue={deliverTo.map(({ name }) => `#${name}`).join(", ")} />
  </SlackForm>
);

function readTrigger(form: FormData): SlackTriggerDraft {
  const terms = (name: string) => readTerms(textIn(form, name));
  const events = EVENTS.filter((event) => form.getAll("events").includes(event));
  if (events.length === 0) throw new Error("Choose at least one kind of event.");
  return {
    name: textIn(form, "name").trim(),
    workspace: textIn(form, "workspace"),
    routine: textIn(form, "routine"),
    filter: {
      events,
      where: PLACES.find(({ value }) => value === textIn(form, "where"))?.value ?? "anywhere",
      channels: terms("channels"),
      senders: terms("senders"),
      keywords: terms("keywords"),
      bots: form.has("bots"),
    },
  };
}

const Check = ({ name, value, label, on }: { name: string; value?: string; label: string; on: boolean }) => (
  <label className="slack-check">
    <input type="checkbox" name={name} value={value} defaultChecked={on} />
    {label}
  </label>
);

export function TriggerForm({ overview: { workspaces, routines }, trigger }: { overview: SlackOverview; trigger?: SlackTrigger | undefined }) {
  const [workspace, setWorkspace] = useState(trigger?.workspace ?? workspaces[0]?.id ?? "");
  const [routine, setRoutine] = useState(trigger?.routine ?? routines[0]?.id ?? "");
  const [where, setWhere] = useState<string>(trigger?.filter.where ?? "anywhere");
  const { events = ["app_mention"], channels = [], senders = [], keywords = [], bots = false } = trigger?.filter ?? {};
  return (
    <SlackForm
      confirm={trigger ? "Save" : "Add trigger"} busyLabel="Saving"
      change={(client, form) => (trigger ? client.updateTrigger(trigger.id, readTrigger(form)) : client.addTrigger(readTrigger(form)))}
    >
      <Field label="Name" name="name" placeholder="Support questions" maxLength={100} defaultValue={trigger?.name} required />
      <Select label="Workspace" name="workspace" options={workspaces.map(({ id, name }) => ({ value: id, label: name }))} value={workspace} onPick={setWorkspace} />
      <Select label="Routine to run" name="routine" options={routines.map(({ id, title }) => ({ value: id, label: title }))} value={routine} onPick={setRoutine} />
      <fieldset className="slack-events">
        <legend>When there are new</legend>
        {EVENTS.map((event) => (
          <Check key={event} name="events" value={event} label={EVENT_LABELS[event]} on={events.includes(event)} />
        ))}
      </fieldset>
      <Select label="Where" name="where" options={PLACES} value={where} onPick={setWhere} />
      {where !== "dms" && <Field label="Channels, or empty for all" name="channels" placeholder="#support, #alerts" defaultValue={channels.join(", ")} />}
      <Field label="From, or empty for everybody" name="senders" placeholder="@ana, U012AB3CD" defaultValue={senders.join(", ")} />
      <Field label="Any of these words or emoji names, or empty for all" name="keywords" placeholder="deploy, outage" defaultValue={keywords.join(", ")} />
      <Check name="bots" label="Also react to other bots" on={bots} />
      <p>Orbit checks this on your computer, so an event that does not match uses no model. It never reacts to its own messages.</p>
    </SlackForm>
  );
}

const CLASS_NAME = "dialog-small dialog-connector dialog-slack";
export const openWorkspaceForm = (title: string, mode?: SlackMode) => openDialog({ className: CLASS_NAME, title, body: <WorkspaceForm {...(mode && { mode })} /> });
export const openDelivery = (workspace: SlackWorkspace) => openDialog({ className: CLASS_NAME, title: `Routine delivery to ${workspace.name}`, body: <DeliveryForm workspace={workspace} /> });
export const openTrigger = (overview: SlackOverview, trigger?: SlackTrigger) =>
  openDialog({ className: CLASS_NAME, title: trigger ? "Edit Slack trigger" : "New Slack trigger", body: <TriggerForm overview={overview} trigger={trigger} /> });
