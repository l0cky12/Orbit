import { useSyncExternalStore } from "react";
import { CHIEF_OF_STAFF, freshWorld } from "../core/fresh";
import { createMock, type Mock, type SavedCopy } from "../core/mock";
import { parseWorld, type SavedWorld } from "../core/saved";
import type { Bot, Item, Mood, Status, World } from "../core/types";
import { newAnnouncements } from "../core/text";
import { object } from "../lib/parse";
import { openDocument, type StorageTrouble } from "../lib/storage";
import { createStore, useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { createNative, type News, withoutMessage } from "../native/core";
import { openShellStorage } from "../native/documents";
import { announce, toast } from "./overlay-state";
import { params, showsSample } from "./params";
import { firstView, freshChat, parseView, savedPart, SELECTORS, THEMES, type SavedView, type View } from "./state";

const TROUBLE = {
  unreadable: "Saved data could not be read. Orbit started over and kept the old copy.",
  unsaved: "Changes are not being saved in this window",
} satisfies Record<StorageTrouble, string>;

const reported = new Set<StorageTrouble>();
export const onTrouble = (trouble: StorageTrouble) => {
  if (!reported.has(trouble)) toast(TROUBLE[trouble]);
  reported.add(trouble);
};

interface Saved {
  world?: SavedWorld;
  view: SavedView;
}

let encodedWorld: { world: SavedWorld; text: string } | undefined;
let worldExposed = false;

/** The inspector hands out live data that callers can keep and mutate. */
export function exposeWorldData<T>(value: T): T {
  worldExposed = true;
  encodedWorld = undefined;
  return value;
}

function serializeBrowserOrbit(value: Saved, version: number) {
  if (worldExposed) return JSON.stringify({ version, value });
  const { world, view } = value;
  if (world !== encodedWorld?.world) {
    encodedWorld = world && { world, text: JSON.stringify(world) };
  }
  const worldField = encodedWorld ? `"world":${encodedWorld.text},` : "";
  return `{"version":${version},"value":{${worldField}"view":${JSON.stringify(view)}}}`;
}

const shellStorage = isNative ? await openShellStorage(() => onTrouble("unsaved")) : null;

export const uiStorage = () => shellStorage ?? localStorage;
/** The desktop app writes to disk after `setItem` returns, so a write that must not get lost waits for this. */
export const savedToDisk = async (key: string) => shellStorage?.settled(key) ?? true;

const orbit = params.frozen
  ? null
  : openDocument<Saved>({
      storage: uiStorage,
      key: "orbit",
      version: 1,
      parse: object<Saved>({ view: parseView }, { world: parseWorld }),
      onTrouble,
      ...(!isNative && { serialize: serializeBrowserOrbit }),
    });
const saved = orbit?.read() ?? null;
export const hadSavedData = saved !== null;

let world = saved?.world ?? (showsSample ? undefined : freshWorld());
const savedCopy: SavedCopy = {
  read: () => world,
  write(next) {
    world = next;
    save();
  },
};

const newsListeners = new Set<(news: News) => void>();
export const onNews = (listener: (news: News) => void) => newsListeners.add(listener);

const turnListeners = new Set<() => void>();
export function onTurnEnded(listener: () => void) {
  turnListeners.add(listener);
  return () => void turnListeners.delete(listener);
}

/** Text that was refused goes above what the user wrote since. */
export function withTextBack(botId: string, text: string): Pick<View, "drafts"> {
  const { drafts } = view.get();
  const draft = drafts[botId];
  return { drafts: { ...drafts, [botId]: draft ? `${text}\n${draft}` : text } };
}

export const native = isNative
  ? createNative({
      shell,
      saved: savedCopy,
      onRefused({ botId, text, replyTo }, error) {
        const { replyTo: newer } = view.get();
        view.set({
          ...withTextBack(botId, text),
          ...(replyTo && !newer && currentBot()?.id === botId && { replyTo }),
        });
        toast(troubleOf(error));
      },
      onArrived({ botId, text, replyTo }) {
        const { drafts, replyTo: current } = view.get();
        const draft = drafts[botId] ?? "";
        const rest = withoutMessage(draft, text);
        if (rest === draft) return;
        view.set({
          drafts: { ...drafts, [botId]: rest },
          ...(replyTo && replyTo === current && { replyTo: null }),
        });
      },
      onTrouble: (error) => toast(troubleOf(error)),
      onNews: (news) => newsListeners.forEach((listener) => listener(news)),
      onTurnEnded: () => turnListeners.forEach((listener) => listener()),
    })
  : null;

export const core: Mock = native ?? createMock({ saved: savedCopy, delay: params.slow, ...(!showsSample && { resetWorld: freshWorld }) });

export const startView: SavedView = showsSample ? firstView : {
  ...firstView, selected: CHIEF_OF_STAFF.id, prefs: { ...firstView.prefs, picksModel: true },
};
const savedView = saved?.view ?? startView;
export const view = createStore<View>({
  ...savedView,
  ...freshChat,
  theme: THEMES.find((theme) => theme === params.theme) ?? savedView.theme,
  selected: params.bot ?? savedView.selected,
});

const content = (): Saved => ({ ...(world && { world }), view: savedPart(view.get()) });
orbit?.markCurrent(content());
let saving = false;
function save() {
  if (!orbit || saving) return;
  saving = true;
  queueMicrotask(() => {
    saving = false;
    orbit.writeIfChanged(content());
  });
}
view.subscribe(save);

/** Writes the Bots list even when it did not change, because the disk can have refused the same list before. */
export async function saveNow() {
  if (orbit && !orbit.write(content())) return false;
  return savedToDisk("orbit");
}

const selector = SELECTORS.find((each) => each === params.selector);
if (selector) view.set({ prefs: { ...view.get().prefs, selector } });

export async function refreshSaved() {
  await shellStorage?.refresh();
  const next = orbit?.read();
  if (!next) return;
  if (next.world) {
    world = next.world;
    native?.adopt(world);
  }
  const { theme, prefs } = next.view;
  view.set({ theme, prefs });
}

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
export const isRail = () => sizes.rail.get();
export const detailsOpen = () => isDetailsOpen(view.get(), isNarrow());

export function useLayout() {
  const narrow = useMedia(sizes.narrow);
  const rail = useMedia(sizes.rail);
  const single = useMedia(sizes.single);
  const drawer = useView((v) => v.drawer);
  const compact = useView((v) => v.compact);
  const details = useView((v) => v.details);
  const sidebarOpen = rail && drawer === "sidebar";
  return {
    narrow,
    rail: rail && !single,
    single,
    compact: !single && (rail ? !sidebarOpen : compact),
    detailsOpen: isDetailsOpen({ details, drawer }, narrow),
    sidebarOpen,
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

const pick = (bots: readonly Bot[], selected: string) => bots.find((bot) => bot.id === selected) ?? bots[0];

export const hasChief = () => core.snapshot().bots.some(({ id }) => id === CHIEF_OF_STAFF.id);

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

function announceReplies() {
  let before = core.snapshot();
  core.subscribe(() => {
    const now = core.snapshot();
    const bot = currentBot();
    const known = bot && before.conversations[bot.id];
    if (bot && known?.phase === "ready" && known !== now.conversations[bot.id]) {
      for (const text of newAnnouncements(known.items, itemsIn(now, bot.id))) announce(`${bot.name}: ${text}`);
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
  orbit?.markCurrent(content());
  core.open(bot.id);
}
