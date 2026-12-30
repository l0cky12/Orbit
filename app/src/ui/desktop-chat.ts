import { adding, pending } from "../core/attachments/pending";
import { desktopGoal, desktopTarget, routeIntent } from "../core/desktop-intent";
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
import { changingChat, chatChange, core, currentBot, itemsOf, mode, patchReply, view } from "./session";

export const desktopChat = createStore<{ request: DesktopRequest | null }>({ request: null });
export let decision: ReturnType<typeof desktopRequest> | undefined;
const attached = (id: string) => adding.has(id) || !!pending.get().files[id]?.length;
const choice = (bot: Bot) => {
  const model = currentChoice(bot.selection);
  if (model) return selectionOf(model);
  if (bot.selection) return bot.selection;
  // Ordinary chat can omit the configured default. Consent must display a concrete recipient.
  const { overview, configured } = providers.get();
  const next = (overview ?? configured)?.configured;
  return next?.model ? { provider: next.provider, model: next.model } : undefined;
};

function report(botId: string, id: string, task: string, message: string) {
  const state = view.get();
  const reports = state.desktopReports?.[botId] ?? [];
  const item = { id, task, after: itemsOf(botId).at(-1)?.id ?? "", answer: "**Computer Use** · " + message };
  view.set({ desktopReports: { ...state.desktopReports, [botId]: [...reports, item] } });
}

// Called before attachments, quotes and agent-generated content can be spliced into a draft.
export function offerDesktop(bot: Bot, text: string) {
  if (!isNative || !isMainWindow || isInterviewing(bot.id)) return false;
  const intent = routeIntent(text);
  if (desktopChat.get().request) {
    toast("Finish or cancel the pending Computer Use request first.");
    return true;
  }
  if (intent === "chat") return false;
  const botId = bot.id;
  if (mode.kind !== "local" || bot.shared || !isWindows()) {
    toast("Chat-based Computer Use needs a local Bot in the Windows app. Your draft is unchanged.");
    return true;
  }
  const id = crypto.randomUUID();
  const original = view.get();
  const reply = original.replyTargets[botId];
  const goal = desktopGoal(text);
  const target = desktopTarget(goal);
  const unavailable = attached(botId) ? "Remove attachments before starting Computer Use."
    : goal.length > 2000 ? "Keep the task to 2,000 characters or fewer."
    : intent !== "driver" && !target && /\b(?:open|launch|fire up|bring up|switch to|my browser)\b/i.test(goal)
      ? "Which supported app should I use? Name Helium, Chrome, Edge, Firefox, Notepad, Calculator or Paint."
    : reply ? "Include the task in the draft and close the reply first. Quoted messages cannot direct Computer Use."
    : core.snapshot().status[botId] ? "Wait for this Bot to finish before starting Computer Use." : "";
  if (unavailable) {
    report(botId, id, text.slice(0, 2000), unavailable);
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
  const request = desktopRequest({ id, botId, text, phase: intent === "driver" ? "driver" : "checking" }, {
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
    start: (selection, sessionId) => shell.startComputerUse(goal, selection, true,
      { botId, requestId: id, sessionId, ...(target && { target }) }),
    finish(message) {
      if (invalidated || !core.snapshot().bots.some(b => b.id === botId)) return;
      report(botId, id, text, message);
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
