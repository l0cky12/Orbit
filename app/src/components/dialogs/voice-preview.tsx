import { useEffect, useRef, useState } from "react";
import { localSpeech, localSpeed } from "../../core/voice/local-speech";
import type { SpeechProvider } from "../../core/voice/read-aloud";
import { speak, type Speaking } from "../../native/speaking";
import { toast } from "../../ui/overlay-state";
import { core, useCurrentBot, useView } from "../../ui/session";
import { stopReading } from "../chat/reading";
import { cssVars } from "../Avatar";
import { Row } from "./setting-rows";

export function VoicePreview({ speech }: { speech: Exclude<SpeechProvider, "off"> }) {
  const bot = useCurrentBot();
  const local = localSpeech(useView((v) => v.prefs));
  const speed = speech === "kokoro" ? localSpeed(bot?.voice.speed ?? 1) : bot?.voice.speed ?? 1;
  const calling = useView((v) => v.voiceChat);
  const [playing, setPlaying] = useState(false);
  const [timing, setTiming] = useState("");
  const sample = useRef<Speaking | null>(null);
  const stop = () => {
    sample.current?.stop();
    sample.current = null;
    setPlaying(false);
  };
  useEffect(() => () => sample.current?.stop(), []);
  useEffect(() => {
    if (calling) stop();
  }, [calling]);
  const preview = () => {
    if (playing) return stop();
    stopReading();
    setTiming("");
    setPlaying(true);
    sample.current = speak(speech, ["Hey, it's good to hear you. What should we work on today?"], speed, {
      onPassage() {},
      onReady(seconds, duration) {
        if (speech !== "kokoro") return;
        const tip = seconds > duration && local.pack !== "piper" ? " Try Piper for faster replies." : "";
        setTiming(`Ready in ${seconds.toFixed(1)} s for ${duration.toFixed(1)} s of speech.${tip}`);
      },
      onEnd: stop,
      onTrouble(reason) { stop(); toast(reason); },
    }, local);
  };
  return (
    <Row label="Voice preview" note={timing || (bot && "Speed applies to calls and playback for " + bot.name + ".")}>
      {bot && <label className="voice-speed"><input type="range" aria-label="Speech speed" min="0.7" max="1.5" step="0.1" value={speed} style={cssVars({ "--at": ((speed - 0.7) / 0.8 * 100) + "%" })}
        onChange={(event) => core.updateBot({ botId: bot.id, patch: { voice: { ...bot.voice, speed: event.target.valueAsNumber } } })} /></label>}
      <span className="fact">{speed.toFixed(1)}x</span>
      <button className="pill is-quiet" data-action="preview-voice" disabled={calling} onClick={preview}>{playing ? "Stop" : "Preview"}</button>
    </Row>
  );
}
