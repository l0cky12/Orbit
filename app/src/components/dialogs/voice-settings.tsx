import { useEffect } from "react";
import { modelOf } from "../../core/voice/catalog";
import { CLOUD_NAMES, CLOUD_PROVIDERS, cloudNameOf, firstVoice, LANGUAGES, speechEngine, type VoiceConfig } from "../../core/voice/config";
import { useStore } from "../../lib/store";
import { build } from "../../ui/build";
import { useView } from "../../ui/session";
import { changeVoice, downloads } from "../../ui/voice";
import { Fact, PickRow, Row, Section, type Choice } from "./setting-rows";
import { CleanupSettings } from "./voice-cleanup";
import { CloudKey } from "./voice-cloud";
import { Dictionaries } from "./voice-dictionary";
import { Microphones } from "./voice-microphones";
import { Models } from "./voice-models";
import { ReadAloudSettings } from "./voice-read-aloud";
import { useVoiceStatus } from "./voice-state";

const ENGINE_CHOICES: readonly Choice<VoiceConfig["engine"]>[] = [
  { value: "local", label: "Local" },
  ...CLOUD_PROVIDERS.map((value) => ({ value, label: CLOUD_NAMES[value] })),
];
const LANGUAGE_NAMES: Readonly<Record<VoiceConfig["language"], string>> = { en: "English", es: "Spanish", de: "German", fr: "French" };
const LANGUAGE_CHOICES = LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }));
const OWN_NAMES: Readonly<Record<string, string>> = { file: "Your whisper.cpp file", server: "Your speech server" };

const EnginePick = ({ voice }: { voice: VoiceConfig }) => {
  const provider = cloudNameOf(voice);
  return (
    <PickRow
      label="Engine" name="voiceEngine" choices={ENGINE_CHOICES} value={voice.engine} onPick={(engine) => changeVoice({ engine })}
      note={provider ? `Sends each recording to ${provider} over the internet` : voice.model === "server" ? "Sends recordings to your speech server" : "Runs on this computer. Recordings stay here and no key is needed."}
    />
  );
};

function DesktopVoice({ voice }: { voice: VoiceConfig }) {
  const { status, trouble, isChecking, askAgain } = useVoiceStatus(speechEngine(voice));
  const downloading = useStore(downloads, ({ running }) => running?.id);
  useEffect(askAgain, [askAgain, downloading]);
  const isReady = status?.engine.state === "ready";
  const ready = voice.engine === "local"
    ? { name: "Ready", note: "The microphone button and voice calls use it" }
    : { name: "Key saved", note: "The microphone button and voice calls use it. The first dictation shows whether the key works." };
  const name = cloudNameOf(voice) ?? modelOf(voice.model)?.name ?? OWN_NAMES[voice.model];
  const missing = name ? status?.engine.detail : "Press Use on a model below";
  return (
    <>
      <Section>
        <EnginePick voice={voice} />
        <Row label={name ?? "No model chosen"} note={trouble ?? (isReady ? ready.note : missing)}>
          <span className="fact" data-check="voice" data-state={isChecking ? undefined : isReady ? "ready" : "missing"}>
            {isChecking ? "Checking" : isReady ? ready.name : "Not ready"}
          </span>
        </Row>
        {voice.engine === "local" && voice.model === "canary-180m" && (
          <PickRow
            label="Spoken language" name="voiceLanguage" note="Canary has to know it before it listens" choices={LANGUAGE_CHOICES} value={voice.language}
            onPick={(language) => changeVoice({ language })}
          />
        )}
      </Section>
      {voice.engine === "local"
        ? <Models voice={voice} installed={status?.installed ?? []} />
        : <CloudKey key={voice.engine} provider={voice.engine} onChange={askAgain} />}
      <Microphones saved={voice.microphones} />
    </>
  );
}

const BrowserVoice = ({ voice }: { voice: VoiceConfig }) => (
  <Section>
    <EnginePick voice={voice} />
    <Fact label="Needs the desktop app" value="Not ready" note="A browser page cannot record for these engines. Dictate stays simulated here." />
  </Section>
);

export function Voice() {
  const voice = useView((v) => v.prefs.voice ?? firstVoice);
  return (
    <>
      {build.localVoice ? <DesktopVoice voice={voice} /> : <BrowserVoice voice={voice} />}
      <Dictionaries />
      <CleanupSettings />
      <ReadAloudSettings />
    </>
  );
}
