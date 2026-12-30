import { selectionOf } from "../core/providers/catalog";
import { cleanupSetup, spokenText, type Cleanup } from "../core/voice/cleanup";
import { correctWith, wordsIn } from "../core/voice/dictionary";
import { isNative, shell, troubleOf } from "../native/bridge";
import { currentChoice, needsProviders, providers } from "./models";
import { toast } from "./overlay-state";
import { core, view } from "./session";
import { sharedWords } from "./shared-words";

let latest = 0;
let listed = Promise.resolve();
export const prepareSpoken = () => void (listed = sharedWords.load());
export const dropSpoken = () => void latest++;

async function chatModelOf(botId: string) {
  const own = core.snapshot().bots.find(({ id }) => id === botId)?.selection;
  if (needsProviders(own)) await providers.load();
  const choice = currentChoice(own);
  return choice ? selectionOf(choice) : own;
}

/** Runs while the person speaks, so a slow start does not wait for the text. The cleanup reads the choice again. */
export async function prepareCleanup(botId: string) {
  const turn = latest;
  const { cleanup } = view.get().prefs;
  if (!cleanup?.on || !isNative) return;
  const chatModel = cleanup.model ? undefined : await chatModelOf(botId);
  if (turn === latest) await shell.prepareCleanup(cleanupSetup(cleanup, chatModel));
}

async function cleanUp(cleanup: Cleanup, botId: string, transcript: string, words: readonly string[], isDropped: () => boolean) {
  if (!isNative) throw new Error("Cleanup needs the desktop app.");
  const chatModel = cleanup.model ? undefined : await chatModelOf(botId);
  if (isDropped()) return null;
  const draft = view.get().drafts[botId] ?? "";
  return shell.cleanTranscript(spokenText(cleanup, { transcript, draft, words, chatModel }));
}

export async function tidySpoken(botId: string, transcript: string): Promise<string | null> {
  const turn = ++latest;
  const isDropped = () => turn !== latest;
  view.set({ recording: "writing" });
  await listed;
  if (isDropped()) return null;
  const { cleanup, dictionary = [] } = view.get().prefs;
  const words = [...dictionary, ...sharedWords.get().words];
  const corrected = correctWith(words, transcript);
  if (!cleanup?.on) return corrected;
  view.set({ recording: "cleaning" });
  try {
    const cleaned = await cleanUp(cleanup, botId, corrected, wordsIn(words, corrected), isDropped);
    return isDropped() ? null : cleaned;
  } catch (error) {
    if (isDropped()) return null;
    toast(`Added without cleanup. ${troubleOf(error)}`);
    return corrected;
  }
}
