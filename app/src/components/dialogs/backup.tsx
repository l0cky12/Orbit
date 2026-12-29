import { useEffect, useMemo, useRef, useState } from "react";
import { exportConversation, exportWorkspace, loadedItems, type ExportFormat } from "../../core/export";
import {
  countMessages, previewImport, readImport, type ImportedConversation, type ImportedCopy, type ImportState,
} from "../../core/import";
import type { World } from "../../core/types";
import { saveTransfer } from "./export-parts";
import { addCopies, currentCopies, followCopies, MAX_COPIES_MB, removeCopy, useCopies } from "../../ui/imports";
import { openDialog, toast } from "../../ui/overlay-state";
import { core, currentBot, useWorld } from "../../ui/session";
import { conversationHtml, exportHtml } from "../conversation-html";
import "../transcript.css";
import "./backup.css";
import { ask } from "./form";
import { Fact, PickButton, Row, Section, type Choice } from "./setting-rows";

const FORMATS: readonly Choice<ExportFormat | "html">[] = [
  { value: "html", label: "HTML" },
  { value: "md", label: "Markdown" },
  { value: "json", label: "JSON" },
];

const STATES = {
  new: "New", current: "Already in Skydocked", imported: "Already imported", repeated: "Twice in this file", empty: "No messages",
  unloaded: "Not compared yet",
} satisfies Record<ImportState, string>;

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const day = (date: string) => new Date(date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

const isLoaded = (world: World) => ({ id }: { readonly id: string }) => loadedItems(world, id) !== null;

function SaveSection() {
  const world = useWorld((value) => value);
  const [chosen, setChosen] = useState(() => currentBot()?.id);
  const [format, setFormat] = useState<ExportFormat | "html">("html");
  const missing = world.bots.filter((bot) => !isLoaded(world)(bot));
  const bot = world.bots.find(({ id }) => id === chosen) ?? world.bots[0];

  const saveWorkspace = () => {
    const file = exportWorkspace(core.snapshot(), new Date(), MAX_COPIES_MB);
    if (file) saveTransfer(file);
  };
  const saveConversation = () => {
    if (!bot) return;
    const file = format === "html" ? exportHtml(core.snapshot(), bot.id) : exportConversation(core.snapshot(), bot.id, format, new Date(), MAX_COPIES_MB);
    if (file) saveTransfer(file);
  };

  return (
    <Section title="Save">
      <Row label="Every conversation" note={`${counted(world.bots.length, "conversation")} in JSON, without routine runs and shared files`}>
        <button className="pill is-quiet" data-action="save-workspace" disabled={missing.length > 0 || !bot} onClick={saveWorkspace}>
          Save backup
        </button>
      </Row>
      {missing.length > 0 && (
        <p className="backup-note" role="status">
          A backup needs every conversation. Not loaded yet: {missing.map(({ name }) => name).join(", ")}
        </p>
      )}
      {bot && (
        <Row label="One conversation" note="Only JSON can be imported again">
          <PickButton
            label="Conversation" name="backup-bot" value={bot.id} onPick={setChosen}
            choices={world.bots.map(({ id, name }) => ({ value: id, label: name }))}
          />
          <PickButton label="Format" name="backup-format" value={format} onPick={setFormat} choices={FORMATS} />
          <button className="pill is-quiet" data-action="save-conversation" disabled={!loadedItems(world, bot.id)} onClick={saveConversation}>
            Save
          </button>
        </Row>
      )}
    </Section>
  );
}

function Preview({ fileName, conversations, saving, onCancel, onImport }: {
  fileName: string;
  conversations: readonly ImportedConversation[];
  saving: boolean;
  onCancel: () => void;
  onImport: () => void;
}) {
  const copies = useCopies();
  const world = useWorld((value) => value);
  const entries = useMemo(() => previewImport(conversations, world, copies), [conversations, world, copies]);
  const waiting = entries.filter(({ state }) => state === "unloaded").length;
  const fresh = entries.filter(({ state }) => state === "new").length;
  const outcome = [
    fresh > 0 && `${fresh} will be added.`,
    waiting > 0 && `${waiting} cannot be compared until the current conversation has loaded.`,
  ].filter(Boolean).join(" ") || "There is nothing new to add.";
  return (
    <div className="import-preview" role="group" aria-label={`Preview of ${fileName}`}>
      <p className="backup-note" role="status">
        {fileName} has {counted(entries.length, "conversation")}. {outcome}
      </p>
      {entries.map(({ conversation: { bot, exportedAt }, messages, state }, i) => (
        <Fact key={i} label={bot.name} note={`${counted(messages, "message")}, exported ${day(exportedAt)}`} value={STATES[state]} />
      ))}
      <footer className="dialog-actions">
        <button className="pill is-quiet" data-action="cancel-import" disabled={saving} onClick={onCancel}>
          Cancel
        </button>
        <button className="pill is-solid" data-action="confirm-import" disabled={saving || !fresh} onClick={onImport}>
          {fresh ? `Import ${counted(fresh, "conversation")}` : "Nothing to import"}
        </button>
      </footer>
    </div>
  );
}

const UNSAVED = {
  full: `was not imported. Imported copies can take up to ${MAX_COPIES_MB} MB together. Remove a copy to make room.`,
  unsaved: "was not imported. The copies could not be saved.",
  unsure: "may not be imported. The disk confirmed neither the copies nor their removal, so look here again after you restart Skydocked.",
};

interface Chosen {
  readonly fileName: string;
  readonly trouble?: string;
  readonly conversations?: readonly ImportedConversation[];
}

function ImportSection() {
  const input = useRef<HTMLInputElement>(null);
  const reading = useRef(0);
  const [chosen, setChosen] = useState<Chosen | null>(null);
  const [saving, setSaving] = useState(false);

  const choose = async (file: File) => {
    const turn = ++reading.current;
    setChosen(null);
    const result = await readImport(file, MAX_COPIES_MB);
    if (turn !== reading.current) return;
    setChosen({ fileName: file.name, ...(result.ok ? { conversations: result.conversations } : { trouble: `was not imported. ${result.reason}` }) });
  };
  const add = async (file: Chosen, conversations: readonly ImportedConversation[]) => {
    setSaving(true);
    const result = await addCopies(conversations);
    setSaving(false);
    if (typeof result === "string") return setChosen({ ...file, trouble: UNSAVED[result] });
    const { added } = result;
    setChosen(null);
    toast(added ? `Imported ${counted(added, "conversation")}` : "There was nothing new to import");
  };

  return (
    <Section title="Import">
      <Row
        label="A JSON file from Skydocked"
        note={`A backup or one conversation, up to ${MAX_COPIES_MB} MB. It is kept as a read-only copy, and your current conversations do not change.`}
      >
        <input
          ref={input} type="file" accept=".json,application/json" hidden data-import-file
          onChange={({ currentTarget }) => {
            const file = currentTarget.files?.[0];
            currentTarget.value = "";
            if (file) void choose(file);
          }}
        />
        <button className="pill is-quiet" data-action="choose-import" disabled={saving} onClick={() => input.current?.click()}>
          Choose file
        </button>
      </Row>
      {chosen?.trouble && (
        <p className="backup-note is-trouble" role="alert">
          {chosen.fileName} {chosen.trouble}
        </p>
      )}
      {chosen?.conversations && (
        <Preview
          fileName={chosen.fileName} conversations={chosen.conversations} saving={saving}
          onCancel={() => setChosen(null)} onImport={() => void add(chosen, chosen.conversations ?? [])}
        />
      )}
    </Section>
  );
}

function viewCopy({ bot, items, exportedAt, importedAt }: ImportedCopy) {
  const names = new Map([...currentCopies().map((copy) => copy.bot), ...core.snapshot().bots].map(({ id, name }) => [id, name]));
  const html = conversationHtml(items, bot.name, (id) => names.get(id) ?? "Another Bot");
  openDialog({
    className: "dialog-file",
    label: `Read-only copy of ${bot.name}`,
    body: (
      <>
        <header className="file-head">
          <b>{bot.name}</b>
          <small>
            Read-only copy, exported {day(exportedAt)}, imported {day(importedAt)}
          </small>
        </header>
        <div className="transcript imported-transcript scrolls" tabIndex={0} dangerouslySetInnerHTML={{ __html: html }} />
      </>
    ),
  });
}

const NOT_REMOVED = {
  unsaved: "could not be removed",
  unsure: "may not be removed. Look here again after you restart Skydocked",
};

const confirmRemove = ({ id, bot }: ImportedCopy) =>
  ask({
    title: `Remove the copy of ${bot.name}?`,
    text: "Only this imported copy is removed. The Bot and its current conversation stay as they are.",
    confirm: "Remove",
    danger: true,
    onSubmit: async () => {
      const saving = await removeCopy(id);
      if (saving !== "saved") toast(`The copy of ${bot.name} ${NOT_REMOVED[saving]}`);
    },
  });

function Copies() {
  const copies = useCopies();
  useEffect(followCopies, []);
  if (!copies.length) return null;
  return (
    <Section title="Imported copies">
      <p className="backup-note">Read-only. You cannot reply in a copy, and your Bots do not see it.</p>
      {copies.map((copy) => (
        <Row
          key={copy.id} label={copy.bot.name}
          note={`${counted(countMessages(copy.items), "message")}, exported ${day(copy.exportedAt)}, imported ${day(copy.importedAt)}`}
        >
          <button className="pill is-quiet" data-action="view-copy" aria-label={`View the copy of ${copy.bot.name}`} onClick={() => viewCopy(copy)}>
            View
          </button>
          <button className="pill is-quiet" data-action="remove-copy" aria-label={`Remove the copy of ${copy.bot.name}`} onClick={() => confirmRemove(copy)}>
            Remove
          </button>
        </Row>
      ))}
    </Section>
  );
}

export function openBackup() {
  openDialog({
    className: "dialog-backup",
    title: "Backup and import",
    body: (
      <div className="backup-page scrolls">
        <SaveSection />
        <ImportSection />
        <Copies />
      </div>
    ),
  });
}
