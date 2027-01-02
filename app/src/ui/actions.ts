import { forgetPlace } from "./arrange";
import { flushSync } from "react-dom";
import { dropPending } from "../core/attachments/pending";
import { firstBot, isLastBot } from "../core/first-bot";
import type { ExportFile } from "../core/export";
import { skillIn } from "../core/skills/pick";
import type { BotDraft, Routine, Send } from "../core/types";
import { selectionOf } from "../core/providers/catalog";
import { isWaiting } from "../core/routines";
import { speechEngine } from "../core/voice/config";
import { shell, troubleOf } from "../native/bridge";
import { cancelActiveRecording, dictate, type Dictation } from "../native/dictation";
import { ask } from "../components/dialogs/form";
import { closeRoom, team } from "../components/multi-agent/state";
import { voiceForNewBot } from "./bot-voices";
import { hangUp, muteCall, startCall } from "./call";
import { build } from "./build";
import { toast } from "./overlay-state";
import { interview, isInterviewing } from "./interview";
import { currentChoice, findModel, hasNoProvider, needsProviders, NO_PROVIDER } from "./models";
import { params } from "./params";
import { changingChat, chatChange, core, currentBot, openingBot, detailsOpen, forgetNotes, home, isNarrow, isRail, itemsOf, pendingClarification, patchReply, restoreMessage, startView, view, type ChatChange } from "./session";
import { dropSpoken, prepareCleanup, prepareSpoken, tidySpoken } from "./spoken";
import { freshChat, NO_CALL, type View } from "./state";
import { Visits } from "./visits";
import { voiceOf } from "./voice";

const patchDrafts = (botId: string, text: string): Pick<View, "drafts"> => ({ drafts: { ...view.get().drafts, [botId]: text } });

const visits = new Visits();

export function selectBot(botId: string) {
  const current = currentBot();
  if (current && current.id !== botId) visits.leave(current.id);
  openBot(botId);
}

export function revisit(by: -1 | 1) {
  const current = currentBot();
  if (!current) return;
  const target = visits.step(by, current.id, new Set(core.snapshot().bots.map((bot) => bot.id)));
  if (target) openBot(target);
}

function openBot(botId: string) {
  showBot(botId);
  core.updateBot({ botId, patch: { unread: false } });
}

// Search and group expansion belong to the Bot, and expire with this window.
const libraryViews = new Map<string, Pick<View, "query" | "filter" | "expandedGroups">>();

function showBot(botId: string) {
  closeRoom();
  cancelDictation();
  const { selected, query, filter, expandedGroups } = view.get();
  libraryViews.set(selected, { query, filter, expandedGroups });
  view.set({ ...freshChat, ...libraryViews.get(botId), selected: botId });
  core.open(botId);
}

/** Shows the chat as a new launch would. Nobody has seen it yet, so the Bot stays unread. */
export function reopenBot() {
  const current = currentBot();
  const bot = openingBot(core.snapshot().bots);
  if (!bot) return;
  if (current && current.id !== bot.id) visits.leave(current.id);
  showBot(bot.id);
}

export function createBot(look: BotDraft) {
  if (chatChange.get().pending === "reset") return toast(checkingChats);
  selectBot(core.createBot({ voice: voiceForNewBot(), ...look }));
}

export async function toggleRoutine(botId: string, routine: Routine) {
  try {
    await core.saveRoutine({ botId, routine: { ...routine, on: !routine.on } });
  } catch (error) {
    toast(troubleOf(error));
  }
}

function explainRefusal(error: unknown) {
  if (!error || typeof error !== "object" || !("kind" in error) || error.kind !== "queued") return toast(troubleOf(error));
  const bot = core.snapshot().bots.find(({ id }) => id === troubleOf(error));
  if (!bot) return toast("Check queued messages in your chats. For missing chats, review queued messages in Skydocked Home settings.");
  ask({
    title: `${bot.name} has queued messages`,
    text: 'Expand the queued messages above the message box. Choose "Cancel message" for each one, or wait for them to send. If paused, choose "Resume queue". Then try again.',
    confirm: "Open chat",
    onSubmit: () => {
      document.querySelector<HTMLDialogElement>("dialog.dialog-settings[open]")?.close();
      selectBot(bot.id);
    },
  });
}

const checkingChats = "Skydocked is already checking your chats. Wait for it to finish, then try again.";
const loadingSends = new Map<string, Set<() => void>>();
const waitingActs = new Map<string, () => void>();
async function changeChats(pending: ChatChange, change: () => void | Promise<void>, onSuccess: () => void) {
  if (chatChange.get().pending) return toast(checkingChats);
  chatChange.set({ pending });
  try {
    if (pending === "reset") waitingActs.clear();
    else waitingActs.delete(pending.botId);
    const result = change();
    if (result) await result;
    if (pending === "reset") loadingSends.clear();
    else loadingSends.delete(pending.botId);
  } catch (error) {
    return explainRefusal(error);
  } finally {
    chatChange.set({ pending: null });
  }
  onSuccess();
}

export function deleteBot(botId: string) {
  if (view.get().voiceChat?.botId === botId) return toast("End the call before deleting this bot");
  if (home && core.snapshot().bots.find((bot) => bot.id === botId)?.routines.length) {
    return toast("Remove this bot's routines before deleting it.");
  }
  if (isLastBot(core.snapshot().bots, botId)) return toast("Skydocked needs at least one Bot. Create or unarchive another one first.");
  const before = core.snapshot().bots;
  const remove = () => core.deleteBot(botId);
  return changeChats({ botId }, () => home?.knows(botId) ? home.removeBot(botId, remove) : remove(), () => {
    forgetPlace(botId, before);
    const next = firstBot(core.snapshot().bots);
    if (next && view.get().selected === botId) selectBot(next.id);
    const { [botId]: _draft, ...drafts } = view.get().drafts;
    const { [botId]: _reports, ...desktopReports } = view.get().desktopReports ?? {};
    view.set({ desktopReports });
    forgetNotes([botId]);
    view.set({ mutedBots: view.get().mutedBots?.filter((id) => id !== botId) ?? [] });
    const { [botId]: _attempt, ...followUpAttempts } = view.get().followUpAttempts ?? {};
    if (!home) dropPending(botId);
    const { [botId]: _setup, ...routineSetups } = view.get().routineSetups ?? {};
    view.set({ ...patchReply(botId), routineSetups, ...(!home && { drafts, followUpAttempts }), hiddenSuggestions: view.get().hiddenSuggestions.filter((id) => id !== botId) });
  });
}

export function startOver() {
  if (view.get().voiceChat) return toast("End the call before starting over");
  if (home) return;
  return changeChats("reset", () => core.reset(), () => {
    visits.clear();
    cancelDictation();
    team.set({ drafts: new Map(), outgoing: [] });
    libraryViews.clear();
    view.set({ ...startView, ...freshChat, routineSetups: {}, replyTargets: {}, followUpAttempts: {}, desktopReports: {}, chatNotes: {}, startedRuns: [], mutedBots: [] });
    dropPending();
    core.open(startView.selected);
    interview.clear();
  });
}

/** Skills picked in a menu, by Bot. The same words typed or pasted do not count, so Skydocked reads ahead only what the user picked. */
const pickedSkills = new Map<string, string>();

export function writeMessage(botId: string, text: string) {
  if (skillIn(text) !== pickedSkills.get(botId)) pickedSkills.delete(botId);
  view.set(patchDrafts(botId, text));
}

export function writeWithSkill(botId: string, text: string, slug: string) {
  pickedSkills.set(botId, slug);
  writeMessage(botId, text);
}

export const isReady = (botId: string) => core.snapshot().conversations[botId]?.phase === "ready";

const ownModelOf = (botId: string) => core.snapshot().bots.find(({ id }) => id === botId)?.selection;

function send(message: Omit<Send, "selection">) {
  const model = currentChoice(ownModelOf(message.botId));
  core.send({ ...message, ...(model && { selection: selectionOf(model) }) });
}

/** Only the last act for a Bot counts, so a second click while Skydocked looks for a model does not send twice. */
function onceModelIsKnown(botId: string, act: () => void) {
  waitingActs.delete(botId);
  if (changingChat(botId)) return toast(checkingChats);
  if (!needsProviders(ownModelOf(botId))) return act();
  waitingActs.set(botId, act);
  void findModel(ownModelOf(botId)).then(() => {
    if (waitingActs.get(botId) !== act) return;
    waitingActs.delete(botId);
    if (hasNoProvider(ownModelOf(botId))) toast(NO_PROVIDER);
    else act();
  });
}

// If the lookup wins the race, wait for the shell to accept or refuse the change.
function afterChatChange(botId: string, resume: () => void) {
  if (!changingChat(botId)) return resume();
  const stop = chatChange.subscribe(() => {
    if (changingChat(botId)) return;
    stop();
    resume();
  });
}

// Capture each send independently, including those made during the first provider lookup.
export function sendMessage(text: string, attached?: {
  readonly isUnchanged: () => boolean;
  readonly onSent: () => void;
  readonly restoreDraft: () => string;
}) {
  const bot = currentBot();
  if (!bot || !text.trim() || !isReady(bot.id)) return;
  if (isInterviewing(bot.id)) return void interview.answer(text);
  if (changingChat(bot.id)) return toast(checkingChats);
  if (attached && !attached.isUnchanged()) return;
  const replyTo = view.get().replyTargets[bot.id];
  if (replyTo && !itemsOf(bot.id).some((item) => item.id === replyTo && !(item.kind === "text" && item.replyable === false))) {
    view.set(patchReply(bot.id));
    return toast("The original message is no longer available. Review your draft before sending.");
  }
  const skill = pickedSkills.get(bot.id);
  const deliver = () => send({ botId: bot.id, text, ...(replyTo && { replyTo }), ...(skill && skill === skillIn(text) && { skill }) });
  pickedSkills.delete(bot.id);
  view.set({ ...patchDrafts(bot.id, ""), ...patchReply(bot.id) });
  attached?.onSent();
  if (!needsProviders(ownModelOf(bot.id))) return deliver();
  const pending = loadingSends.get(bot.id) ?? new Set<() => void>();
  loadingSends.set(bot.id, pending);
  pending.add(deliver);
  void findModel(ownModelOf(bot.id)).then(() => afterChatChange(bot.id, () => {
    if (loadingSends.get(bot.id) !== pending || !pending.delete(deliver)) return;
    if (!pending.size) loadingSends.delete(bot.id);
    if (!isReady(bot.id) || hasNoProvider(ownModelOf(bot.id))) {
      const draft = attached ? attached.restoreDraft() : text;
      restoreMessage(bot.id, draft, replyTo);
      if (hasNoProvider(ownModelOf(bot.id))) toast(NO_PROVIDER);
      return;
    }
    deliver();
  }));
}

function chatReady(botId: string) {
  return !changingChat(botId) && isReady(botId) && !view.get().recording && !isWaiting(itemsOf(botId));
}

export function canSendAgain(botId: string) {
  return !core.snapshot().status[botId] && chatReady(botId);
}

export function chooseRequest(botId: string, id: string, index: number) {
  onceModelIsKnown(botId, () => {
    if (isReady(botId) && pendingClarification(itemsOf(botId)) === id) send({ botId, text: String(index + 1) });
  });
}

export function sendAgain(botId: string, text: string) {
  onceModelIsKnown(botId, () => {
    if (canSendAgain(botId)) send({ botId, text });
  });
}

export const focusComposer = () => document.getElementById("composer-input")?.focus();

export function toggleDetails() {
  if (isNarrow()) view.set({ drawer: detailsOpen() ? null : "details" });
  else view.set({ details: !view.get().details });
}
export function toggleSidebar() {
  const { compact, drawer } = view.get();
  if (!isRail()) view.set({ compact: !compact });
  else if (drawer === "sidebar") closePanes();
  else view.set({ drawer: "sidebar" });
}
export function toggleNotifications(botId: string) {
  const { mutedBots = [] } = view.get();
  view.set({ mutedBots: mutedBots.includes(botId) ? mutedBots.filter((id) => id !== botId) : [...mutedBots, botId] });
}
export const closePanes = () => view.set({ drawer: null });

export function openFind(query?: string) {
  // The chat is inert behind the details drawer, so its find field could not take the focus.
  if (isNarrow() && view.get().drawer === "details") flushSync(closePanes);
  const input = document.getElementById("find-input");
  if (query !== undefined) view.set({ find: { query, index: 0, moved: true } });
  else if (input instanceof HTMLInputElement) {
    input.focus();
    input.select();
  }
  else view.set({ find: { query: "", index: 0 } });
}
export function closeFind() {
  view.set({ find: null });
  focusComposer();
}
export function stepFind(by: 1 | -1) {
  const { find } = view.get();
  if (find) view.set({ find: { ...find, index: find.index + by, moved: true } });
}

const SPOKEN = "Could you put together a short plan for the launch week?";
let dictation: Dictation | null = null;

async function writeSpoken(botId: string, transcript: string) {
  const spoken = await tidySpoken(botId, transcript);
  if (spoken === null) return;
  const draft = view.get().drafts[botId] ?? "";
  const gap = !draft || /\s$/.test(draft) ? "" : " ";
  flushSync(() => view.set({ recording: null, ...patchDrafts(botId, draft + gap + spoken) }));
  focusComposer();
  const input = document.getElementById("composer-input");
  if (input instanceof HTMLTextAreaElement) input.setSelectionRange(input.value.length, input.value.length);
}

function dictateFromMicrophone() {
  const bot = currentBot();
  const voice = voiceOf();
  if (!bot) return;
  // The cleanup reports its own trouble.
  prepareCleanup(bot.id).catch(() => {});
  dictation = dictate(speechEngine(voice), voice.microphones.map(({ id }) => id), {
    onPhase: (recording) => view.set({ recording }),
    onText: (transcript) => void writeSpoken(bot.id, transcript),
    onTrouble: toast,
  });
}

export function startDictation() {
  if (view.get().voiceChat) return toast("End the call before dictating");
  prepareSpoken();
  if (!build.localVoice) view.set({ recording: "simulated" });
  else if (params.quick) toast("Dictate in the main Skydocked window");
  else dictateFromMicrophone();
}
export function cancelDictation() {
  cancelActiveRecording();
  dropSpoken();
  view.set({ recording: null });
}
export function finishDictation() {
  const bot = currentBot();
  if (view.get().recording !== "simulated") dictation?.finish();
  else if (bot) void writeSpoken(bot.id, SPOKEN);
}

// A call has its own session and can take turns while the Bot works on a typed request.
function canStartCall(botId: string) {
  return chatReady(botId) && !isInterviewing(botId);
}

export function startVoiceChat() {
  if (view.get().voiceChat) return;
  if (params.quick || params.point) return toast("Call in the main Skydocked window");
  const bot = currentBot();
  if (build.simulated && bot) return view.set({ ...NO_CALL, voiceChat: { botId: bot.id, mode: "standard", speech: "off" }, callSince: Date.now() });
  if (!bot || !canStartCall(bot.id)) return toast("Finish the current conversation step first");
  if (view.get().prefs.offlineCalls) return startCall(bot);
  onceModelIsKnown(bot.id, () => {
    const current = currentBot();
    if (!document.hidden && !view.get().voiceChat && current?.id === bot.id && canStartCall(bot.id)) startCall(current);
  });
}
export function toggleMute() {
  const muted = !view.get().voiceMuted;
  if (build.simulated) view.set({ voiceMuted: muted });
  else muteCall(muted);
}
export function endVoiceChat() {
  if (!build.simulated) return hangUp();
  const { voiceChat } = view.get();
  view.set(NO_CALL);
  if (voiceChat) core.endVoiceChat(voiceChat.botId);
}

export function saveFile({ name, type, text }: ExportFile) {
  const url = URL.createObjectURL(new Blob([text], { type }));
  const link = document.createElement("a");
  link.href = url;
  link.download = name;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
  toast(`Downloading ${name}`);
}

const NO_CLIPBOARD = "The clipboard isn't available here";
export async function copyText(text: string, said: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast(said);
  } catch {
    toast(NO_CLIPBOARD);
  }
}

const writeLater = async (text: Promise<string>) => navigator.clipboard.write([new ClipboardItem({ "text/plain": text })]);

/** For text that is still on its way. WebKit accepts a copy only during the click, so the copy starts before the text is ready. */
export async function copyLater(text: Promise<string>, said: string, failed: string) {
  const [made, copied] = await Promise.allSettled([text, writeLater(text)]);
  if (made.status === "rejected") toast(`${failed}: ${troubleOf(made.reason)}`);
  else toast(copied.status === "fulfilled" ? said : NO_CLIPBOARD);
}

export const copyDiagnostics = () => copyLater(shell.collectDiagnostics(), "Copied redacted diagnostics", "Diagnostics could not be collected");
