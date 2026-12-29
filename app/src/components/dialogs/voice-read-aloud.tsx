import { useEffect } from "react";
import { firstSpeech, speechNames, SPEECH_PROVIDERS, type HostedSpeech, type SpeechProvider } from "../../core/voice/read-aloud";
import { VoicePreview } from "./voice-preview";
import { LocalVoices } from "./local-voices";
import { isNative, shell } from "../../native/bridge";
import { providers, useProviders } from "../../ui/models";
import { useView } from "../../ui/session";
import { stopReading } from "../chat/reading";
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
  if (speech === "kokoro") return "Download an English voice for calls and Read Aloud. Speech runs on this computer without a key.";
  return "Play sends the text of that reply to " + speechNames[speech] + ". Calls send reply text too. " + rates[speech];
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

export function ReadAloudSettings() {
  const speech = useView((v) => v.prefs.speech ?? firstSpeech(isNative));
  const offline = useView((v) => v.prefs.offlineCalls ?? false);
  return (
    <Section title="Read aloud">
      <PickRow label="Speech provider" name="speech" note={noteOf(speech)} choices={choices} value={speech}
        onPick={(value) => { stopReading(); setPref("speech", value); }} />
      {isNative && speech === "kokoro" && <LocalVoices />}
      {isNative && speech !== "off" && speech !== "kokoro" && <>
        {speech !== "system" && <PlaybackKey key={speech} provider={speech} />}
        <VoicePreview key={speech} speech={speech} />
      </>}
      {isNative && <Row label="Offline calls only"
        note="Uses downloaded recognition, a local voice and an installed Ollama model on this computer. All tools are off during offline calls. Dictation and manual playback use their own settings.">
        <Switch large label="Offline calls only" on={offline} onToggle={() => setPref("offlineCalls", !offline)} />
      </Row>}
      {isNative && <Row label="Call privacy" note={offline
        ? "What you say stays out of the chat. Your local model writes a report, and the words are then deleted. If you switch to a hosted bot later, it can receive the report. Use headphones to avoid echo."
        : "Calls use the engine above. What you say stays out of the chat. The bot writes a report, and the words are then deleted. Approve tools in the chat. Use headphones to avoid echo."}>{null}</Row>}
    </Section>
  );
}
