import { localSpeech, packs } from "../core/voice/local-speech";
import { openLocalVoices } from "../components/dialogs/local-voices";
import { stopReading } from "../components/chat/reading";
import { ask } from "../components/dialogs/form";
import { selectionOf } from "../core/providers/catalog";
import type { Bot } from "../core/types";
import { checkRoute, conversation, type CallMode } from "../core/voice/call";
import { CLOUD_NAMES, speechEngine } from "../core/voice/config";
import { firstSpeech, speechNames } from "../core/voice/read-aloud";
import { shell, troubleOf } from "../native/bridge";
import { instructionsOf } from "../native/core";
import { holdMicrophone, newRecordingId } from "../native/dictation";
import { liveVoice } from "../native/live-speaking";
import { hasSystemVoice, NO_VOICES } from "../native/speaking";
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
  const speech = prefs.speech ?? firstSpeech(true);
  const model = currentChoice(bot.selection);
  const selection = model ? selectionOf(model) : bot.selection;
  return { botId: bot.id, instructions: instructionsOf(bot), mode, speech, selection, voice };
}

export function offerCall(bot: Bot) {
  const fixed = route(bot);
  const { mode, voice, speech, selection } = fixed;
  const engine = speechEngine(voice);
  if (mode === "offline" && engine.runtime === "model" && speech !== "kokoro") {
    return openLocalVoices("Choose a downloaded voice for offline calls, then start the call again.");
  }
  try {
    checkRoute(mode, engine, speech);
  } catch (error) {
    toast(troubleOf(error));
    return;
  }
  if (speech === "off") return;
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
    let callId: string | null = null;
    const stop = () => shell.stopVoiceCall(id).catch((error: unknown) => toast(troubleOf(error)));
    const fail = (error: unknown, missingPack = false) => {
      if (closed) return;
      cancel();
      if (missingPack) return openLocalVoices(troubleOf(error));
      if (error === NO_VOICES) return openLocalVoices("No system voice is available. Download a voice for this computer, then start the call again.");
      toast(troubleOf(error));
    };
    const status = (callStatus: string) => {
      if (!closed) view.set({ callStatus });
    };
    const voiceNow = () => localSpeech(view.get().prefs);
    // The sound output opens with the click that starts the call, and stays open until it ends.
    const speaker = liveVoice(speech, bot.voice.speed, voiceNow, { onChange: () => call.spoke(), onTrouble: fail });
    const call = conversation({
      voice: speaker,
      send: async (turn) => {
        // An interruption or a new choice of voice can leave no model loaded. Load it while the Bot thinks.
        if (speech === "kokoro") void shell.prepareKokoro(voiceNow().pack).catch(() => {});
        if (callId) await shell.takeCallTurn(callId, turn);
      },
      status, fail,
    });
    const check = () => {
      const current = currentBot();
      if (!current || !view.get().voiceChat || JSON.stringify(route(current)) !== JSON.stringify(fixed)) cancel();
    };
    function cancel() {
      if (closed) return;
      closed = true;
      active = null;
      leaveView();
      leaveCore();
      window.removeEventListener("pagehide", cancel);
      call.close();
      speaker.close();
      if (opening) void stop();
      endCall();
      view.set({ voiceChat: false, voiceMuted: false, callStatus: "" });
    }
    function endCall() {
      const ended = callId;
      callId = null;
      if (ended) shell.endVoiceCall(ended).catch((error: unknown) => toast(troubleOf(error)));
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
      if (engine.runtime === "model" && !engine.id) throw new Error("Choose a recognition model in Settings › Voice first.");
      if (speech === "system" && !await hasSystemVoice()) return fail(NO_VOICES);
      if (closed) return;
      if (speech === "deepgram" || speech === "elevenlabs") {
        if (!(await shell.speechProviders()).find(({ id }) => id === speech)?.key?.configured) throw new Error("Add a voice key in Settings › Voice.");
      } else if (speech === "gemini" || speech === "xai") {
        await providers.load();
        if (!providers.get().overview?.api?.find(({ provider }) => provider === speech)?.key?.configured) throw new Error("Add a voice key in Settings › Voice.");
      }
      if (closed) return;
      const { engine: recognition } = await shell.voiceStatus(engine);
      if (recognition.state !== "ready") throw new Error(recognition.detail);
      if (closed) return;
      const { pack } = localSpeech(view.get().prefs);
      if (speech === "kokoro" && !(await shell.kokoroInstalled(pack))) {
        if (closed) return;
        cancel();
        return openLocalVoices("Download a voice, then start the call again.");
      }
      if (closed) return;
      await Promise.all([shell.voicePreflight(mode, selection), speech === "kokoro" && shell.prepareKokoro(pack)]);
      if (closed) return;
      callId = await shell.openVoiceCall({ botId: bot.id, botName: bot.name, instructions: fixed.instructions, voiceCall: mode, ...(selection && { selection }) });
      if (closed) return endCall();
      await shell.followVoiceCall(callId, call.update);
      if (closed) return;
      opening = true;
      const echoCancelled = await shell.startVoiceCall(id, engine, voice.microphones.map(({ id }) => id), call.input);
      if (closed) return stop();
      ready = true;
      status("Listening");
      if (!echoCancelled) toast("Echo cancellation is unavailable. Use headphones for this call.");
    }

    stopReading();
    holdMicrophone({ cancel });
    active = { cancel, mute };
    view.set({ voiceChat: true, voiceMuted: false, callStatus: "Connecting" });
    const leaveView = view.subscribe(check);
    const leaveCore = core.subscribe(check);
    window.addEventListener("pagehide", cancel);
    void connect().catch(fail);
  };

  if (mode === "offline") return start();
  const recognition = engine.runtime === "cloud" ? CLOUD_NAMES[engine.provider] : engine.runtime === "server" ? engine.address : "this computer";
  const model = selection ?? providers.get().overview?.configured;
  ask({
    title: "Call " + bot.name + "?",
    text: "Audio goes to " + recognition + ". Your conversation goes to " + (model ? model.provider + " (" + model.model + ")" : "the configured bot provider")
      + ". It includes this chat and earlier calls. The call stays out of the chat, and a report of it is saved for the bot. " + (speech === "kokoro" ? packs[localSpeech(view.get().prefs).pack].name : speechNames[speech]) + " reads the replies."
      + (speech === "kokoro" || speech === "system" ? "" : " This sends reply text, including any Google data, to " + speechNames[speech] + " for this call.")
      + " Providers may charge for use. Use headphones to avoid echo.",
    confirm: "Start call", onSubmit: start,
  });
}
