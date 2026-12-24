import { useEffect, useRef, useState } from "react";
import { downloadCommand, firstVoice, localEngine, type LocalEngine, type Size, type VoiceConfig } from "../../core/voice/config";
import { shell, troubleOf, type VoiceCheck, type VoiceStatus } from "../../native/bridge";
import { dictate, type Dictation, type Listening } from "../../native/dictation";
import { copyText } from "../../ui/actions";
import { build } from "../../ui/build";
import { useView, view } from "../../ui/session";
import { Field } from "./form";
import { Fact, PickRow, Row, Section, setPref, type Choice } from "./setting-rows";

const ENGINE_CHOICES: readonly Choice<VoiceConfig["engine"]>[] = [
  { value: "builtin", label: "Built in" },
  { value: "local", label: "Local AI" },
];
const RUNTIME_CHOICES: readonly Choice<VoiceConfig["runtime"]>[] = [
  { value: "whisper", label: "whisper.cpp" },
  { value: "server", label: "Local server" },
];
const SIZE_LABELS: Readonly<Record<Size, string>> = {
  tiny: "Tiny, 75 MB",
  base: "Base, 142 MB",
  small: "Small, 466 MB",
  medium: "Medium, 1.5 GB",
};
const MODEL_CHOICES: readonly Choice<VoiceConfig["model"]>[] = [
  { value: "tiny", label: SIZE_LABELS.tiny },
  { value: "base", label: SIZE_LABELS.base },
  { value: "small", label: SIZE_LABELS.small },
  { value: "medium", label: SIZE_LABELS.medium },
  { value: "custom", label: "My own file" },
];
const TYPING_PAUSE_MS = 250;

const change = (next: Partial<VoiceConfig>) => setPref("voice", { ...(view.get().prefs.voice ?? firstVoice), ...next });

interface TextSettingProps {
  label: string;
  name: "modelPath" | "programPath" | "serverUrl" | "serverModel";
  placeholder: string;
}
function TextSetting({ label, name, placeholder }: TextSettingProps) {
  const value = useView((v) => (v.prefs.voice ?? firstVoice)[name]);
  return (
    <Field
      label={label} name={name} placeholder={placeholder} spellCheck={false} value={value}
      onChange={({ target }) => change({ [name]: target.value })}
    />
  );
}

const Whisper = ({ model }: { model: VoiceConfig["model"] }) => (
  <>
    <PickRow
      label="Model" name="voiceModel" note="A larger model hears better and takes longer" choices={MODEL_CHOICES} value={model}
      onPick={(value) => change({ model: value })}
    />
    <div className="voice-fields">
      {model === "custom" && <TextSetting label="Model file" name="modelPath" placeholder="/home/you/models/ggml-large-v3-turbo.bin" />}
      <TextSetting label="whisper-cli program" name="programPath" placeholder="Found on your PATH when empty" />
    </div>
  </>
);

const Server = () => (
  <div className="voice-fields">
    <TextSetting label="Address on this computer" name="serverUrl" placeholder="http://127.0.0.1:8080/inference" />
    <TextSetting label="Model name" name="serverModel" placeholder="Chosen by the server when empty" />
  </div>
);

type Checked = { readonly status: VoiceStatus } | { readonly trouble: string } | null;

function useVoiceStatus(engine: LocalEngine) {
  const [checked, setChecked] = useState<Checked>(null);
  const [round, setRound] = useState(0);
  const key = JSON.stringify(engine);
  useEffect(() => {
    let current = true;
    const settle = (next: Checked) => current && setChecked(next);
    const wait = setTimeout(() => {
      shell.voiceStatus(JSON.parse(key) as LocalEngine).then((status) => settle({ status }), (error: unknown) => settle({ trouble: troubleOf(error) }));
    }, TYPING_PAUSE_MS);
    return () => {
      current = false;
      clearTimeout(wait);
    };
  }, [key, round]);
  return { checked, checkAgain: () => setRound((last) => last + 1) };
}

const CheckRow = ({ label, name, check }: { label: string; name: string; check: VoiceCheck }) => (
  <Row label={label} note={check.detail}>
    <span className="fact" data-check={name} data-state={check.state}>{check.state === "ready" ? "Ready" : "Missing"}</span>
  </Row>
);

const installedNote = ({ installed }: VoiceStatus) =>
  installed.length > 0 ? `Installed: ${installed.map((size) => SIZE_LABELS[size].split(",")[0]).join(", ")}` : "No model is installed here";

function StatusSection({ engine, size }: { engine: LocalEngine; size: Size | null }) {
  const { checked, checkAgain } = useVoiceStatus(engine);
  const status = checked && "status" in checked ? checked.status : null;
  const checks = status && [status.runtime, status.microphone, ...(status.model ? [status.model] : [])];
  const verdict = !checked ? "Checking" : checks?.every(({ state }) => state === "ready") ? "Ready to dictate" : "Not ready";
  return (
    <Section title="Status">
      <Row label={verdict} note={checked && "trouble" in checked ? checked.trouble : undefined}>
        <button className="pill is-quiet" data-action="check-voice" onClick={checkAgain}>Check again</button>
      </Row>
      {status && (
        <>
          <CheckRow label={engine.runtime === "whisper" ? "whisper.cpp" : "Speech server"} name="runtime" check={status.runtime} />
          {status.model && <CheckRow label="Model" name="model" check={status.model} />}
          <CheckRow label="Microphone" name="microphone" check={status.microphone} />
          {size && (
            <Row label="Models folder" note={installedNote(status)} source={status.folder}>
              {!status.installed.includes(size) && (
                <button
                  className="pill is-quiet" data-action="copy-model-download"
                  onClick={() => void copyText(downloadCommand(size, status.folder), "Copied. Run it in a terminal, then check again.")}
                >
                  Copy download command
                </button>
              )}
            </Row>
          )}
        </>
      )}
    </Section>
  );
}

const TRY_LABELS = { opening: "Opening", listening: "Stop", writing: "Writing" };

function TrySection({ engine }: { engine: LocalEngine }) {
  const [phase, setPhase] = useState<Listening | null>(null);
  const [result, setResult] = useState<{ readonly text: string } | { readonly trouble: string } | null>(null);
  const dictation = useRef<Dictation>(null);
  useEffect(() => () => dictation.current?.cancel(), []);
  const settle = (next: typeof result) => {
    setPhase(null);
    setResult(next);
  };
  const start = () => {
    setResult(null);
    dictation.current = dictate(engine, {
      onPhase: setPhase,
      onText: (text) => settle({ text }),
      onTrouble: (trouble) => settle({ trouble }),
    });
  };
  return (
    <Section title="Test">
      <Row label="Say a sentence" note={phase === "listening" ? "Listening. Stop when you are done." : "The recording stays on this computer and is not kept"}>
        <button
          className="pill is-quiet" data-action="test-voice" disabled={phase === "opening" || phase === "writing"}
          onClick={() => (phase ? dictation.current?.finish() : start())}
        >
          {phase ? TRY_LABELS[phase] : "Record"}
        </button>
      </Row>
      {result && ("text" in result
        ? <p className="voice-heard" role="status">{result.text}</p>
        : <p className="voice-heard is-trouble" role="alert">{result.trouble}</p>)}
    </Section>
  );
}

const BUILTIN_NOTE = build.voice
  ? "Dictate writes a simulated sentence. Point & Chat uses the speech recognition of your browser."
  : "The desktop app has no built-in dictation. Choose Local AI to dictate.";

export function Voice() {
  const voice = useView((v) => v.prefs.voice ?? firstVoice);
  const isLocal = voice.engine === "local";
  const engine = localEngine(voice);
  const size = voice.runtime === "whisper" && voice.model !== "custom" ? voice.model : null;
  return (
    <>
      <Section>
        <PickRow
          label="Engine" name="voiceEngine" note={isLocal ? "Dictate uses an AI model on this computer. No key, no cloud." : BUILTIN_NOTE}
          choices={ENGINE_CHOICES} value={voice.engine} onPick={(value) => change({ engine: value })}
        />
      </Section>
      {isLocal && (
        <Section title="Local AI">
          <PickRow label="Runs with" name="voiceRuntime" choices={RUNTIME_CHOICES} value={voice.runtime} onPick={(value) => change({ runtime: value })} />
          {voice.runtime === "whisper" ? <Whisper model={voice.model} /> : <Server />}
        </Section>
      )}
      {isLocal && !build.localVoice && (
        <Section title="Status">
          <Fact label="Needs the desktop app" value="Not ready" note="A browser page cannot start a local model. Until then, Dictate stays simulated here." />
        </Section>
      )}
      {isLocal && build.localVoice && (
        <>
          <StatusSection engine={engine} size={size} />
          <TrySection engine={engine} />
        </>
      )}
    </>
  );
}
