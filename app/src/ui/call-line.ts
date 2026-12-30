import { speechEngine } from "../core/voice/config";
import { packOf } from "../core/voice/voices";
import type { Bot } from "../core/types";
import { shell } from "../native/bridge";
import { dropSound, warmSound } from "../native/live-speaking";
import { voiceOfBot } from "./bot-voices";
import { currentBot, view } from "./session";
import { voiceOf } from "./voice";

const microphonesOf = () => voiceOf().microphones.map(({ id }) => id);

let sound: ReturnType<typeof setTimeout> | undefined;

/** Loads what a call would otherwise wait for. The microphone opens and does not record. A call reports what is missing. */
export function warmUp(bot: Bot) {
  const pack = packOf(voiceOfBot(bot).source);
  void shell.prepareVoiceCall(speechEngine(voiceOf()), microphonesOf()).catch(() => {});
  if (pack) void shell.prepareKokoro(pack).catch(() => {});
  // The dialog appears first, because this blocks the page.
  clearTimeout(sound);
  sound = setTimeout(() => {
    if (!view.get().voiceChat) warmSound();
  }, 50);
}

/** After a call, or when none started. */
export function standDown() {
  const bot = currentBot();
  if (view.get().prefs.readyCalls && bot) warmUp(bot);
  else {
    clearTimeout(sound);
    dropSound();
    void shell.releaseVoiceCall().catch(() => {});
  }
}

/** Follows the setting that keeps calls ready, and what the next call would use. */
export function keepCallsReady() {
  // A page that reloads during a call leaves a loaded line behind, so the first look always settles it.
  let last: string | null = null;
  const follow = () => {
    const { prefs, voiceChat } = view.get();
    const next = prefs.readyCalls ? JSON.stringify([speechEngine(voiceOf()), microphonesOf()]) : "";
    if (next === last) return;
    last = next;
    // A call settles the line itself when it ends.
    if (voiceChat) return;
    standDown();
  };
  follow();
  view.subscribe(follow);
}
