import { adding, pending } from "../core/attachments/pending";
import { desktopGoal, desktopRoute, type Page } from "../core/desktop-intent";
import { desktopRequest, type DesktopRequest } from "../core/desktop-request";
import { selectionOf } from "../core/providers/catalog";
import { readinessOf } from "../core/providers/readiness";
import type { Selection } from "../core/providers/types";
import type { Bot } from "../core/types";
import { createStore } from "../lib/store";
import { isNative, isWindows, shell, troubleOf } from "../native/bridge";
import { isMainWindow } from "../native/documents";
import { isInterviewing } from "./interview";
import { currentChoice, findModel, needsProviders, providers } from "./models";
import { toast } from "./overlay-state";
import { COMPUTER_USE_COLOR } from "./state";
import { changingChat, chatChange, core, currentBot, itemsOf, mode, patchReply, view } from "./session";

export const desktopChat = createStore<{ request: DesktopRequest | null; armed: string | null }>({ request: null, armed: null });
export let decision: ReturnType<typeof desktopRequest> | undefined;
const attached = (id: string) => adding.has(id) || !!pending.get().files[id]?.length;
const choice = (bot: Bot) => {
  const model = currentChoice(bot.selection);
  if (model) return selectionOf(model);
  if (bot.selection) return bot.selection;
  // Ordinary chat can omit the configured default. A task keeps one model from start to end.
  const { overview, configured } = providers.get();
  const next = (overview ?? configured)?.configured;
  return next?.model ? { provider: next.provider, model: next.model } : undefined;
};

function report(botId: string, id: string, task: string, answer: string) {
  const state = view.get();
  const reports = state.desktopReports?.[botId] ?? [];
  const item = { id, task, after: itemsOf(botId).at(-1)?.id ?? "", answer };
  view.set({ desktopReports: { ...state.desktopReports, [botId]: [...reports, item] } });
}

const reportUse = (botId: string, id: string, task: string, message: string) => report(botId, id, task, "**Computer Use** · " + message);

/** A page opens as a clicked link does, so there is nothing to approve. */
async function openPage(botId: string, text: string, page: Page) {
  const setDraft = (draft: string) => view.set({ drafts: { ...view.get().drafts, [botId]: draft } });
  const id = crypto.randomUUID();
  setDraft(""); // A second Enter finds nothing to send.
  try {
    const browser = await shell.openUserBrowser(page);
    report(botId, id, text, page.url === "about:blank" ? `Opened a new tab in ${browser}.` : `Opened ${page.url} in a new ${browser} tab.`);
  } catch (error) {
    if (!view.get().drafts[botId]) setDraft(text);
    report(botId, id, text, "I couldn't open that. " + (error instanceof Error ? error.message : troubleOf(error)));
  }
}

export function selectDesktop(botId: string) {
  const bot = currentBot();
  if (!bot || bot.id !== botId || !isMainWindow || !isNative) return;
  if (mode.kind !== "local" || bot.shared) return toast("Choose a local Bot for Computer Use.");
  if (desktopChat.get().request || view.get().routineSetups?.[botId] || isInterviewing(botId)) {
    return toast("Finish the current request before starting Computer Use.");
  }
  if (attached(botId)) return toast("Remove attachments before starting Computer Use.");
  const text = view.get().drafts[botId] ?? "";
  desktopChat.set({ armed: botId });
  if (text.trim()) offerDesktop(bot, text);
}

export function cancelDesktopMode(botId: string) {
  if (desktopChat.get().armed === botId) desktopChat.set({ armed: null });
}

// Called before attachments, quotes and agent-generated content can be spliced into a draft.
export function offerDesktop(bot: Bot, text: string) {
  if (!isNative || !isMainWindow || isInterviewing(bot.id)) return false;
  const armed = desktopChat.get().armed === bot.id;
  if (armed && !text.trim()) return true;
  const route = armed ? { kind: "desktop" as const } : desktopRoute(text);
  if (route.kind === "chat") return false;
  const botId = bot.id;
  if (route.kind === "open") {
    if (mode.kind !== "local" || bot.shared || !isWindows() || attached(botId) || view.get().replyTargets[botId]) return false;
    void openPage(botId, text, route.page);
    return true;
  }
  if (desktopChat.get().request) {
    toast("Finish or cancel the pending Computer Use request first.");
    return true;
  }
  if (mode.kind !== "local" || bot.shared) {
    toast("Choose a local Bot for Computer Use. Your draft is unchanged.");
    return true;
  }
  const id = crypto.randomUUID();
  const original = view.get();
  const reply = original.replyTargets[botId];
  const goal = armed ? text.trim() : desktopGoal(text);
  const unavailable = attached(botId) ? "Remove attachments before starting Computer Use."
    : goal.length > 2000 ? "Keep the task to 2,000 characters or fewer."
    : reply ? "Include the task in the draft and close the reply first. Quoted messages cannot direct Computer Use."
    : core.snapshot().status[botId] ? "Wait for this Bot to finish before starting Computer Use." : "";
  if (unavailable) {
    reportUse(botId, id, text.slice(0, 2000), unavailable);
    return true;
  }
  let selected: Selection | undefined;
  let invalidated = false;
  const current = () => {
    const now = view.get();
    const active = currentBot();
    return !invalidated && active?.id === botId && !active.shared && !changingChat(botId)
      && core.snapshot().conversations[botId]?.phase === "ready" && !core.snapshot().status[botId]
      && now.drafts[botId] === text && !now.replyTargets[botId] && !attached(botId)
      && !now.routineSetups?.[botId] && !isInterviewing(botId)
      && now.prefs.model === original.prefs.model && now.prefs.picksModel === original.prefs.picksModel
      && JSON.stringify(active.selection) === JSON.stringify(bot.selection)
      && (!selected || JSON.stringify(choice(active)) === JSON.stringify(selected));
  };
  if (!current()) {
    toast("Wait for this local chat to be ready, then send again.");
    return true;
  }
  const unsubscribers: (() => void)[] = [];
  const windows = isWindows();
  const phase = route.kind === "driver" ? "driver" : !windows && !armed ? "confirm" : "checking";
  cancelDesktopMode(botId);
  const request = desktopRequest({ id, botId, text, route: windows ? route : { kind: route.kind }, phase }, {
    current,
    show(next) {
      desktopChat.set({ request: next });
      if (!next) {
        for (const stop of unsubscribers) stop();
        decision = undefined;
      }
    },
    async prepare() {
      if (needsProviders(bot.selection) || !providers.get().overview) await findModel(bot.selection);
      selected = choice(bot);
      const overview = providers.get().overview ?? providers.get().configured;
      if (!selected || !overview || selected.provider === "fake" || readinessOf(selected.provider, overview).state !== "ready") {
        throw new Error("Choose an available vision model in this chat first. Nothing was shared.");
      }
      if (!current()) throw new Error("The chat changed. Nothing started.");
      const placement = await shell.boxPlacement();
      if (placement.defaultBox || placement.assignments.some(entry => entry.bot === botId)) {
        throw new Error("Choose a Bot running on this PC. Nothing was shared.");
      }
      if (!current()) throw new Error("The chat changed. Nothing started.");
      await shell.openSession(botId, bot.name);
      const session = await shell.chatFollowUps(botId, { kind: "read" });
      if (!session?.sessionId) throw new Error("Could not confirm the original chat. Nothing started.");
      return { selection: selected, sessionId: session.sessionId };
    },
    start: (selection, sessionId) => shell.startComputerUse(goal, selection, true, view.get().prefs.computerUseColor ?? COMPUTER_USE_COLOR,
      {
        botId, requestId: id, sessionId, ...(windows && route.program && { target: route.program }), ...(windows && route.browser && { browser: route.browser }),
      }),
    finish(message) {
      if (invalidated || !core.snapshot().bots.some(b => b.id === botId)) return;
      reportUse(botId, id, text, message);
      if (/^(Model report:|Verified the exact requested text)/.test(message) && view.get().drafts[botId] === text) {
        view.set({ drafts: { ...view.get().drafts, [botId]: "" }, ...patchReply(botId) });
      }
    },
    error: error => "Could not complete the task. " + (error instanceof Error ? error.message : troubleOf(error)),
  });
  decision = request;
  const check = () => {
    if (changingChat(botId)) invalidated = true;
    if (!current()) request.cancel();
  };
  unsubscribers.push(view.subscribe(check), pending.subscribe(check), core.subscribe(check), providers.subscribe(check), chatChange.subscribe(check));
  void request.begin();
  return true;
}
