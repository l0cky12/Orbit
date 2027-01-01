import { useEffect } from "react";
import { useStore } from "../../lib/store";
import { isNative } from "../../native/bridge";
import { toggleDetails } from "../../ui/actions";
import { library } from "../../ui/library";
import { closeDialog, openMenu, type MenuEntry } from "../../ui/overlay-state";
import { detailsOpen, useWorld, view } from "../../ui/session";
import { skills, useBotSkills } from "../../ui/skills";
import { openSkills } from "../dialogs/apps";
import { openFile } from "../dialogs/file";
import { openWorkspaceFile } from "../dialogs/workspace-file";
import { IconTile, Setting } from "./Setting";

const SHOWN = 5;
const WIDTH = 280;

const summary = (names: readonly string[], many: string) => (names.length > 1 ? `${names.length} ${many}` : names[0] ?? "None yet");

function Skills({ botId }: { botId: string }) {
  const { list, trouble } = useBotSkills(botId);
  useEffect(() => void skills.load(), []);
  const available = list?.skills ?? [];
  const entries: MenuEntry[] = [
    ...available.slice(0, SHOWN).map((skill) => ({ label: skill.name, icon: "page" as const, run: () => openSkills(skill) })),
    ...(available.length ? ["-" as const] : []),
    { label: "Manage skills", icon: "gear", run: () => openSkills() },
  ];
  return (
    <Setting
      name="skills" label="Skills" picture={<IconTile name="page" />} opens="menu"
      value={list ? summary(available.map(({ name }) => name), "skills") : trouble ? "Unavailable" : "Loading…"}
      onOpen={(anchor) => openMenu(anchor, entries, { width: WIDTH })}
    />
  );
}

function openLibrary() {
  closeDialog();
  view.set({ tab: "library" });
  if (!detailsOpen()) toggleDetails();
}

function References({ botId }: { botId: string }) {
  const kept = useWorld((world) => world.library[botId]);
  const { items, trouble } = useStore(library, (state) => state);
  useEffect(() => {
    if (isNative) library.requestRefresh();
  }, []);
  const files = isNative
    ? items?.map((item) => ({ name: item.path, open: () => openWorkspaceFile(item) }))
    : (kept ?? []).map((item) => ({ name: item.name, open: () => openFile(item) }));
  const entries: MenuEntry[] = [
    ...(files ?? []).slice(0, SHOWN).map(({ name, open }) => ({ label: name, icon: "page" as const, run: open })),
    ...(files?.length ? ["-" as const] : []),
    { label: "Open the Library", icon: "folderPlus", run: openLibrary },
  ];
  return (
    <Setting
      name="references" label="References" picture={<IconTile name="paperclip" />} opens="menu"
      value={files ? summary(files.map(({ name }) => name), "files") : trouble ? "Unavailable" : "Loading…"}
      onOpen={(anchor) => openMenu(anchor, entries, { width: WIDTH })}
    />
  );
}

export const Knowledge = ({ botId }: { botId: string }) => (
  <section aria-label="Skills and references">
    <h3>Skills and references</h3>
    <div className="bot-knowledge"><Skills botId={botId} /><References botId={botId} /></div>
  </section>
);
