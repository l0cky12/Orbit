import { selectionOf } from "../core/providers/catalog";
import { isNative, shell, troubleOf } from "../native/bridge";
import { currentChoice, needsProviders, providers } from "./models";
import { toast } from "./overlay-state";
import { core, currentBot, view } from "./session";

export async function openComputerUse(botId = currentBot()?.id) {
  if (!isNative) return toast("Computer Use needs the Linux desktop app.");
  const own = core.snapshot().bots.find((bot) => bot.id === botId)?.selection;
  try {
    if (needsProviders(own)) await providers.load();
    const model = currentChoice(own);
    const selection = model ? selectionOf(model) : own;
    if (!selection) return toast("Choose a vision model in the chat first.");
    toast(await shell.startComputerUse((botId && view.get().drafts[botId]) || "", selection));
  } catch (error) {
    toast(troubleOf(error));
  }
}
