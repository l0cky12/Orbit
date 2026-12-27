import { useEffect, useRef, useState } from "react";
import { firstSpeech, speechNames, SPEECH_PROVIDERS, type HostedSpeech, type SpeechProvider } from "../../core/voice/read-aloud";
import { createStore, useStore } from "../../lib/store";
import { isNative, shell, troubleOf, type DownloadProgress } from "../../native/bridge";
import { speak, type Speaking } from "../../native/speaking";
import { providers, useProviders } from "../../ui/models";
import { toast } from "../../ui/overlay-state";
import { core, useCurrentBot, useView } from "../../ui/session";
import { stopReading } from "../chat/reading";
import { cssVars } from "../Avatar";
import { Switch } from "../Switch";
import { KeyForm } from "./provider-keys";
import { PickRow, Row, Section, setPref } from "./setting-rows";
import { useAnswer } from "./voice-state";

const choices = SPEECH_PROVIDERS.filter((value) => isNative || value === "off" || value === "system").map((value) => ({ value, label: speechNames[value] }));
const rates: Record<HostedSpeech, string> = {
  xai: "Eve costs $15 per million characters.",
  gemini: "Kore costs $0.50 per million input tokens and $9 per million audio tokens through Dec 31, 2026.",
  elevenlabs: "George costs about $0.04 per thousand characters on Flash.",
  deepgram: "Thalia costs about $0.03 per thousand characters on Aura-2.",
};

function noteOf(speech: SpeechProvider) {
  if (speech === "off") return "Replies have no Play button. Calls need a voice.";
  if (speech === "system") return "Uses the voice of this computer. No key, no cloud. Play is beside Copy on each reply.";
  if (speech === "kokoro") return "Recommended for English. Heart reads replies and calls on this computer. No key needed.";
  return "Play sends the text of that reply to " + speechNames[speech] + ". Calls send reply text too. " + rates[speech];
}

const download = createStore<{ progress: DownloadProgress | null; removing: boolean }>({ progress: null, removing: false });

async function install() {
  if (download.get().progress) return;
  download.set({ progress: { done: 0, total: 0 } });
  try {
    await shell.installKokoro((progress) => download.set({ progress }));
    toast("Kokoro is ready");
  } catch (error) {
    toast(troubleOf(error));
  } finally {
    download.set({ progress: null });
  }
}

function Kokoro({ busy }: { busy: boolean }) {
  const { progress, removing } = useStore(download, (state) => state);
  const { value, trouble, askAgain } = useAnswer(shell.kokoroInstalled);
  const running = !!progress;
  useEffect(askAgain, [askAgain, running, removing]);
  const remove = async () => {
    stopReading();
    download.set({ removing: true });
    try {
      await shell.removeKokoro();
    } catch (error) {
      toast(troubleOf(error));
    } finally {
      download.set({ removing: false });
    }
  };
  const percent = progress?.total ? Math.floor(progress.done * 100 / progress.total) : 0;
  return (
    <Row label="Kokoro 82M" note={trouble ?? "157 to 160 MB. Apache 2.0 weights. Download once, then play offline. For recognition, try Moonshine Tiny on older CPUs or Parakeet v3 on newer machines."}>
      {progress ? <>
        <span className="fact" role="progressbar" aria-label="Kokoro" aria-valuenow={percent}>{percent}%</span>
        <button className="pill is-quiet" onClick={() => void shell.cancelKokoro().catch((error: unknown) => toast(troubleOf(error)))}>Cancel</button>
      </> : value ?
        <button className="pill is-quiet" disabled={busy || removing} onClick={() => void remove()}>Remove</button> :
        <button className="pill is-solid" disabled={removing} onClick={() => void install()}>Download Kokoro</button>}
    </Row>
  );
}

function PlaybackKey({ provider }: { provider: HostedSpeech }) {
  const { overview } = useProviders();
  const { value, trouble, askAgain } = useAnswer(shell.speechProviders);
  const engine = useView((v) => v.prefs.voice?.engine);
  useEffect(() => {
    if (provider === "gemini" || provider === "xai") void providers.load();
  }, [provider]);
  if (engine === provider) return <Row label="Shared key" note="Uses the recognition key above.">{null}</Row>;
  const speechOnly = provider === "elevenlabs" || provider === "deepgram";
  const key = speechOnly ? value?.find(({ id }) => id === provider)?.key : overview?.api?.find((item) => item.provider === provider)?.key;
  if (!key) return <Row label="API key" note={trouble ?? "Checking the saved key…"}>{null}</Row>;
  return (
    <KeyForm
      brand={{ id: provider, name: speechNames[provider] }} status={key} problem={null} hint="Preview uses the saved API key and may incur a charge."
      onSave={async (secret) => {
        if (speechOnly) await shell.saveSpeechKey(provider, secret);
        else await providers.saveKey(provider, secret);
        askAgain();
      }}
      onDelete={async () => {
        if (speechOnly) await shell.deleteSpeechKey(provider);
        else await providers.deleteKey(provider);
        askAgain();
      }}
    />
  );
}

function Playback({ speech }: { speech: Exclude<SpeechProvider, "off"> }) {
  const bot = useCurrentBot();
  const calling = useView((v) => v.voiceChat);
  const [playing, setPlaying] = useState(false);
  const sample = useRef<Speaking | null>(null);
  const stop = () => {
    sample.current?.stop();
    sample.current = null;
    setPlaying(false);
  };
  useEffect(() => () => sample.current?.stop(), []);
  const preview = () => {
    if (playing) return stop();
    stopReading();
    setPlaying(true);
    sample.current = speak(speech, ["Hey, it's good to hear you. What should we work on today?"], bot?.voice.speed ?? 1, {
      onPassage() {}, onEnd: stop, onTrouble(reason) { stop(); toast(reason); },
    });
  };
  return <>
    {speech === "kokoro" ? <Kokoro busy={playing || calling} /> : speech !== "system" && <PlaybackKey provider={speech} />}
    <Row label="Voice preview" note={bot && "Speed applies to calls and playback for " + bot.name + "."}>
      {bot && <label className="voice-speed"><input type="range" aria-label="Speech speed" min="0.7" max="1.5" step="0.1" value={bot.voice.speed} style={cssVars({ "--at": ((bot.voice.speed - 0.7) / 0.8 * 100) + "%" })}
        onChange={(event) => core.updateBot({ botId: bot.id, patch: { voice: { ...bot.voice, speed: event.target.valueAsNumber } } })} /></label>}
      <span className="fact">{(bot?.voice.speed ?? 1).toFixed(1)}x</span>
      <button className="pill is-quiet" disabled={calling} onClick={preview}>{playing ? "Stop" : "Preview"}</button>
    </Row>
  </>;
}

export function ReadAloudSettings() {
  const speech = useView((v) => v.prefs.speech ?? firstSpeech(isNative));
  const offline = useView((v) => v.prefs.offlineCalls ?? false);
  return (
    <Section title="Read aloud">
      <PickRow label="Speech provider" name="speech" note={noteOf(speech)} choices={choices} value={speech}
        onPick={(value) => { stopReading(); setPref("speech", value); }} />
      {isNative && speech !== "off" && <Playback key={speech} speech={speech} />}
      {isNative && <Row label="Offline calls only"
        note="Uses downloaded recognition, Kokoro and an installed Ollama model on this computer. All tools are off during offline calls. Dictation and manual playback use their own settings.">
        <Switch large label="Offline calls only" on={offline} onToggle={() => setPref("offlineCalls", !offline)} />
      </Row>}
      {isNative && <Row label="Call privacy" note={offline
        ? "Transcripts stay in this chat. If you switch to a hosted bot later, it can receive this history. Use headphones to avoid echo."
        : "Calls use the engine above and save transcripts in this chat. Review tool approvals here. Use headphones to avoid echo."}>{null}</Row>}
    </Section>
  );
}
