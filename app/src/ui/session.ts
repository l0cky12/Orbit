import { useSyncExternalStore } from "react";
import { firstBot } from "../core/first-bot";
import { CHIEF_OF_STAFF, freshWorld } from "../core/fresh";
import { createMock, type Mock, type SavedCopy } from "../core/mock";
import { parseCachedWorld, parseWorld, type SavedWorld } from "../core/saved";
import type { Bot, Item, Mood, Status, World } from "../core/types";
import { isWaiting } from "../core/routines";
import { newAnnouncements } from "../core/text";
import { flag, number, object } from "../lib/parse";
import { movedKey, openDocument, type StorageTrouble } from "../lib/storage";
import { createStore, useStore } from "../lib/store";
import { firstVoice } from "../core/voice/config";
import { isNative, isWindows, shell, troubleOf } from "../native/bridge";
import { createNative, type News, withoutMessage } from "../native/core";
import { isMainWindow, openShellStorage } from "../native/documents";
import { appearanceOf, PREFERENCE_CHECKPOINT, preferenceSync } from "../native/preference-sync";
import { createHomeSync, type HomeStatus } from "../native/home";
import { createRoutineSuggestions } from "../native/routine-suggestions";
import { announce, toast } from "./overlay-state";
import { params, showsSample } from "./params";
import { firstView, freshChat, NO_CALL, parseView, savedPart, SELECTORS, THEMES, type SavedView, type View } from "./state";

const TROUBLE = {
  unreadable: "Saved data could not be read. Skydocked started over and kept the old copy.",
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
  draftRevision?: number;
  recoveredPreferences?: boolean;
}

let encodedWorld: { world: SavedWorld; text: string } | undefined;
let worldExposed = false;

/** Inspector callers can keep and mutate records they read or supply. */
export function exposeWorldData<T>(value: T): T {
  worldExposed = true;
  encodedWorld = undefined;
  return value;
}

function serializeForBrowser(value: Saved, version: number) {
  if (worldExposed) return JSON.stringify({ version, value });
  const { world, view } = value;
  if (world !== encodedWorld?.world) {
    encodedWorld = world && { world, text: JSON.stringify(world) };
  }
  const worldField = encodedWorld ? `"world":${encodedWorld.text},` : "";
  return `{"version":${version},"value":{${worldField}"view":${JSON.stringify(view)}}}`;
}

async function readMode(): Promise<HomeStatus | { kind: "error"; message: string }> {
  if (!isNative) return { kind: "local" };
  try {
    const status = await shell.homeStatus();
    if (status.kind === "local" || status.kind === "home") return status;
    throw new Error("Unknown Skydocked Home status.");
  } catch (error) {
    return { kind: "error", message: troubleOf(error) };
  }
}

export const mode = await readMode();
const shared = mode.kind === "home";

const shellStorage = isNative ? await openShellStorage(onTrouble) : null;

export const uiStorage = () => shellStorage ?? localStorage;
/** The desktop app writes to disk after `setItem` returns, so a write that must not get lost waits for this. */
export const savedToDisk = async (key: string) => shellStorage?.settled(key) ?? true;

/** On the desktop, `Documents` in store.rs moves the old names. */
export const movedDocument = (from: string, to: string) => isNative ? to : movedKey(() => localStorage, from, to);

const APP_KEY = movedDocument("orbit", "skydocked");
const appDocument = params.frozen || mode.kind === "error"
  ? null
  : openDocument<Saved>({
      storage: uiStorage,
      key: APP_KEY,
      version: 1,
      parse: object<Saved>({ view: parseView }, { world: shared ? parseCachedWorld : parseWorld, draftRevision: number, recoveredPreferences: flag }),
      onTrouble,
      ...(!isNative && { serialize: serializeForBrowser }),
    });
const saved = appDocument?.read() ?? null;
export const hadSavedData = shared || saved !== null;

const ownsProfile = shared && isMainWindow && params.point === null;
let world = ownsProfile || mode.kind === "error" || (shared && !saved?.world)
  ? { ...(saved?.world ?? freshWorld()), bots: [] }
  : saved?.world ?? (showsSample ? undefined : freshWorld());

let hasOpened = false;
export const home = ownsProfile ? createHomeSync(shell, (bots, replaced) => {
  const device = new Map((core.snapshot().bots.length ? core.snapshot().bots : saved?.world?.bots ?? []).map((bot) => [bot.id, bot]));
  native?.adopt({
    bots: bots.map((bot) => {
      const local = device.get(bot.id);
      return { ...bot, ...(local?.apps && { apps: local.apps }), ...(local?.unread && { unread: true }) };
    }),
    apps: core.snapshot().apps,
  }, replaced);
  // Message IDs belong to the original session, even if its replacement has the same Bot ID.
  if (replaced.length) {
    const replyTargets = { ...view.get().replyTargets };
    for (const id of replaced) delete replyTargets[id];
    view.set({ replyTargets });
    forgetNotes(replaced);
  }
  const bot = hasOpened ? currentBot() : openingBot(core.snapshot().bots);
  if (bot) {
    hasOpened = true;
    if (bot.id !== view.get().selected || replaced.includes(bot.id)) view.set({ ...freshChat, selected: bot.id });
    core.open(bot.id);
  }
}, () => {
  native?.followAll();
  save();
}, saved?.world && saved.draftRevision !== undefined ? { bots: saved.world.bots, revision: saved.draftRevision } : undefined) : null;

const savedCopy: SavedCopy = {
  read: () => world,
  write(next) {
    world = next;
    home?.edit(next.bots);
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

export function patchReply(botId: string, itemId?: string): Pick<View, "replyTargets"> {
  const replyTargets = { ...view.get().replyTargets };
  if (itemId) replyTargets[botId] = itemId;
  else delete replyTargets[botId];
  return { replyTargets };
}

export function restoreMessage(botId: string, text: string, replyTo?: string | null) {
  view.set({
    ...(text && withTextBack(botId, text)),
    ...(replyTo && !view.get().replyTargets[botId] && patchReply(botId, replyTo)),
  });
}

export const routineSuggestions = isNative && isMainWindow && params.point === null && mode.kind !== "error"
  ? createRoutineSuggestions(shell, () => !document.hidden && document.hasFocus())
  : null;

/** The notes of a chat follow its messages, so they go with them. */
export function forgetNotes(botIds: readonly string[]) {
  const { chatNotes = {}, startedRuns = [] } = view.get();
  view.set({
    chatNotes: Object.fromEntries(Object.entries(chatNotes).filter(([id]) => !botIds.includes(id))),
    startedRuns: startedRuns.filter(({ botId }) => !botIds.includes(botId)),
  });
}

export interface Place {
  readonly cloud: string;
  readonly box: string;
}
/** The Bots that live on a cloud computer. agentd owns the list. */
export const botComputers = createStore<{ readonly places: Readonly<Record<string, Place>> }>({ places: {} });

/** Counts the changes to settings that a Bot asked for. */
export const settingRequests = createStore({ revision: 0 });
export const refreshSettings = () => settingRequests.set({ revision: settingRequests.get().revision + 1 });

export const botCreations = createStore({ revision: 0 });
export function refreshCreatedBots() {
  if (home) void home.refresh();
  else botCreations.set({ revision: botCreations.get().revision + 1 });
}

export const native = isNative
  ? createNative({
      shell,
      saved: savedCopy,
      opensFirst: (bots) => openingBot(bots)?.id,
      ...(routineSuggestions && { routineSuggestions }),
      ...(shared && { hasSession: (id: string) => home?.knows(id) ?? true }),
      onRefused({ botId, text, replyTo }, error) {
        restoreMessage(botId, text, replyTo);
        toast(troubleOf(error));
      },
      onArrived({ botId, text, replyTo }) {
        const { drafts, replyTargets } = view.get();
        const draft = drafts[botId] ?? "";
        const rest = withoutMessage(draft, text);
        if (rest === draft) return;
        view.set({
          drafts: { ...drafts, [botId]: rest },
          ...(replyTo && replyTo === replyTargets[botId] && patchReply(botId)),
        });
      },
      onTrouble: (error) => toast(troubleOf(error)),
      onNews: (news) => newsListeners.forEach((listener) => listener(news)),
      onBotCreated: refreshCreatedBots,
      onSettingRequested: refreshSettings,
      onTurnEnded: () => turnListeners.forEach((listener) => listener()),
    })
  : null;

export const core: Mock = native ?? createMock({ saved: savedCopy, delay: params.slow, ...(!showsSample && { resetWorld: freshWorld }) });

export type ChatChange = "reset" | { botId: string };
export const chatChange = createStore<{ pending: ChatChange | null }>({ pending: null });
export function changingChat(id: string) {
  const { pending } = chatChange.get();
  return pending === "reset" || pending?.botId === id;
}

export const startView: SavedView = showsSample ? firstView : {
  ...firstView, selected: CHIEF_OF_STAFF.id, prefs: { ...firstView.prefs, picksModel: true, fitsPlan: true },
};
const savedView = saved?.view ?? startView;
// Existing v1.1 downloads contain Maple instead of the v1.0 English speaker bank.
const keepMaple = isNative && isMainWindow && !savedView.prefs.voicePack &&
  await shell.kokoroInstalled("legacy").catch(() => false) && !await shell.kokoroInstalled("kokoro").catch(() => false);
export const view = createStore<View>({
  ...savedView,
  ...freshChat,
  ...NO_CALL,
  replyTargets: savedView.replyTargets ?? {},
  theme: THEMES.find((theme) => theme === params.theme) ?? savedView.theme,
  selected: params.bot ?? savedView.selected,
});

// Keep the recovery flag with any defaults saved while disconnected. Clear
// it only once the old checkpoint can no longer publish those defaults.
function recoveryRequired() {
  if (saved) return !!saved.recoveredPreferences;
  if (shellStorage && !shared && appDocument) {
    try { return shellStorage.getItem(PREFERENCE_CHECKPOINT) !== null; }
    catch { return true; }
  }
  return false;
}
let recoveredPreferences = recoveryRequired();

function content(): Saved {
  const draftRevision = home?.draftRevision();
  return { ...(recoveredPreferences && { recoveredPreferences }), ...(world && { world }), view: savedPart(view.get()), ...(draftRevision !== undefined && { draftRevision }) };
}
export const saveViewToDisk = async () => Boolean(appDocument?.write(content())) && await savedToDisk(APP_KEY);
export const preferences = preferenceSync({
  missingSettings: recoveredPreferences,
  recovered: () => { recoveredPreferences = false; },
  settled: () => savedToDisk(APP_KEY),
  api: shell,
  read: () => appearanceOf(view.get()),
  apply: ({ theme, ...changes }) => view.set({ theme, prefs: { ...view.get().prefs, ...changes } }),
  save: saveViewToDisk,
  checkpoint: (key) => uiStorage().getItem(key),
  persist: async (key, value) => {
    uiStorage().setItem(key, value);
    return savedToDisk(key);
  },
});
appDocument?.markCurrent(content());
let saving = false;
function save() {
  if (!appDocument || saving || (home && !home.loaded())) return;
  saving = true;
  queueMicrotask(() => {
    saving = false;
    appDocument.writeIfChanged(content());
  });
}
view.subscribe(save);
if (keepMaple) view.set({ prefs: { ...view.get().prefs, voicePack: "legacy" } });
// An installed Windows voice pack can be used immediately. Preserve explicit provider and model choices.
if (isNative && isMainWindow && isWindows()) {
  const voice = view.get().prefs.voice ?? firstVoice;
  if (voice.engine === "local" && !voice.model) {
    const model = "moonshine-tiny";
    const status = await shell.voiceStatus({ runtime: "model", id: model, language: "" }).catch(() => null);
    if (status?.engine.state === "ready") view.set({ prefs: { ...view.get().prefs, voice: { ...voice, model } } });
  }
  const { prefs } = view.get();
  if (!prefs.voicePack && !prefs.voiceModel && !prefs.speech && await shell.kokoroInstalled("paradee").catch(() => false)) {
    view.set({ prefs: { ...prefs, voicePack: "paradee" } });
  }
}

/** Writes the Bots list even when it did not change, because the disk can have refused the same list before. */
export async function saveNow() {
  if (appDocument && !appDocument.write(content())) return false;
  return savedToDisk(APP_KEY);
}

const selector = SELECTORS.find((each) => each === params.selector);
if (selector) view.set({ prefs: { ...view.get().prefs, selector } });

export async function refreshSaved() {
  await shellStorage?.refresh();
  const next = appDocument?.read();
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

const pick = (bots: readonly Bot[], selected: string) => bots.find((bot) => bot.id === selected) ?? firstBot(bots);

/** The Bot that the window opens on: the last one, unless it is gone or archived. An address can name an archived one. */
export function openingBot(bots: readonly Bot[]): Bot | undefined {
  const bot = pick(bots, view.get().selected);
  return bot?.hidden && bot.id !== params.bot ? firstBot(bots) : bot;
}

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
export function pendingClarification(items: readonly Item[]) {
  const last = items.findLast(item => item.kind === "text" && (item.from === "user" || item.clarification));
  return last?.kind === "text" && last.clarification ? last.id : undefined;
}

/** A question card stays open until it is answered or skipped, whatever the user writes in between. */
export const hasOpenQuestion = (items: readonly Item[]) =>
  pendingClarification(items) !== undefined || items.some((item) => item.kind === "question" && item.state === "open");

/** In the app, agentd knows which approvals still count. The sample has only its messages. */
const asksUser = (world: World, id: string) => {
  const items = itemsIn(world, id);
  return (native ? world.status[id]?.waiting === true : isWaiting(items)) || hasOpenQuestion(items);
};
export const useAsks = (id: string) => useWorld((world) => asksUser(world, id));
/** Joined, so that the list draws again only when another Bot asks. */
export const useAskingBots = () => useWorld((world) => world.bots.flatMap(({ id }) => (asksUser(world, id) ? id : [])).join("\n"));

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
    const restoringSample = !native && showsSample && chatChange.get().pending === "reset";
    if (!restoringSample && bot && known?.phase === "ready" && known !== now.conversations[bot.id]) {
      for (const text of newAnnouncements(known.items, itemsIn(now, bot.id))) announce(`${bot.name}: ${text}`);
    }
    before = now;
  });
}

export async function start() {
  announceReplies();
  for (const size of Object.values(sizes)) size.subscribe(() => view.set({ drawer: null }));
  await core.load();
  if (home) return home.refresh();
  if (isNative && isMainWindow && params.point === null && mode.kind === "local" && appDocument) {
    void preferences.connect();
    const update = () => {
      const { phase } = preferences.status.get();
      if (phase === "current" || phase === "pending" || phase === "offline") void preferences.poll();
    };
    let poll: ReturnType<typeof setInterval> | undefined;
    preferences.status.subscribe(() => {
      if (preferences.status.get().account) {
        poll ??= setInterval(update, 15000);
      } else {
        clearInterval(poll);
        poll = undefined;
      }
    });
    addEventListener("online", update);
    let last = JSON.stringify(appearanceOf(view.get()));
    let timer: ReturnType<typeof setTimeout>;
    view.subscribe(() => {
      const next = JSON.stringify(appearanceOf(view.get()));
      if (next === last) return;
      last = next;
      clearTimeout(timer);
      timer = setTimeout(update, 750);
    });
  }
  const bot = openingBot(core.snapshot().bots);
  if (!bot) return;
  view.set({ selected: bot.id });
  appDocument?.markCurrent(content());
  core.open(bot.id);
}
