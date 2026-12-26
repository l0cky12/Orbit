import { selectionOf } from "../core/providers/catalog";
import type { Selection } from "../core/providers/types";
import type { Store } from "../lib/store";
import { currentChoice, providers } from "../ui/models";
import { toast } from "../ui/overlay-state";
import { core, native, view } from "../ui/session";
import { shell, troubleOf, type DesktopStatus } from "./bridge";
import { instructionsOf } from "./core";

interface RosterBot {
  readonly id: string;
  readonly name: string;
  readonly instructions: string;
  readonly selection: Selection | null;
}

export type TeamAction =
  | { readonly kind: "syncAgents"; readonly bots: readonly RosterBot[] }
  | { readonly kind: "listRooms" }
  | { readonly kind: "readRoom"; readonly room: string }
  | { readonly kind: "createRoom"; readonly title: string; readonly members: readonly string[] }
  | { readonly kind: "updateRoom"; readonly room: string; readonly title?: string; readonly members?: readonly string[] }
  | { readonly kind: "deleteRoom"; readonly room: string }
  | { readonly kind: "postToRoom"; readonly room: string; readonly text: string; readonly id?: string }
  | { readonly kind: "stopRoom"; readonly room: string }
  | { readonly kind: "listSubagents"; readonly agent: string }
  | { readonly kind: "stopSubagent"; readonly id: string };

/** The model that a message of the composer would use, so a Bot that agentd wakes uses one that works. */
function rosterOf(): RosterBot[] {
  return core.snapshot().bots.map((bot) => {
    const choice = currentChoice(bot.selection);
    return { id: bot.id, name: bot.name, instructions: instructionsOf(bot), selection: (choice && selectionOf(choice)) ?? bot.selection ?? null };
  });
}

const isOlderAgentd = (error: unknown) => typeof error === "object" && error !== null && "kind" in error && error.kind === "missing";

/** agentd keeps the Bots that Orbit sends, and starts them when a teammate or a room asks. */
export function watchRoster({ get, subscribe }: Pick<Store<{ readonly status: DesktopStatus | null }>, "get" | "subscribe">) {
  let sent = "";
  let failed = "";
  let told = false;
  let looked = false;
  const send = async () => {
    if (core.snapshot().phase !== "ready" || get().status?.agentd.state !== "connected") return;
    if (view.get().prefs.picksModel && !providers.get().overview && !looked) {
      looked = true;
      await providers.load();
    }
    const bots = rosterOf();
    const text = JSON.stringify({ bots, resets: native?.resets() ?? 0 });
    if (text === sent || text === failed) return;
    try {
      await shell.multiAgent({ kind: "syncAgents", bots });
      sent = text;
      told = false;
    } catch (error) {
      failed = text;
      if (!isOlderAgentd(error) && !told) toast(troubleOf(error));
      told = true;
    }
  };
  /** The shell can finish two calls in either order, so each call waits for the one before it. */
  let last = Promise.resolve();
  const sync = () => {
    last = last.then(send);
  };
  for (const source of [core, view, providers]) source.subscribe(sync);
  subscribe(() => {
    failed = "";
    looked = false;
    sync();
  });
  sync();
}
