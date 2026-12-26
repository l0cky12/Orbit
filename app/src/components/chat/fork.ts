import { isWaiting } from "../../core/routines";
import { isMainWindow } from "../../native/documents";
import { troubleOf } from "../../native/bridge";
import { selectBot } from "../../ui/actions";
import { toast } from "../../ui/overlay-state";
import { core, itemsOf } from "../../ui/session";

/** Quick Chat saves nothing, so a Bot that is made there would be lost. */
export const canFork = isMainWindow;

export async function forkFrom(botId: string, itemId: string) {
  if (core.snapshot().status[botId] || isWaiting(itemsOf(botId))) {
    toast("Wait for this turn to end, then fork");
    return;
  }
  try {
    selectBot(await core.forkBot({ botId, itemId }));
  } catch (error) {
    toast(`The conversation was not forked. ${troubleOf(error)}`);
  }
}
