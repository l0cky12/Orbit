import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { ask } from "../components/dialogs/form";
import { TEMPLATE_SITE, bundledTemplate, readTemplate, templateLink } from "../core/templates";
import type { BotDraft } from "../core/types";
import { createBot, selectBot } from "../ui/actions";
import { closeDialog, toast, topDialog } from "../ui/overlay-state";
import { core, home, mode, uiStorage } from "../ui/session";
import { shell, troubleOf } from "./bridge";

// A protocol URL carries no browser origin. Only a recent return to the same
// profile can create a bot without asking, even if Skydocked restarted in between.
const key = "template-return";
const lifetime = 15 * 60_000;
const profile = mode.kind === "home" ? JSON.stringify([mode.server, mode.account.id]) : "local";

export function openTemplates() {
  const code = crypto.randomUUID();
  try {
    uiStorage().setItem(key, JSON.stringify({ code, profile, expires: Date.now() + lifetime }));
  } catch {
    // With storage unavailable, the link still opens Skydocked for confirmation.
  }
  window.open(`${TEMPLATE_SITE}#from=${code}`, "_blank", "noopener,noreferrer");
}

function matchesReturn(code: string) {
  try {
    const storage = uiStorage();
    const saved = storage.getItem(key);
    if (!saved) return false;
    const pending = JSON.parse(saved);
    if (pending?.code !== code) return false;
    return pending.profile === profile && typeof pending.expires === "number" && pending.expires > Date.now();
  } catch {
    return false;
  }
}

function install(bot: BotDraft) {
  const { bots } = core.snapshot();
  if (home && home.status.get().state !== "saved") return toast("Wait for Skydocked Home to sync, then try Add bot again.");
  const installed = bots.find((existing) => existing.templateId === bot.templateId);
  if (installed?.hidden) return toast(`Unarchive ${installed.name} in the sidebar to use it again.`);
  if (!installed && bots.some(({ name }) => name === bot.name)) {
    return toast(`A bot named ${bot.name} already exists. Rename it first to keep both.`);
  }
  if (topDialog()?.classList.contains("dialog-apps")) closeDialog();
  if (installed) selectBot(installed.id);
  else createBot(bot);
}

const pending = new Map<string, string | undefined>();

async function receive(address: string) {
  const ref = templateLink(address);
  if (!ref) return toast("Invalid bot link. Open the catalog and try Add bot again.");
  const request = `${ref.id}/${ref.version}`;
  if (pending.has(request)) {
    if (ref.code && matchesReturn(ref.code)) pending.set(request, ref.code);
    return;
  }
  pending.set(request, ref.code);
  try {
    const installed = core.snapshot().bots.find((other) => other.templateId === ref.id);
    const bot = installed ?? bundledTemplate(ref) ?? readTemplate(ref, await shell.downloadBotTemplate(ref.id));
    if (!bot) return toast("This template changed or is invalid. Refresh the catalog and try Add bot again.");
    const code = pending.get(request);
    if (code && matchesReturn(code)) {
      install(bot);
      // A blocked install (for example while Home syncs) must still be retryable.
      if (core.snapshot().bots.some((other) => other.templateId === ref.id && !other.hidden)) {
        uiStorage().removeItem(key);
      }
      return;
    }
    if (core.snapshot().bots.some((other) => other.templateId === ref.id)) return install(bot);
    ask({
      title: `Add ${bot.name}${home ? " to Skydocked Home" : ""}?`,
      text: bot.about ?? "",
      confirm: "Add bot",
      onSubmit: () => install(bot),
    });
  } catch (error) {
    toast(troubleOf(error));
  } finally {
    pending.delete(request);
  }
}

export async function watchTemplates() {
  let received = false;
  try {
    await onOpenUrl(([address]) => {
      received = true;
      if (address) void receive(address);
    });
    const [address] = (await getCurrent()) ?? [];
    if (address && !received) await receive(address);
  } catch (error) {
    toast(troubleOf(error));
  }
}
