import { useSyncExternalStore } from "react";
import { createMock } from "../core/mock";
import { parseWorld } from "../core/saved";
import type { Bot, Item, Mood, Status, World } from "../core/types";
import { plainText } from "../core/text";
import { nowhere, openDocument, type StorageTrouble } from "../lib/storage";
import { createStore, useStore } from "../lib/store";
import { announce, toast } from "./overlay-state";
import { params } from "./params";
import { firstView, freshChat, parseView, savedPart, THEMES, type SavedView, type View } from "./state";

const TROUBLE = {
  unreadable: "Saved data could not be read. Orbit opened the sample and kept the old copy.",
  unsaved: "Changes are not being saved in this window",
} satisfies Record<StorageTrouble, string>;

const reported = new Set<StorageTrouble>();
const onTrouble = (trouble: StorageTrouble) => {
  if (!reported.has(trouble)) toast(TROUBLE[trouble]);
  reported.add(trouble);
};

const savedWorld = params.frozen
  ? nowhere
  : openDocument({ key: "orbit.world", version: 1, parse: parseWorld, onTrouble });
const savedView = params.frozen
  ? nowhere
  : openDocument<SavedView>({ key: "orbit.interface", version: 1, parse: parseView, onTrouble });

/** The Bots. The interface talks to them only through `Core`, apart from the inspection handle. */
export const core = createMock({ saved: savedWorld, delay: params.slow });

const saved = savedView.read() ?? firstView;
export const view = createStore<View>({
  ...saved,
  ...freshChat,
  theme: THEMES.find((theme) => theme === params.theme) ?? saved.theme,
  selected: params.bot ?? saved.selected,
});

/* The view also holds passing state, such as an open drawer. That is no reason to save. */
let lastSaved = JSON.stringify(savedPart(view.get()));
view.subscribe(() => {
  const part = savedPart(view.get());
  const content = JSON.stringify(part);
  if (content === lastSaved) return;
  lastSaved = content;
  savedView.write(part);
});

function watchMedia(query: string) {
  const list = matchMedia(query);
  return {
    get: () => list.matches,
    subscribe(listener: () => void) {
      list.addEventListener("change", listener);
      return () => list.removeEventListener("change", listener);
    },
  };
}
type Media = ReturnType<typeof watchMedia>;

const sizes = {
  narrow: watchMedia("(max-width: 1099px)"),
  rail: watchMedia("(max-width: 899px)"),
  single: watchMedia("(max-width: 619px)"),
};
const prefersDark = watchMedia("(prefers-color-scheme: dark)");

const useMedia = ({ get, subscribe }: Media) => useSyncExternalStore(subscribe, get);

const isDetailsOpen = ({ details, drawer }: Pick<View, "details" | "drawer">, narrow: boolean) =>
  narrow ? drawer === "details" : details;

export const isNarrow = () => sizes.narrow.get();
export const detailsOpen = () => isDetailsOpen(view.get(), isNarrow());

/** How the three panes are arranged at this window size. */
export function useLayout() {
  const narrow = useMedia(sizes.narrow);
  const rail = useMedia(sizes.rail);
  const single = useMedia(sizes.single);
  const drawer = useView((v) => v.drawer);
  const compact = useView((v) => v.compact);
  const details = useView((v) => v.details);
  return {
    narrow,
    single,
    compact: !single && (compact || rail),
    detailsOpen: isDetailsOpen({ details, drawer }, narrow),
    sidebarOpen: single && drawer === "sidebar",
  };
}

export function useTheme(): "light" | "dark" {
  const theme = useView((v) => v.theme);
  const dark = useMedia(prefersDark);
  if (theme !== "system") return theme;
  return dark ? "dark" : "light";
}

export const useWorld = <S>(select: (world: World) => S): S => useStore({ get: core.snapshot, subscribe: core.subscribe }, select);
export const useView = <S>(select: (value: View) => S): S => useStore(view, select);

/** The Bot on screen. A selection that no longer exists, such as a deleted Bot, falls back to the first one. */
const pick = (bots: readonly Bot[], selected: string) => bots.find((bot) => bot.id === selected) ?? bots[0];

export const currentBot = () => pick(core.snapshot().bots, view.get().selected);

export function useCurrentBot(): Bot | undefined {
  const selected = useView((v) => v.selected);
  return useWorld((world) => pick(world.bots, selected));
}

const NO_ITEMS: readonly Item[] = [];
const itemsIn = (world: World, id: string) => {
  const conversation = world.conversations[id];
  return conversation?.phase === "ready" ? conversation.items : NO_ITEMS;
};
export const itemsOf = (id: string) => itemsIn(core.snapshot(), id);
export const useItems = (id: string) => useWorld((world) => itemsIn(world, id));

export const useStatus = (id: string): Status | undefined => useWorld((world) => world.status[id]);
export const useMood = (bot: Bot): Mood => useStatus(bot.id)?.state ?? (bot.resting ? "sleeping" : "idle");

/** Reads out what the Bot on screen says as it arrives. Text that was there already is left alone. */
function announceReplies() {
  let before = core.snapshot();
  core.subscribe(() => {
    const now = core.snapshot();
    const bot = currentBot();
    const known = bot && before.conversations[bot.id];
    if (bot && known?.phase === "ready" && known !== now.conversations[bot.id]) {
      const ids = new Set(known.items.map((item) => item.id));
      for (const item of itemsIn(now, bot.id)) {
        if (item.kind === "text" && item.from === "bot" && !ids.has(item.id)) announce(`${bot.name}: ${plainText(item)}`);
      }
    }
    before = now;
  });
}

export async function start() {
  announceReplies();
  for (const size of Object.values(sizes)) size.subscribe(() => view.set({ drawer: null }));
  await core.load();
  const bot = currentBot();
  if (!bot) return;
  view.set({ selected: bot.id });
  core.open(bot.id);
}
