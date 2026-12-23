import { flushSync } from "react-dom";
import type { Look } from "../core/types";
import { toast } from "./overlay-state";
import { core, currentBot, detailsOpen, isNarrow, view } from "./session";
import { firstView, freshChat, type View } from "./state";

/* What the user can do from more than one place: a button, a shortcut, a menu or the palette. */

const patchDrafts = (botId: string, text: string): Pick<View, "drafts"> => ({ drafts: { ...view.get().drafts, [botId]: text } });

export function selectBot(botId: string) {
  view.set({ ...freshChat, selected: botId });
  core.updateBot({ botId, patch: { unread: false } });
  core.open(botId);
}

export function createBot(look: Look) {
  selectBot(core.createBot(look));
}

export function deleteBot(botId: string) {
  const { [botId]: _draft, ...drafts } = view.get().drafts;
  const wasOpen = currentBot()?.id === botId;
  core.deleteBot(botId);
  view.set({ drafts, hiddenSuggestions: view.get().hiddenSuggestions.filter((id) => id !== botId) });
  const next = currentBot();
  if (wasOpen && next) selectBot(next.id);
}

export function resetToSample() {
  core.reset();
  view.set({ ...firstView, ...freshChat });
  core.open(firstView.selected);
}

export const writeMessage = (botId: string, text: string) => view.set(patchDrafts(botId, text));

/** Keeps the draft when there is nothing to send or the conversation is still loading. */
export function sendMessage(text: string) {
  const bot = currentBot();
  if (!bot || !text.trim() || core.snapshot().conversations[bot.id]?.phase !== "ready") return;
  const { replyTo } = view.get();
  view.set({ ...patchDrafts(bot.id, ""), replyTo: null });
  core.send({ botId: bot.id, text, ...(replyTo && { replyTo }) });
}

export const focusComposer = () => document.getElementById("composer-input")?.focus();

export function toggleDetails() {
  if (isNarrow()) view.set({ drawer: detailsOpen() ? null : "details" });
  else view.set({ details: !view.get().details });
}
export const toggleCompact = () => view.set({ compact: !view.get().compact });
export const openDrawer = () => view.set({ drawer: "sidebar" });
export const closePanes = () => view.set({ drawer: null });

export function openFind(query?: string) {
  const input = document.getElementById("find-input");
  if (query !== undefined) view.set({ find: { query, index: 0, moved: true } });
  else if (input instanceof HTMLInputElement) input.select();
  else view.set({ find: { query: "", index: 0 } });
}
export const closeFind = () => view.set({ find: null });
/** The index may run past either end. The find bar counts it round the number of matches. */
export function stepFind(by: 1 | -1) {
  const { find } = view.get();
  if (find) view.set({ find: { ...find, index: find.index + by, moved: true } });
}

/** No microphone is used. This is what dictation always "hears". */
const SPOKEN = "Could you put together a short plan for the launch week?";
export const startDictation = () => view.set({ recording: true });
export const cancelDictation = () => view.set({ recording: false });
export function finishDictation() {
  const bot = currentBot();
  if (!bot) return;
  const draft = view.get().drafts[bot.id];
  /* Drawn at once, because the message field has to be back before it can take the focus. */
  flushSync(() => view.set({ recording: false, ...patchDrafts(bot.id, draft ? `${draft} ${SPOKEN}` : SPOKEN) }));
  focusComposer();
}

export const startVoiceChat = () => view.set({ voiceChat: true, voiceMuted: false });
export const toggleMute = () => view.set({ voiceMuted: !view.get().voiceMuted });
export function endVoiceChat() {
  const bot = currentBot();
  view.set({ voiceChat: false });
  if (bot) core.endVoiceChat(bot.id);
}

export async function copyText(text: string, said: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(said);
  } catch {
    toast("The clipboard isn't available here");
  }
}
