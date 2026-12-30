import { adding, pending } from "../core/attachments/pending";
import { selectionOf } from "../core/providers/catalog";
import { isNative, isWindows, shell, troubleOf } from "../native/bridge";
import { currentChoice, findModel, needsProviders } from "./models";
import { toast } from "./overlay-state";
import { desktopChat } from "./desktop-chat";
import { core, currentBot, view } from "./session";
import { COMPUTER_USE_COLOR } from "./state";

export async function openComputerUse(mode: "desktop" | "setup", botId = currentBot()?.id) {
  if (!isNative) return toast("Computer Use needs the Windows or Linux desktop app.");
  if (desktopChat.get().request) return toast("Finish or cancel the pending Computer Use request first.");
  const draft = (botId && view.get().drafts[botId]) || "";
  if (mode === "desktop" || isWindows()) {
    if (botId && (adding.has(botId) || pending.get().files[botId]?.length)) return toast("Remove attachments before starting Computer Use.");
    if (!draft.trim()) return toast("Type a task in the chat first.");
    if (draft.length > 2000) return toast("Keep the task to 2,000 characters or fewer.");
  }
  const own = core.snapshot().bots.find((bot) => bot.id === botId)?.selection;
  try {
    if (mode === "setup" && needsProviders(own)) await findModel(own);
    const model = currentChoice(own);
    const selection = model ? selectionOf(model) : own;
    if (!selection) return toast("Choose a vision model in the chat first.");
    toast(await shell.startComputerUse(draft, selection, mode === "desktop", view.get().prefs.computerUseColor ?? COMPUTER_USE_COLOR));
  } catch (error) {
    toast(troubleOf(error));
  }
}
