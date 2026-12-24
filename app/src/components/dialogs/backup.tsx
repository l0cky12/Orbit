import { useRef, useState } from "react";
import { exportConversation, exportWorkspace, loadedItems, type ExportFormat } from "../../core/export";
import {
  countMessages, previewImport, readImport, type ImportedConversation, type ImportedCopy, type ImportEntry, type ImportState,
} from "../../core/import";
import { saveFile } from "../../ui/actions";
import { addCopies, readCopies, removeCopy, useCopies } from "../../ui/imports";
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
  new: "New", current: "Already in Orbit", imported: "Already imported", repeated: "Twice in this file", empty: "No messages",
} satisfies Record<ImportState, string>;

const counted = (count: number, noun: string) => `${count} ${noun}${count === 1 ? "" : "s"}`;
const day = (date: string) => new Date(date).toLocaleDateString("en-US", { month: "short", day: "numeric", year: "numeric" });

function SaveSection() {
  const world = useWorld((value) => value);
  const [chosen, setChosen] = useState(() => currentBot()?.id);
  const [format, setFormat] = useState<ExportFormat | "html">("html");
  const missing = world.bots.filter(({ id }) => !loadedItems(world, id));
  const ready = world.bots.length - missing.length;
  const bot = world.bots.find(({ id }) => id === chosen) ?? world.bots[0];

  const saveWorkspace = () => {
    const file = exportWorkspace(core.snapshot());
    if (file) saveFile(file);
  };
  const saveConversation = () => {
    if (!bot) return;
    const file = format === "html" ? exportHtml(core.snapshot(), bot.id) : exportConversation(core.snapshot(), bot.id, format);
    if (file) saveFile(file);
  };

  return (
    <Section title="Save">
      <Row label="Every conversation" note={`${counted(ready, "conversation")} in one JSON file, without routine runs and shared files`}>
        <button className="pill is-quiet" data-action="save-workspace" disabled={!ready} onClick={saveWorkspace}>
          Save backup
        </button>
      </Row>
      {missing.length > 0 && (
        <p className="backup-note" role="status">
          Not in the backup, because it has not loaded: {missing.map(({ name }) => name).join(", ")}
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

function Preview({ fileName, entries, onCancel, onImport }: {
  fileName: string;
  entries: readonly ImportEntry[];
  onCancel: () => void;
  onImport: () => void;
}) {
  const fresh = entries.filter(({ state }) => state === "new").length;
  return (
    <div className="import-preview" role="group" aria-label={`Preview of ${fileName}`}>
      <p className="backup-note" role="status">
        {fileName} has {counted(entries.length, "conversation")}. {fresh ? `${fresh} will be added.` : "There is nothing new to add."}
      </p>
      {entries.map(({ conversation: { bot, exportedAt }, messages, state }, i) => (
        <Fact key={i} label={bot.name} note={`${counted(messages, "message")}, exported ${day(exportedAt)}`} value={STATES[state]} />
      ))}
      <footer className="dialog-actions">
        <button className="pill is-quiet" data-action="cancel-import" onClick={onCancel}>
          Cancel
        </button>
        <button className="pill is-solid" data-action="confirm-import" disabled={!fresh} onClick={onImport}>
          {fresh ? `Import ${counted(fresh, "conversation")}` : "Nothing to import"}
        </button>
      </footer>
    </div>
  );
}

type Chosen =
  | { readonly fileName: string; readonly refused: string }
  | { readonly fileName: string; readonly conversations: readonly ImportedConversation[]; readonly entries: readonly ImportEntry[] };

function ImportSection() {
  const input = useRef<HTMLInputElement>(null);
  const [chosen, setChosen] = useState<Chosen | null>(null);

  const choose = async (file: File) => {
    const result = await readImport(file);
    setChosen(
      result.ok
        ? { fileName: file.name, conversations: result.conversations, entries: previewImport(result.conversations, core.snapshot(), readCopies()) }
        : { fileName: file.name, refused: result.reason },
    );
  };
  const add = (fileName: string, conversations: readonly ImportedConversation[]) => {
    const added = addCopies(conversations);
    if (added === null) return setChosen({ fileName, refused: "The copies could not be saved, so nothing was imported." });
    setChosen(null);
    toast(added ? `Imported ${counted(added, "conversation")}` : "There was nothing new to import");
  };

  return (
    <Section title="Import">
      <Row
        label="A JSON file from Orbit"
        note="A backup or one conversation, up to 50 MB. It is kept as a read-only copy, and your current conversations do not change."
      >
        <input
          ref={input} type="file" accept=".json,application/json" hidden data-import-file
          onChange={({ currentTarget }) => {
            const file = currentTarget.files?.[0];
            currentTarget.value = "";
            if (file) void choose(file);
          }}
        />
        <button className="pill is-quiet" data-action="choose-import" onClick={() => input.current?.click()}>
          Choose file
        </button>
      </Row>
      {chosen && "refused" in chosen && (
        <p className="backup-note is-trouble" role="alert">
          {chosen.fileName} was not imported. {chosen.refused}
        </p>
      )}
      {chosen && "entries" in chosen && (
        <Preview
          fileName={chosen.fileName} entries={chosen.entries}
          onCancel={() => setChosen(null)} onImport={() => add(chosen.fileName, chosen.conversations)}
        />
      )}
    </Section>
  );
}

function viewCopy({ bot, items, exportedAt, importedAt }: ImportedCopy) {
  const known = [...core.snapshot().bots, ...readCopies().map((copy) => copy.bot)];
  const html = conversationHtml(items, bot.name, (id) => known.find((other) => other.id === id)?.name ?? "Another Bot");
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

const confirmRemove = ({ id, bot }: ImportedCopy) =>
  ask({
    title: `Remove the copy of ${bot.name}?`,
    text: "Only this imported copy is removed. The Bot and its current conversation stay as they are.",
    confirm: "Remove",
    danger: true,
    onSubmit: () => removeCopy(id),
  });

function Copies() {
  const copies = useCopies();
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
  readCopies();
}
