import { guessPreset } from "../../core/voice/recommend";
import { firstVoice, localEngine, type VoiceConfig } from "../../core/voice/config";
import { build } from "../../ui/build";
import { useView } from "../../ui/session";
import { Fact, PickRow, Section, type Choice } from "./setting-rows";
import { CleanupSettings } from "./voice-cleanup";
import { Dictionaries } from "./voice-dictionary";
import { Models } from "./voice-models";
import { ReadAloudSettings } from "./voice-read-aloud";
import { Setup, Test } from "./voice-setup";
import { changeVoice, useHardware, useVoiceStatus } from "./voice-state";

const ENGINE_CHOICES: readonly Choice<VoiceConfig["engine"]>[] = [
  { value: "builtin", label: "Built in" },
  { value: "local", label: "Local AI" },
];
const BUILTIN_NOTE = build.voice
  ? "Dictate writes a simulated sentence. Point & Chat uses the speech recognition of your browser."
  : "The desktop app has no built-in dictation. Choose Local AI to dictate.";
const NOTHING: readonly string[] = [];

function DesktopVoice({ voice }: { voice: VoiceConfig }) {
  const engine = localEngine(voice);
  const { status, trouble, isChecking, installed, checkAgain } = useVoiceStatus(voice.model, engine);
  const computer = useHardware();
  return (
    <>
      <Models chosen={voice.model} here={computer} first="here" installed={installed} />
      <Setup voice={voice} status={status} trouble={trouble} isChecking={isChecking} computer={computer} onCheck={checkAgain} />
      <Test key={JSON.stringify(engine)} engine={engine} />
    </>
  );
}

function graphicsName() {
  const context = document.createElement("canvas").getContext("webgl");
  const details = context?.getExtension("WEBGL_debug_renderer_info");
  return details ? String(context?.getParameter(details.UNMASKED_RENDERER_WEBGL)) : "";
}

const BrowserVoice = ({ voice }: { voice: VoiceConfig }) => (
  <>
    <Section title="Status">
      <Fact label="Needs the desktop app" value="Not ready" note="A browser page cannot start a local model. Until then, Dictate stays simulated here." />
    </Section>
    <Models chosen={voice.model} here={null} first={guessPreset(navigator.userAgent, graphicsName())} installed={NOTHING} />
  </>
);

export function Voice() {
  const voice = useView((v) => v.prefs.voice ?? firstVoice);
  const isLocal = voice.engine === "local";
  return (
    <>
      <Section>
        <PickRow
          label="Engine" name="voiceEngine" note={isLocal ? "Dictate uses an AI model on this computer. No key, no cloud." : BUILTIN_NOTE}
          choices={ENGINE_CHOICES} value={voice.engine} onPick={(engine) => changeVoice({ engine })}
        />
      </Section>
      {isLocal && (build.localVoice ? <DesktopVoice voice={voice} /> : <BrowserVoice voice={voice} />)}
      <Dictionaries />
      <CleanupSettings />
      <ReadAloudSettings />
    </>
  );
}
