import { Fragment, useEffect, useMemo, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { matchSkills } from "../../core/skills/pick";
import type { SkillSummary } from "../../core/skills/types";
import type { Bot, World } from "../../core/types";
import type { IconName } from "../../lib/icon-paths";
import { isNative, shell, type FoundMessages } from "../../native/bridge";
import { selectBot, toggleSidebar } from "../../ui/actions";
import { closeDialog, openDialog } from "../../ui/overlay-state";
import { core, useCurrentBot, useWorld, view } from "../../ui/session";
import { skills as skillStore, useBotSkills } from "../../ui/skills";
import { Avatar } from "../Avatar";
import { team } from "../multi-agent/state";
import { askNewSection } from "../sidebar/section-dialogs";
import { Icon } from "../Icon";
import { openObsidian } from "../connectors/ObsidianDetail";
import { openRoutines } from "../routines/Routines";
import { openApps, openSkills } from "./apps";
import { openCreateBot } from "./bot-dialogs";
import { openFile } from "./file";
import { findMessages, foundInAgentd, jumpToMessage, searchTarget } from "./palette-jump";
import { openSettings, settingsPages } from "./settings";
import { openShortcuts } from "./shortcuts";

interface Result {
  readonly key: string;
  readonly rowKey?: string;
  readonly group: "Bots" | "Skills" | "Routines" | "Messages" | "Library" | "Commands" | "Settings" | "Skills · by description";
  readonly heading?: string;
  readonly label: string;
  readonly parts?: readonly string[];
  readonly face: Bot | IconName;
  readonly note?: string;
  readonly trail?: string;
  readonly hint?: string;
  readonly keywords?: string;
  readonly run: () => void;
}

const command = (label: string, face: IconName, run: () => void, hint = ""): Result => ({
  key: `command ${label}`, group: "Commands", label, face, hint, run,
});

const COMMANDS: readonly Result[] = [
  command("Create Bot", "plus", () => openCreateBot(), "Ctrl N"),
  { ...command("Create section", "folderPlus", () => askNewSection()), keywords: "group sidebar" },
  { ...command("Apps", "apps", openApps, "Ctrl Shift M"), keywords: "connectors google" },
  { ...command("Manage skills", "page", () => openSkills()), keywords: "packs download" },
  command("Keyboard shortcuts", "keyboard", openShortcuts, "Ctrl /"),
  command("Toggle sidebar", "columns", toggleSidebar, "Ctrl B"),
  command("Use light theme", "sun", () => view.set({ theme: "light" })),
  command("Use dark theme", "moon", () => view.set({ theme: "dark" })),
  { ...command("Settings", "gear", () => openSettings(), "Ctrl ,"), group: "Settings" },
  ...settingsPages.map(({ id, label, icon }): Result => ({
    key: `page ${id}`, group: "Settings", label, trail: "Settings", face: icon, run: () => openSettings(id),
  })),
];

const GROUP_LIMIT = 5;

function openSkill(skill: SkillSummary) {
  if (skill.pack || !skill.provider) openSkills(skill);
  else if (skill.provider === "Obsidian") openObsidian();
  else openSettings("skills", skill.slug);
}

const skillResult = (skill: SkillSummary): Result => ({
  key: `skill ${skill.slug}`, group: "Skills", label: skill.name, note: skill.description, face: "page", run: () => openSkill(skill),
});

const JUMP_TIMEOUT_MS = 10_000;
let stopWaiting: (() => void) | undefined;

function openMessage(botId: string, itemId: string) {
  stopWaiting?.();
  /* The new chat scrolls to its end as it renders, so it must render before the jump. */
  flushSync(() => selectBot(botId));
  const jump = () => jumpToMessage(searchTarget(core.snapshot().conversations[botId], itemId));
  if (jump()) return;
  /* agentd can find a message before its event reaches this window. */
  let frame: number | undefined;
  function stop() {
    if (stopWaiting !== stop) return;
    stopWaiting = undefined;
    if (frame !== undefined) cancelAnimationFrame(frame);
    clearTimeout(timer);
    unsubscribe();
    unwatchView();
    unwatchTeam();
  }
  function checkNavigation() {
    if (view.get().selected !== botId || team.get().open !== null) stop();
  }
  function retry() {
    if (frame !== undefined || core.snapshot().conversations[botId]?.phase !== "ready") return;
    frame = requestAnimationFrame(() => {
      frame = undefined;
      if (stopWaiting === stop && jump()) stop();
    });
  }
  const unsubscribe = core.subscribe(retry);
  const unwatchView = view.subscribe(checkNavigation);
  const unwatchTeam = team.subscribe(checkNavigation);
  const timer = setTimeout(stop, JUMP_TIMEOUT_MS);
  stopWaiting = stop;
  retry();
}

interface Searched extends Pick<World, "bots" | "conversations" | "library"> {
  readonly skills: readonly SkillSummary[];
  readonly found?: FoundMessages | undefined;
}
export function search(query: string, { bots, skills, conversations, library, found }: Searched): readonly Result[] {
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
  const foundInWindow = () => {
    const { shown, total } = findMessages(typed, { bots, conversations });
    return { shown: shown.map(({ bot, item, parts }) => ({ bot, itemId: item.id, parts })), total };
  };
  const { shown, total } = found?.total ? { shown: foundInAgentd(found, bots), total: found.total } : foundInWindow();
  const messages = shown.map(({ bot, itemId, parts }): Result => ({
    key: `message ${bot.id} ${itemId}`,
    // A selection can precede either the daemon answer or the history that identifies its row.
    rowKey: `message ${bot.id} ${searchTarget(conversations[bot.id], itemId)}`,
    group: "Messages",
    ...(total > shown.length && { heading: `Messages · first ${shown.length} of ${total}` }),
    label: parts.join(""),
    parts,
    note: bot.hidden ? `${bot.name} · Archived` : bot.name,
    face: bot,
    run: () => openMessage(bot.id, itemId),
  }));
  const files = bots.flatMap((bot) =>
    (library[bot.id] ?? [])
      .filter((file) => hit(file.name))
      .map((file): Result => ({
        key: `file ${bot.id} ${file.name}`, group: "Library", label: file.name, note: bot.name, face: "page", run: () => openFile(file),
      })),
  );
  const commands = COMMANDS.filter(({ trail = "", label, keywords = "" }) => hit(`${trail} ${label} ${keywords}`));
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

const TYPING_MS = 120;

function useAgentdSearch(query: string): FoundMessages | undefined {
  const [answer, setAnswer] = useState<{ readonly query: string; readonly found: FoundMessages }>();
  useEffect(() => {
    if (!isNative || !query) return;
    let wanted = true;
    const timer = setTimeout(async () => {
      const botIds = core.snapshot().bots.map(({ id }) => id);
      const found = await shell.searchMessages(query, botIds).catch(() => undefined);
      if (wanted) setAnswer(found && { query, found });
    }, TYPING_MS);
    return () => {
      wanted = false;
      clearTimeout(timer);
      setAnswer(undefined);
    };
  }, [query]);
  return answer?.query === query ? answer.found : undefined;
}

export function paletteKeyDown(event: KeyboardEvent, results: readonly Result[], at: number, setChosen: (key: string) => void) {
  if (event.nativeEvent.isComposing) return;
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  const chosen = results[at];
  const next = (at + step + results.length) % results.length;
  const neighbor = results[next];
  if (step && neighbor) {
    setChosen(neighbor.key);
    document.getElementById(rowId(next))?.scrollIntoView({ block: "nearest" });
  } else if (event.key === "Enter") {
    if (chosen) run(chosen);
  } else return;
  event.preventDefault();
}

function Palette() {
  const bots = useWorld((world) => world.bots);
  const conversations = useWorld((world) => world.conversations);
  const library = useWorld((world) => world.library);
  const [query, setQuery] = useState("");
  const { list } = useBotSkills(useCurrentBot()?.id ?? "");
  const [first, setFirst] = useState<string | null>();
  const [chosen, setChosen] = useState<string>();
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => input.current?.focus(), []);
  useEffect(() => void skillStore.load(), []);

  const found = useAgentdSearch(query.trim());
  const skills = list?.skills;
  const results = useMemo(
    () => search(query, { bots, skills: skills ?? [], conversations, library, found }),
    [query, bots, skills, conversations, library, found],
  );
  /* Capture the first key only on edits, even if there were no matches. Late skills keep
     that selection, but agentd can reorder messages unless the user chose a row. */
  if (first === null) {
    setFirst(results[0]?.key);
    return null;
  }
  const marked = chosen ?? (found?.total ? undefined : first);
  const at = marked === undefined ? 0 : Math.max(0, results.findIndex(({ key, rowKey }) => key === marked || rowKey === marked));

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
            setFirst(null);
            setChosen(undefined);
          }}
          onKeyDown={event => paletteKeyDown(event, results, at, setChosen)}
        />
      </label>
      <div className="palette-list scrolls" id="palette-list" role="listbox">
        {results.map((result, index) => (
          <Fragment key={result.key}>
            {result.group !== results[index - 1]?.group && <h3>{result.heading ?? result.group}</h3>}
            <PaletteRow result={result} index={index} marked={index === at} onMark={setChosen} onRun={run} />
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
