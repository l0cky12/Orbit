import { getCurrent, onOpenUrl } from "@tauri-apps/plugin-deep-link";
import { ask } from "../components/dialogs/form";
import { TEMPLATE_SITE, botTemplate } from "../core/templates";
import type { BotDraft } from "../core/types";
import { createBot, selectBot } from "../ui/actions";
import { closeDialog, toast, topDialog } from "../ui/overlay-state";
import { core, home } from "../ui/session";
import { troubleOf } from "./bridge";

let pending: string | undefined;

export function openTemplates() {
  pending = crypto.randomUUID();
  window.open(`${TEMPLATE_SITE}#from=${pending}`, "_blank", "noopener,noreferrer");
}

function install(bot: BotDraft) {
  const { bots } = core.snapshot();
  if (home && home.status.get().state !== "saved") return toast("Wait for Orbit Home to sync, then try Get bot again.");
  const installed = bots.find((existing) => existing.templateId === bot.templateId);
  if (installed?.hidden) return toast(`Unarchive ${installed.name} in the sidebar to use it again.`);
  if (!installed && bots.some(({ name }) => name === bot.name)) {
    return toast(`A bot named ${bot.name} already exists. Rename it first to keep both.`);
  }
  if (topDialog()?.classList.contains("dialog-apps")) closeDialog();
  if (installed) selectBot(installed.id);
  else createBot(bot);
}

function receive(address: string) {
  const requested = pending && botTemplate(address, pending);
  if (requested) pending = undefined;
  if (requested && !home) return install(requested);

  const bot = botTemplate(address.replace(/\?from=[a-f0-9-]{36}$/, ""));
  if (!bot) return toast("This template is unavailable in this version of Orbit.");
  const existing = core.snapshot().bots.find((other) => other.templateId === bot.templateId);
  ask({
    title: existing ? `Open ${existing.name}?` : `Add ${bot.name}${home ? " to Orbit Home" : ""}?`,
    text: existing ? "This template is already installed. Your edits will stay in place." : bot.about ?? "",
    confirm: existing ? "Open bot" : "Add bot",
    onSubmit: () => install(bot),
  });
}

export async function watchTemplates() {
  let received = false;
  try {
    await onOpenUrl(([address]) => {
      received = true;
      if (address) receive(address);
    });
    const [address] = (await getCurrent()) ?? [];
    if (address && !received) receive(address);
  } catch (error) {
    toast(troubleOf(error));
  }
}
