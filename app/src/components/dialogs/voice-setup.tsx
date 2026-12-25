import { useEffect, useRef, useState } from "react";
import { modelOf } from "../../core/voice/catalog";
import { firstVoice, LANGUAGES, type LocalEngine, type VoiceConfig } from "../../core/voice/config";
import { fit, PRESETS } from "../../core/voice/recommend";
import { modelCommand, programCommand, SERVERS, type Command } from "../../core/voice/setup";
import type { VoiceCheck, VoiceStatus } from "../../native/bridge";
import { dictate, type Dictation, type DictationPhase } from "../../native/dictation";
import { copyText } from "../../ui/actions";
import { useView } from "../../ui/session";
import { Field } from "./form";
import { PickRow, Row, Section } from "./setting-rows";
import { changeVoice, type Computer } from "./voice-state";

interface TextSettingProps {
  label: string;
  name: "modelPath" | "whisperPath" | "sherpaPath" | "serverUrl" | "serverModel";
  placeholder: string;
}
function TextSetting({ label, name, placeholder }: TextSettingProps) {
  const value = useView((v) => (v.prefs.voice ?? firstVoice)[name]);
  return (
    <Field
      label={label} name={name} placeholder={placeholder} spellCheck={false} value={value}
      onChange={({ target }) => changeVoice({ [name]: target.value })}
    />
  );
}

const CommandRow = ({ label, note, command, page }: Command) => (
  <Row label={label} note={note} source={command ?? page}>
    <button
      className="pill is-quiet" data-action="copy-command" aria-label={`Copy: ${label}`}
      onClick={() => void copyText(command ?? page, command ? "Copied. Run it in a terminal, then come back." : "Address copied")}
    >
      Copy
    </button>
  </Row>
);

const CheckRow = ({ label, name, check }: { label: string; name: string; check: VoiceCheck }) => (
  <Row label={label} note={check.detail}>
    <span className="fact" data-check={name} data-state={check.state}>{check.state === "ready" ? "Found" : "Missing"}</span>
  </Row>
);

const LANGUAGE_NAMES: Readonly<Record<VoiceConfig["language"], string>> = { en: "English", es: "Spanish", de: "German", fr: "French" };
const LANGUAGE_CHOICES = LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }));
const CUSTOM_NAMES: Readonly<Record<string, string>> = { file: "your own file", server: "your own server" };

interface SetupProps {
  voice: VoiceConfig;
  status: VoiceStatus | null;
  trouble: string | null;
  isChecking: boolean;
  computer: Computer | null;
  onCheck: () => void;
}
export function Setup({ voice, status, trouble, isChecking, computer, onCheck }: SetupProps) {
  const checkButton = useRef<HTMLButtonElement>(null);
  const shownModel = useRef(voice.model);
  useEffect(() => {
    if (shownModel.current === voice.model) return;
    shownModel.current = voice.model;
    checkButton.current?.focus({ preventScroll: true });
    checkButton.current?.closest("section")?.scrollIntoView();
  }, [voice.model]);
  const found = computer && "hardware" in computer ? computer.hardware : null;
  const hardware = found ?? (computer && PRESETS.laptop.hardware);
  const model = modelOf(voice.model);
  const run = model?.run;
  const runtime = run?.runtime ?? (voice.model === "file" ? "whisper" : "server");
  const server = run?.runtime === "server" ? SERVERS[run.server] : null;
  const checks = status && [status.runtime, status.microphone, ...(status.model ? [status.model] : [])];
  const isReady = !isChecking && checks?.every(({ state }) => state === "ready");
  const ready = runtime === "server" ? "The server answers. Test it below." : "Ready to dictate";
  const verdict = trouble ? "The setup could not be checked" : isChecking ? "Checking" : isReady ? ready : "Not ready";
  const misfit = model && found ? fit(model, found) : null;
  const serverCommands = run?.runtime === "server" && server && status && hardware ? server.commands(run, model!, hardware, status.folder) : [];
  return (
    <Section title={`Set up ${model?.name ?? CUSTOM_NAMES[voice.model]}`}>
      <Row label={verdict} note={trouble ?? (isReady ? undefined : "Follow the steps. Nothing here needs an administrator password.")}>
        <button ref={checkButton} className="pill is-quiet" data-action="check-voice" onClick={onCheck}>Check again</button>
      </Row>
      {misfit && "reason" in misfit && <Row label="This model may not run on this computer" note={misfit.reason}>{null}</Row>}
      {status && (
        <>
          <CheckRow label={`1. ${server?.name ?? { whisper: "whisper.cpp", sherpa: "sherpa-onnx", server: "Speech server" }[runtime]}`} name="runtime" check={status.runtime} />
          {runtime !== "server" && hardware && status.runtime.state === "missing" && (
            <CommandRow {...programCommand(runtime, hardware, status.folder)} />
          )}
          {server && serverCommands.map(([label, command], index) => (
            <CommandRow key={label} label={label} note={index === 0 ? server.needs : ""} command={command} page={server.page} />
          ))}
          {status.model && <CheckRow label="2. Model" name="model" check={status.model} />}
          {run && model && run.runtime !== "server" && status.model?.state === "missing" && (
            <CommandRow {...modelCommand(run, model.downloadMb, status.folder)} />
          )}
          <CheckRow label={`${status.model ? 3 : 2}. Microphone recorder`} name="microphone" check={status.microphone} />
        </>
      )}
      {run?.runtime === "sherpa" && run.kind === "canary" && (
        <PickRow
          label="Spoken language" name="voiceLanguage" note="Canary has to know it before it listens" choices={LANGUAGE_CHOICES} value={voice.language}
          onPick={(language) => changeVoice({ language })}
        />
      )}
      {!server && (
        <div className="voice-fields">
          {voice.model === "file" && <TextSetting label="Model file" name="modelPath" placeholder="/home/you/models/ggml-large-v3-turbo.bin" />}
          {runtime === "whisper" && <TextSetting label="whisper-cli program" name="whisperPath" placeholder="Found by itself when empty" />}
          {runtime === "sherpa" && <TextSetting label="sherpa-onnx-offline program" name="sherpaPath" placeholder="Found by itself when empty" />}
          {runtime === "server" && (
            <>
              <TextSetting label="Address on this computer" name="serverUrl" placeholder="http://127.0.0.1:8080/inference" />
              <TextSetting label="Model name" name="serverModel" placeholder="Chosen by the server when empty" />
            </>
          )}
        </div>
      )}
    </Section>
  );
}

const showResult = (result: HTMLElement | null) => { result?.scrollIntoView({ block: "nearest" }); };
const TEST_LABELS = { opening: "Opening", listening: "Stop", writing: "Writing" };

export function Test({ engine }: { engine: LocalEngine }) {
  const [phase, setPhase] = useState<DictationPhase | null>(null);
  const [result, setResult] = useState<{ readonly text: string } | { readonly trouble: string } | null>(null);
  const dictation = useRef<Dictation>(null);
  useEffect(() => () => dictation.current?.cancel(), []);
  const start = () => {
    setResult(null);
    dictation.current = dictate(engine, {
      onPhase: setPhase,
      onText: (text) => setResult({ text }),
      onTrouble: (trouble) => setResult({ trouble }),
    });
  };
  return (
    <Section title="Test">
      <Row label="Say a sentence" note={phase === "listening" ? "Listening. Stop when you are done." : "The recording stays on this computer and is not kept"}>
        <button
          className="pill is-quiet" data-action="test-voice" disabled={phase === "opening" || phase === "writing"}
          onClick={() => (phase ? dictation.current?.finish() : start())}
        >
          {phase ? TEST_LABELS[phase] : "Record"}
        </button>
      </Row>
      {result && ("text" in result
        ? <p ref={showResult} className="voice-heard" role="status">{result.text}</p>
        : <p ref={showResult} className="voice-heard is-trouble" role="alert">{result.trouble}</p>)}
    </Section>
  );
}
