import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import type { Bot, World } from "../../core/types";
import type { IconName } from "../../lib/icon-paths";
import { selectBot, toggleCompact } from "../../ui/actions";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { useWorld, view } from "../../ui/session";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { openApps } from "./apps";
import { openCreateBot } from "./bot-dialogs";
import { openFile } from "./file";
import { findMessages, jumpToMessage, snippet } from "./palette-jump";
import { openSettings, settingsPages } from "./settings";
import { openShortcuts } from "./shortcuts";

interface Result {
  readonly key: string;
  readonly group: "Bots" | "Messages" | "Library" | "Commands" | "Settings";
  readonly heading?: string;
  readonly label: string;
  readonly parts?: readonly string[];
  readonly face: Bot | IconName;
  readonly note?: string;
  readonly trail?: string;
  readonly hint?: string;
  readonly run: () => void;
}

const command = (label: string, face: IconName, run: () => void, hint = ""): Result => ({
  key: `command ${label}`, group: "Commands", label, face, hint, run,
});

const COMMANDS: readonly Result[] = [
  command("Create Bot", "plus", () => openCreateBot(), "Ctrl N"),
  command("Connect apps", "apps", openApps, "Ctrl Shift M"),
  command("Keyboard shortcuts", "keyboard", openShortcuts, "Ctrl /"),
  command("Compact sidebar", "columns", toggleCompact, "Ctrl B"),
  command("Use light theme", "sun", () => view.set({ theme: "light" })),
  command("Use dark theme", "moon", () => view.set({ theme: "dark" })),
  { ...command("Settings", "gear", () => openSettings(), "Ctrl ,"), group: "Settings" },
  ...settingsPages.map(({ id, label, icon }): Result => ({
    key: `page ${id}`, group: "Settings", label, trail: "Settings", face: icon, run: () => openSettings(id),
  })),
];

function search(query: string, { bots, conversations, library }: Pick<World, "bots" | "conversations" | "library">): readonly Result[] {
  const typed = query.trim();
  const needle = typed.toLowerCase();
  const hit = (text: string) => text.toLowerCase().includes(needle);
  const people = bots
    .filter((bot) => !bot.hidden && hit(bot.name))
    .map((bot): Result => ({ key: `bot ${bot.id}`, group: "Bots", label: bot.name, note: bot.preview, face: bot, run: () => selectBot(bot.id) }));
  if (!needle) return [...people.slice(0, 6), ...COMMANDS.slice(0, 4)];

  const { shown, total } = findMessages(typed, { bots, conversations });
  const messages = shown.map(({ bot, item, text }): Result => ({
    key: `message ${bot.id} ${item.id}`,
    group: "Messages",
    ...(total > shown.length && { heading: `Messages · first ${shown.length} of ${total}` }),
    label: text,
    parts: snippet(text, typed),
    note: bot.name,
    face: bot,
    run: () => {
      /* The new chat scrolls to its end as it renders, so it must render before the jump. */
      flushSync(() => selectBot(bot.id));
      jumpToMessage(item.id);
    },
  }));
  const files = bots.flatMap((bot) =>
    (library[bot.id] ?? [])
      .filter((file) => hit(file.name))
      .map((file): Result => ({
        key: `file ${bot.id} ${file.name}`, group: "Library", label: file.name, note: bot.name, face: "page", run: () => openFile(file),
      })),
  );
  const commands = COMMANDS.filter(({ trail = "", label }) => hit(`${trail} ${label}`));
  return [...people, ...messages, ...files.slice(0, 5), ...commands];
}

const rowId = (index: number) => `palette-${index}`;

const MATCH = { background: "rgba(250, 176, 48, 0.36)", color: "inherit" };
const Marked = ({ parts }: { parts: readonly string[] }) => parts.map((part, i) => (i % 2 ? <mark style={MATCH} key={i}>{part}</mark> : part));

interface PaletteRowProps {
  result: Result;
  index: number;
  marked: boolean;
  onMark: (index: number) => void;
  onRun: (result: Result) => void;
}
const PaletteRow = ({ result, index, marked, onMark, onRun }: PaletteRowProps) => (
  <button
    className="palette-row"
    role="option"
    id={rowId(index)}
    data-index={index}
    tabIndex={-1}
    aria-selected={marked}
    onPointerMove={() => onMark(index)}
    onClick={() => onRun(result)}
  >
    {typeof result.face === "string" ? (
      <i>
        <Icon name={result.face} size={18} />
      </i>
    ) : (
      <Avatar bot={result.face} size="28px" />
    )}
    <span>
      <b>
        {result.trail && (
          <em>
            {result.trail}
            <Icon name="chevronRight" size={13} />
          </em>
        )}
        {result.parts ? <Marked parts={result.parts} /> : result.label}
      </b>
      {result.note && <small>{result.note}</small>}
    </span>
    {result.hint && <small className="palette-hint">{result.hint}</small>}
  </button>
);

const run = (result: Result) => {
  closeDialog();
  result.run();
};

function Palette() {
  const bots = useWorld((world) => world.bots);
  const conversations = useWorld((world) => world.conversations);
  const library = useWorld((world) => world.library);
  const [query, setQuery] = useState("");
  const [marked, setMarked] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);

  const results = search(query, { bots, conversations, library });
  const at = Math.min(marked, Math.max(0, results.length - 1));

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const chosen = results[at];
    if (step && chosen) {
      const next = (at + step + results.length) % results.length;
      setMarked(next);
      document.getElementById(rowId(next))?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Enter") {
      if (chosen) run(chosen);
    } else return;
    event.preventDefault();
  };

  return (
    <>
      <label className="palette-field">
        <Icon name="search" size={18} />
        <input
          ref={input}
          placeholder="Search Bots, chats, settings..."
          aria-label="Search"
          role="combobox"
          aria-expanded="true"
          aria-controls="palette-list"
          aria-activedescendant={results.length ? rowId(at) : ""}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setMarked(0);
          }}
          onKeyDown={onKeyDown}
        />
      </label>
      <div className="palette-list scrolls" id="palette-list" role="listbox">
        {results.map((result, index) => (
          <Fragment key={result.key}>
            {result.group !== results[index - 1]?.group && <h3>{result.heading ?? result.group}</h3>}
            <PaletteRow result={result} index={index} marked={index === at} onMark={setMarked} onRun={run} />
          </Fragment>
        ))}
        {results.length === 0 && (
          <div className="empty">
            <b>No results</b>
            <p>{`Nothing matches “${query}”.`}</p>
          </div>
        )}
      </div>
    </>
  );
}

export const openPalette = () => openDialog({ className: "dialog-palette", label: "Search", body: <Palette /> });
