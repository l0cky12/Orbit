import type { WorkspaceItem } from "../../core/library/types";
import { languages, voices } from "../../core/sample";
import type { Bot, LibraryItem, Voice } from "../../core/types";
import { copyText } from "../../ui/actions";
import { openMenu, toast, type Anchor } from "../../ui/overlay-state";
import { core, useWorld, view } from "../../ui/session";
import { SORT, type Sort } from "../../ui/state";
import { Avatar, cssVars } from "../Avatar";
import { openFile } from "../dialogs/file";
import { askDelete, openWorkspaceFile, saveToDownloads } from "../dialogs/workspace-file";
import { FILTERS } from "./filters";

export function openSortMenu(anchor: Anchor) {
  const { sort, filter } = view.get();
  const choice = (label: string, checked: boolean, patch: Partial<Sort>) => ({
    label,
    checked,
    run: () => view.set({ sort: { ...sort, ...patch } }),
  });
  openMenu(
    anchor,
    [
      { label: "Sort by", value: sort.by, sub: SORT.by.map((by) => choice(by, by === sort.by, { by })) },
      { label: "Order", value: sort.order, sub: SORT.order.map((order) => choice(order, order === sort.order, { order })) },
      { label: "Group by", value: sort.group, sub: SORT.group.map((group) => choice(group, group === sort.group, { group })) },
      {
        label: "Filter",
        sub: FILTERS.map(({ id, label }) => ({ label, checked: id === filter, run: () => view.set({ filter: id }) })),
      },
    ],
    { side: "end", width: 200 },
  );
}

export function openLibraryItemMenu(anchor: Anchor, botId: string, item: LibraryItem) {
  openMenu(
    anchor,
    [
      { label: "Open", icon: "expand", run: () => openFile(item) },
      { label: "Download", icon: "download", run: () => toast("Fictional file, so there is nothing to download") },
      { label: "Copy name", icon: "copy", run: () => copyText(item.name, "Copied name") },
      "-",
      { label: "Remove", icon: "trash", danger: true, run: () => core.removeLibraryItem({ botId, name: item.name }) },
    ],
    { side: "end", width: 170 },
  );
}

export function openWorkspaceItemMenu(anchor: Anchor, item: WorkspaceItem) {
  openMenu(
    anchor,
    [
      { label: "Open", icon: "expand", run: () => openWorkspaceFile(item) },
      { label: "Save to Downloads", icon: "download", run: () => void saveToDownloads(item) },
      { label: "Copy path", icon: "copy", run: () => copyText(item.path, "Copied path") },
      "-",
      { label: "Delete", icon: "trash", danger: true, run: () => askDelete(item) },
    ],
    { side: "end", width: 200 },
  );
}

const SPEEDS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];

function VoicePanel({ botId }: { botId: string }) {
  const bot = useWorld((world) => world.bots.find(({ id }) => id === botId));
  if (!bot) return null;
  const { voice } = bot;
  const change = (patch: Partial<Voice>) => core.updateBot({ botId, patch: { voice: { ...voice, ...patch } } });
  const last = SPEEDS.length - 1;
  const at = SPEEDS.indexOf(voice.speed);
  return (
    <div className="voice-panel">
      <label className="voice-speed">
        <span>Speed</span>
        <input
          type="range"
          min="0"
          max={last}
          value={at}
          aria-label="Speed"
          style={cssVars({ "--at": `${(at / last) * 100}%` })}
          onChange={(event) => change({ speed: SPEEDS[event.target.valueAsNumber] ?? 1 })}
        />
        <output>{`${voice.speed.toFixed(1)}x`}</output>
      </label>
      <div className="voice-grid">
        {voices.map(({ name, note }) => (
          <button key={name} data-voice={name} aria-pressed={name === voice.name} onClick={() => change({ name })}>
            <span>{name === voice.name && <Avatar bot={bot} size="16px" />}</span>
            <b>{name}</b>
            <small>{note}</small>
          </button>
        ))}
      </div>
      <p>Names here are placeholders. Choose the playback voice in Settings › Voice › Read aloud.</p>
    </div>
  );
}

export const openVoiceMenu = (anchor: Anchor, botId: string) =>
  openMenu(anchor, [{ body: <VoicePanel botId={botId} /> }], { side: "end", width: 268 });

export const openLanguageMenu = (anchor: Anchor, bot: Bot) =>
  openMenu(
    anchor,
    languages.map((language) => ({
      label: language,
      checked: language === bot.language,
      run: () => core.updateBot({ botId: bot.id, patch: { language } }),
    })),
    { side: "end", width: 160 },
  );
