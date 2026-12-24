import { Fragment, useEffect, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { matchSkills } from "../../core/skills/pick";
import type { SkillSummary } from "../../core/skills/types";
import type { Bot, World } from "../../core/types";
import type { IconName } from "../../lib/icon-paths";
import { selectBot, toggleCompact } from "../../ui/actions";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { useWorld, view } from "../../ui/session";
import { skills as skillStore, useSkills } from "../../ui/skills";
import { Avatar } from "../Avatar";
import { Icon } from "../Icon";
import { openRoutines } from "../routines/Routines";
import { openApps } from "./apps";
import { openCreateBot } from "./bot-dialogs";
import { openFile } from "./file";
import { findMessages, jumpToMessage, snippet } from "./palette-jump";
import { openSettings, settingsPages } from "./settings";
import { openShortcuts } from "./shortcuts";

interface Result {
  readonly key: string;
  readonly group: "Bots" | "Skills" | "Routines" | "Messages" | "Library" | "Commands" | "Settings" | "Skills · by description";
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

const GROUP_LIMIT = 5;

const skillResult = ({ slug, name, description }: SkillSummary): Result => ({
  key: `skill ${slug}`, group: "Skills", label: name, note: description, face: "page", run: () => openSettings("skills", slug),
});

interface Searched extends Pick<World, "bots" | "conversations" | "library"> {
  readonly skills: readonly SkillSummary[];
}
export function search(query: string, { bots, skills, conversations, library }: Searched): readonly Result[] {
  const typed = query.trim();
  const needle = typed.toLowerCase();
  const hit = (text: string) => text.toLowerCase().includes(needle);
  const people = bots
    .filter((bot) => !bot.hidden && hit(bot.name))
    .map((bot): Result => ({ key: `bot ${bot.id}`, group: "Bots", label: bot.name, note: bot.preview, face: bot, run: () => selectBot(bot.id) }));
  if (!needle) return [...people.slice(0, 6), ...COMMANDS.slice(0, 4)];

  const matching = matchSkills(skills, typed);
  const named = matching.named.slice(0, GROUP_LIMIT).map(skillResult);
  /* A common word is in many descriptions, so these come last and never take Enter from another match. */
  const described = matching.described
    .slice(0, GROUP_LIMIT - named.length)
    .map((skill): Result => ({ ...skillResult(skill), group: "Skills · by description" }));
  const routines = bots.flatMap((bot) =>
    bot.routines
      .filter(({ title }) => hit(title))
      .map(({ id, title, on }): Result => ({
        key: `routine ${bot.id} ${id}`,
        group: "Routines",
        label: title,
        note: on ? bot.name : `${bot.name} · Paused`,
        face: "clock",
        run: () => openRoutines(bot.id, id),
      })),
  );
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
  return [...people, ...named, ...routines.slice(0, GROUP_LIMIT), ...messages, ...files.slice(0, GROUP_LIMIT), ...commands, ...described];
}

const rowId = (index: number) => `palette-${index}`;

const MATCH = { background: "rgba(250, 176, 48, 0.36)", color: "inherit" };
const Marked = ({ parts }: { parts: readonly string[] }) => parts.map((part, i) => (i % 2 ? <mark style={MATCH} key={i}>{part}</mark> : part));

interface PaletteRowProps {
  result: Result;
  index: number;
  marked: boolean;
  onMark: (key: string) => void;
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
    onPointerMove={() => onMark(result.key)}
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
  const { list } = useSkills();
  const [marked, setMarked] = useState<string | null>(null);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => void skillStore.load(), []);

  const find = (text: string) => search(text, { bots, skills: list?.skills ?? [], conversations, library });
  const results = find(query);
  /* The mark follows its row, because the skills can load after the other results are on the page. */
  const at = Math.max(0, results.findIndex(({ key }) => key === marked));

  const onKeyDown = (event: KeyboardEvent) => {
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const chosen = results[at];
    const next = (at + step + results.length) % results.length;
    const neighbor = results[next];
    if (step && neighbor) {
      setMarked(neighbor.key);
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
            setMarked(find(event.target.value)[0]?.key ?? null);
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
