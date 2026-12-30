import { isMissing } from "../components/multi-agent/client";
import { selectionOf } from "../core/providers/catalog";
import type { Selection } from "../core/providers/types";
import { createStore, type Store } from "../lib/store";
import { currentChoice, providers } from "../ui/models";
import { toast } from "../ui/overlay-state";
import { botCreations, chatChange, core, native, saveNow, view } from "../ui/session";
import type { SettledChange, ShownSettings } from "./app-settings";
import { shell, troubleOf, type DesktopStatus } from "./bridge";
import { instructionsOf, type CreatedBot } from "./core";

interface RosterBot {
  readonly id: string;
  readonly name: string;
  readonly about: string;
  readonly instructions: string;
  readonly selection: Selection | null;
}

/** A new Bot, or the one that Start over keeps, can appear in the chat before agentd has created its session. */
export const registeredBots = createStore<{ ids: ReadonlySet<string>; resets: number }>({ ids: new Set(), resets: 0 });
const resetsNow = () => native?.resets() ?? 0;

export type TeamAction =
  | { readonly kind: "syncAgents"; readonly bots: readonly RosterBot[] }
  | { readonly kind: "syncSettings"; readonly shown: ShownSettings; readonly done: readonly SettledChange[] }
  | { readonly kind: "bringBack"; readonly bot: string }
  | { readonly kind: "listRooms" }
  | { readonly kind: "readRoom"; readonly room: string }
  | { readonly kind: "createRoom"; readonly title: string; readonly members: readonly string[] }
  | { readonly kind: "updateRoom"; readonly room: string; readonly title?: string; readonly members?: readonly string[]; readonly replyMode?: "auto" | "everyone" }
  | { readonly kind: "setSpeaker"; readonly room: string; readonly speaker: string | null }
  | { readonly kind: "deleteRoom"; readonly room: string }
  | { readonly kind: "postToRoom"; readonly room: string; readonly text: string; readonly id?: string }
  | { readonly kind: "stopRoom"; readonly room: string }
  | { readonly kind: "listSubagents"; readonly agent: string }
  | { readonly kind: "stopSubagent"; readonly id: string };

/** The model that a message of the composer would use, so a Bot that agentd wakes uses one that works. */
function rosterOf(): RosterBot[] {
  return core.snapshot().bots.map((bot) => {
    const choice = currentChoice(bot.selection);
    return { id: bot.id, name: bot.name, about: bot.about, instructions: instructionsOf(bot), selection: (choice && selectionOf(choice)) ?? bot.selection ?? null };
  });
}

/** agentd keeps the Bots that Skydocked sends, and starts them when a teammate or a room asks. */
export function watchRoster({ get, subscribe }: Pick<Store<{ readonly status: DesktopStatus | null }>, "get" | "subscribe">) {
  let sent = "";
  let failed = "";
  let told = false;
  let looked = false;
  let saveBeforeSync = false;
  const send = async () => {
    if (core.snapshot().phase !== "ready" || get().status?.agentd.state !== "connected") return;
    if (view.get().prefs.picksModel && !providers.get().overview && !looked) {
      looked = true;
      await providers.load();
    }
    if (chatChange.get().pending) return;
    if (saveBeforeSync) {
      if (!await saveNow()) return;
      saveBeforeSync = false;
      if (chatChange.get().pending) return;
    }
    const bots = rosterOf();
    const resets = resetsNow();
    const text = JSON.stringify({ bots, resets, creations: botCreations.get().revision });
    if (text === sent || text === failed) return;
    try {
      const reply = await shell.multiAgent<{ created?: CreatedBot[] }>({ kind: "syncAgents", bots });
      sent = text;
      if (resets !== resetsNow()) return;
      registeredBots.set({ ids: new Set(bots.map(({ id }) => id)), resets });
      if (reply?.created?.length && native?.addCreatedBots(reply.created)) saveBeforeSync = true;
      told = false;
    } catch (error) {
      failed = text;
      if (!isMissing(error) && !told) toast(troubleOf(error));
      told = true;
    }
  };
  /** The shell can finish two calls in either order, so each call waits for the one before it. */
  let last = Promise.resolve();
  const sync = () => {
    const resets = resetsNow();
    if (registeredBots.get().resets !== resets) registeredBots.set({ ids: new Set(), resets });
    last = last.then(send);
  };
  for (const source of [core, view, providers, chatChange, botCreations]) source.subscribe(sync);
  subscribe(() => {
    failed = "";
    looked = false;
    sync();
  });
  sync();
}
