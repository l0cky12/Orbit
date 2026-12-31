import { packOf, providerOf, sourceNames } from "../core/voice/voices";
import { askForVoice, voiceFailed } from "../components/details/VoicePicker";
import { stopReading } from "../components/chat/reading";
import { ask } from "../components/dialogs/form";
import { selectionOf } from "../core/providers/catalog";
import type { Bot } from "../core/types";
import { checkRoute, conversation, type CallMode, type CallStatus } from "../core/voice/call";
import { CLOUD_NAMES, speechEngine } from "../core/voice/config";
import { shell, troubleOf } from "../native/bridge";
import { callLog } from "../native/log";
import { instructionsOf } from "../native/core";
import { cancelActiveRecording, newRecordingId } from "../native/dictation";
import { liveVoice } from "../native/live-speaking";
import { hasSystemVoice, NO_VOICES } from "../native/speaking";
import { standDown, warmUp } from "./call-line";
import { refusalInCall, stopSample, troubleOfBot, voiceOfBot } from "./bot-voices";
import { followVoice, heard } from "./call-sound";
import { currentChoice, providers } from "./models";
import { toast } from "./overlay-state";
import { core, currentBot, native, view } from "./session";
import { NO_CALL } from "./state";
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
    if (!now || JSON.stringify(route(now)) !== JSON.stringify(fixed) || native.isWaiting(bot.id)) {
      return toast("The conversation or voice settings changed. Check them and start the call again.");
    }
    const id = newRecordingId();
    let closed = false;
    let opening = false;
    let ready = false;
    let muted = false;
    let telling = Promise.resolve();
    let echoCancelled = true;
    let callId: string | null = null;
    /** Until agentd has the call, what the caller says waits here. */
    let session: Promise<void> | null = null;
    const clicked = performance.now();
    const log = callLog(mode, engine.runtime);
    const timed = <T>(step: "session" | "voice" | "microphone", work: Promise<T>) => work.then((result) => {
      log.step(`${step} ready`);
      return result;
    }).finally(() => performance.measure(`call: ${step}`, { start: clicked }));
    const stop = () => shell.stopVoiceCall(id).catch((error: unknown) => toast(troubleOf(error)));
    const fail = (error: unknown, missingPack = false) => {
      if (closed) return;
      log.failed(error);
      cancel();
      if (missingPack || error === NO_VOICES) return askForVoice(bot, troubleOf(error));
      void voiceFailed(bot, troubleOf(error));
    };
    const status = (callStatus: CallStatus) => {
      if (!closed) view.set({ callStatus });
    };
    const caller = () => core.snapshot().bots.find(({ id }) => id === bot.id);
    // Synced settings can bypass the picker. Keep the last voice approved for this call.
    let approved = voiceOfBot(now);
    const voiceNow = () => {
      const next = voiceOfBot(caller() ?? bot);
      if (!refusalInCall(bot, next)) approved = next;
      return approved;
    };
    const load = async () => {
      const pack = packOf(voiceNow().source);
      if (pack) await shell.prepareKokoro(pack);
    };
    // The sound output opens with the click that starts the call, and stays open until it ends.
    const speaker = liveVoice(voiceNow, { onChange: () => call.spoke(), onTrouble: fail });
    followVoice(speaker.level);
    const call = conversation({
      voice: speaker,
      hearsItself: () => !echoCancelled,
      send: async (turn) => {
        // An interruption or a new choice of voice can leave no model loaded. Load it while the Bot thinks.
        void load().catch(() => {});
        if (!callId) await session;
        if (callId) await shell.takeCallTurn(callId, turn);
      },
      status, fail, hangUp: cancel,
    });
    function cancel() {
      if (closed) return;
      log.step("ended");
      closed = true;
      active = null;
      leaveCore();
      window.removeEventListener("pagehide", cancel);
      call.close();
      speaker.close();
      followVoice(null);
      if (opening) void stop().then(standDown);
      else standDown();
      endCall();
      view.set(NO_CALL);
    }
    function endCall() {
      const ended = callId;
      callId = null;
      if (ended) shell.endVoiceCall(ended).catch((error: unknown) => toast(troubleOf(error)));
    }
    /** Counts at once here. The microphone hears of each click in order, or of the last one as soon as it is open. */
    function mute(value: boolean) {
      if (closed) return;
      muted = value;
      call.mute(value);
      view.set({ voiceMuted: value });
      if (ready) tellMicrophone(value);
    }
    function tellMicrophone(value: boolean) {
      telling = telling.then(() => (closed ? undefined : shell.muteVoiceCall(id, value))).catch(fail);
    }

    async function checkVoice() {
      const noKey = `${voiceNow().name} needs an API key for ${sourceNames[voiceNow().source]}.`;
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
      await load();
    }

    async function openSession() {
      await shell.voicePreflight(mode, selection);
      if (closed) return;
      callId = await shell.openVoiceCall({ botId: bot.id, botName: bot.name, instructions: fixed.instructions, voiceCall: mode, ...(selection && { selection }) });
      if (closed) return endCall();
      await shell.followVoiceCall(callId, call.update);
    }

    async function listen() {
      opening = true;
      echoCancelled = await shell.startVoiceCall(id, engine, voice.microphones.map(({ id }) => id), call.input, heard);
      if (closed) return stop();
      // The microphone has given its first sound.
      ready = true;
      if (muted) tellMicrophone(true);
      // Who calls once calls again. Before that, no microphone opens unasked.
      if (view.get().prefs.readyCalls === undefined) view.set({ prefs: { ...view.get().prefs, readyCalls: true } });
      view.set({ callSince: Date.now() });
      status("Listening");
      if (!echoCancelled) toast("Echo cancellation is unavailable. Use headphones for this call.");
    }

    stopReading();
    stopSample();
    cancelActiveRecording();
    active = { cancel, mute };
    view.set({ ...NO_CALL, voiceChat: { botId: bot.id, mode, speech }, callStatus: "Connecting" });
    const leaveCore = core.subscribe(() => { if (!caller()) cancel(); });
    window.addEventListener("pagehide", cancel);
    if (engine.runtime === "model" && !engine.id) return fail(new Error("Choose a recognition model in Settings › Voice first."));
    session = timed("session", openSession());
    void Promise.all([timed("voice", checkVoice()), session, timed("microphone", listen())]).catch(fail);
  };

  if (mode === "offline") return start();
  // The caller reads the question while this loads.
  warmUp(bot);
  const spoken = voiceOfBot(bot);
  const recognition = engine.runtime === "cloud" ? CLOUD_NAMES[engine.provider] : engine.runtime === "server" ? engine.address : "this computer";
  const model = selection ?? providers.get().overview?.configured;
  ask({
    title: "Call " + bot.name + "?",
    text: "Audio goes to " + recognition + ". Your conversation goes to " + (model ? model.provider + " (" + model.model + ")" : "the configured bot provider")
      + ". It includes this chat and earlier calls. The call stays out of the chat, and a report of it is saved for the bot. If the bot still works when you hang up, its answer comes in the chat. " + spoken.name + " (" + sourceNames[spoken.source] + ") reads the replies."
      + (speech === "kokoro" || speech === "system" ? "" : " This sends reply text, including any Google data, to " + sourceNames[spoken.source] + " for this call.")
      + " Providers may charge for use.",
    confirm: "Start call", onSubmit: start,
    onClose: () => {
      if (!active) standDown();
    },
  });
}
