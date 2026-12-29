import { callPhrases } from "../core/voice/local-speech";
import { hostedOf, packOf, providerOf, sourceNames, speechOf } from "../core/voice/voices";
import { askForVoice, voiceFailed } from "../components/details/VoicePicker";
import { stopReading } from "../components/chat/reading";
import { ask } from "../components/dialogs/form";
import { selectionOf } from "../core/providers/catalog";
import type { Bot } from "../core/types";
import { checkRoute, conversation, type CallMode } from "../core/voice/call";
import { CLOUD_NAMES, speechEngine } from "../core/voice/config";
import { shell, troubleOf } from "../native/bridge";
import { instructionsOf } from "../native/core";
import { holdMicrophone, newRecordingId } from "../native/dictation";
import { hasSystemVoice, speak, NO_VOICES } from "../native/speaking";
import { stopSample, troubleOfBot, voiceOfBot } from "./bot-voices";
import { currentChoice, providers } from "./models";
import { toast } from "./overlay-state";
import { core, currentBot, native, view } from "./session";
import { voiceOf } from "./voice";

let active: { cancel(): void; mute(value: boolean): void } | null = null;

export const hangUp = () => active?.cancel();
export const muteCall = (value: boolean) => active?.mute(value);

function route(bot: Bot) {
  const { prefs } = view.get();
  const voice = voiceOf();
  const mode: CallMode = prefs.offlineCalls ? "offline" : "standard";
  const speech = providerOf(voiceOfBot(bot).source);
  const model = currentChoice(bot.selection);
  const selection = model ? selectionOf(model) : bot.selection;
  return { botId: bot.id, instructions: instructionsOf(bot), mode, speech, selection, voice };
}

export function offerCall(bot: Bot) {
  const fixed = route(bot);
  const { mode, voice, speech, selection } = fixed;
  const engine = speechEngine(voice);
  if (mode === "offline" && engine.runtime === "model" && speech !== "kokoro") {
    return askForVoice(bot, "Offline calls need a downloaded voice. Choose one, then start the call again.");
  }
  const trouble = troubleOfBot(bot);
  if (trouble) return askForVoice(bot, `${trouble} Choose another voice, then start the call again.`);
  try {
    checkRoute(mode, engine, speech);
  } catch (error) {
    toast(troubleOf(error));
    return;
  }
  const start = () => {
    const now = currentBot();
    if (active || !native) return;
    if (!now || JSON.stringify(route(now)) !== JSON.stringify(fixed) || core.snapshot().status[bot.id] || native.isWaiting(bot.id)) {
      return toast("The conversation or voice settings changed. Check them and start the call again.");
    }
    const id = newRecordingId();
    let closed = false;
    let opening = false;
    let ready = false;
    let changing = false;
    const stop = () => shell.stopVoiceCall(id).catch((error: unknown) => toast(troubleOf(error)));
    const fail = (error: unknown, missingPack = false) => {
      if (closed) return;
      cancel();
      if (missingPack || error === NO_VOICES) return askForVoice(bot, troubleOf(error));
      void voiceFailed(bot, troubleOf(error));
    };
    const status = (callStatus: string) => {
      if (!closed) view.set({ callStatus });
    };
    // A new voice applies to the next reply. `check` ends the call when a service would hear it that the user did not agree to.
    const voiceNow = () => voiceOfBot(core.snapshot().bots.find(({ id }) => id === bot.id) ?? bot);
    const load = async () => {
      const pack = packOf(voiceNow().source);
      if (pack) await shell.prepareKokoro(pack);
    };
    const call = conversation({
      send: (turnId, text, owner) => {
        // An interruption or a new choice of voice leaves no model loaded. Load it while the Bot thinks.
        void load().catch(() => {});
        return shell.sendMessage({
          botId: bot.id, botName: bot.name, turnId, text, instructions: fixed.instructions, voiceCall: mode, ...(owner && { replyTo: owner }), ...(selection && { selection }),
        });
      },
      stop: (turnId) => shell.stopTurn({ botId: bot.id, turnId }),
      play: (sentences, onEnd) => {
        const now = voiceNow();
        const phrases = packOf(now.source) && now.source !== "piper" ? callPhrases(sentences) : sentences;
        return speak(providerOf(now.source), phrases, now.speed, { onPassage() {}, onEnd, onTrouble: fail }, speechOf(now));
      },
      status, fail,
    });
    const leave = native.onEvents(bot.id, call.event);
    const check = () => {
      const current = currentBot();
      if (!current || !view.get().voiceChat) return cancel();
      const now = route(current);
      const staysHere = !hostedOf(voiceOfBot(current).source) && mode !== "offline";
      if (JSON.stringify({ ...now, ...(staysHere && { speech }) }) !== JSON.stringify(fixed)) cancel();
    };
    function cancel() {
      if (closed) return;
      closed = true;
      active = null;
      leave();
      leaveView();
      leaveCore();
      window.removeEventListener("pagehide", cancel);
      call.close();
      if (opening) void stop();
      view.set({ voiceChat: false, voiceMuted: false, callStatus: "" });
    }
    function mute(value: boolean) {
      if (closed || !ready || changing) return;
      changing = true;
      if (value) call.mute(true);
      shell.muteVoiceCall(id, value).then(() => {
        if (closed) return;
        changing = false;
        call.mute(value);
        view.set({ voiceMuted: value });
      }, fail);
    }

    async function connect() {
      const noKey = `${voiceNow().name} needs an API key for ${sourceNames[voiceNow().source]}.`;
      if (engine.runtime === "model" && !engine.id) throw new Error("Choose a recognition model in Settings › Voice first.");
      if (speech === "system" && !await hasSystemVoice()) return fail(NO_VOICES);
      if (closed) return;
      if (speech === "deepgram" || speech === "elevenlabs") {
        if (!(await shell.speechProviders()).find(({ id }) => id === speech)?.key?.configured) return fail(noKey, true);
      } else if (speech === "gemini" || speech === "xai") {
        await providers.load();
        if (!providers.get().overview?.api?.find(({ provider }) => provider === speech)?.key?.configured) return fail(noKey, true);
      }
      if (closed) return;
      const { engine: recognition } = await shell.voiceStatus(engine);
      if (recognition.state !== "ready") throw new Error(recognition.detail);
      if (closed) return;
      const pack = packOf(voiceNow().source);
      if (pack && !(await shell.kokoroInstalled(pack))) {
        return fail(`${voiceNow().name} needs ${sourceNames[pack]}, which is not downloaded.`, true);
      }
      if (closed) return;
      await Promise.all([shell.voicePreflight(mode, selection), load()]);
      if (closed) return;
      opening = true;
      const echoCancelled = await shell.startVoiceCall(id, engine, voice.microphones.map(({ id }) => id), call.input);
      if (closed) return stop();
      ready = true;
      status("Listening");
      if (!echoCancelled) toast("Echo cancellation is unavailable. Use headphones for this call.");
    }

    stopReading();
    stopSample();
    holdMicrophone({ cancel });
    active = { cancel, mute };
    view.set({ voiceChat: true, voiceMuted: false, callStatus: "Connecting" });
    const leaveView = view.subscribe(check);
    const leaveCore = core.subscribe(check);
    window.addEventListener("pagehide", cancel);
    void connect().catch(fail);
  };

  if (mode === "offline") return start();
  const spoken = voiceOfBot(bot);
  const recognition = engine.runtime === "cloud" ? CLOUD_NAMES[engine.provider] : engine.runtime === "server" ? engine.address : "this computer";
  const model = selection ?? providers.get().overview?.configured;
  ask({
    title: "Call " + bot.name + "?",
    text: "Audio goes to " + recognition + ". Your conversation goes to " + (model ? model.provider + " (" + model.model + ")" : "the configured bot provider")
      + ". History includes prior offline calls. " + spoken.name + " (" + sourceNames[spoken.source] + ") reads the replies."
      + (speech === "kokoro" || speech === "system" ? "" : " This sends reply text, including any Google data, to " + sourceNames[spoken.source] + " for this call.")
      + " Providers may charge for use. Use headphones to avoid echo.",
    confirm: "Start call", onSubmit: start,
  });
}
