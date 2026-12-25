import { useState } from "react";
import { MODELS, type Backend, type VoiceModel } from "../../core/voice/catalog";
import { fit, gigabytes, PLATFORM_NAMES, PRESETS, recommend, type Hardware, type Preset } from "../../core/voice/recommend";
import { megabytes } from "../../core/voice/setup";
import { Fact, PickRow, Row, Section, type Choice } from "./setting-rows";
import { changeVoice, type Computer } from "./voice-state";

const BACKEND_NAMES: Readonly<Record<Backend, string>> = {
  cpu: "CPU", cuda: "CUDA", rocm: "ROCm", vulkan: "Vulkan", metal: "Metal", coreml: "Core ML", mlx: "MLX", onnx: "ONNX",
};
const PRESET_CHOICES = Object.entries(PRESETS).map(([value, { label }]) => ({ value: value as Preset, label }));
const FAMILIES = [...new Set(MODELS.map(({ family }) => family))];
const CUSTOM = [
  { id: "file", name: "My own whisper.cpp file", note: "Any ggml model file on this computer" },
  { id: "server", name: "My own speech server", note: "Any server on this computer that takes OpenAI transcription requests" },
];

const UseButton = ({ id, name, chosen }: { id: string; name: string; chosen: string }) => (
  <button
    className="pill is-quiet" data-use-model={id} aria-label={`Use ${name}`} aria-pressed={id === chosen}
    onClick={() => changeVoice({ model: id })}
  >
    {id === chosen ? "Chosen" : "Use"}
  </button>
);

interface ModelRowProps {
  model: VoiceModel;
  title?: string;
  hardware: Hardware;
  chosen: string;
  isInstalled: boolean;
}
function ModelRow({ model, title, hardware, chosen, isInstalled }: ModelRowProps) {
  const fits = fit(model, hardware);
  const speed = "speed" in fits ? `${fits.speed} on the ${fits.on}` : fits.reason;
  const errors = model.wer ? ` (${model.wer.toFixed(1)}% word errors)` : "";
  const memory = [model.cpu && `${model.memoryGb} GB of memory`, model.vramGb && `${model.vramGb} GB of GPU memory`].filter(Boolean).join(" or ");
  const backends = model.backends.map((backend) => BACKEND_NAMES[backend]).join(", ");
  const platforms = model.platforms.map((platform) => PLATFORM_NAMES[platform]).join(", ");
  return (
    <Row
      label={title ? `${title}: ${model.name}` : model.name}
      note={
        <>
          <span data-fit={"speed" in fits ? "yes" : "no"}>{speed}</span>. {model.accuracy} accuracy{errors}. {model.languages}.{isInstalled && " Installed."}
          <br />
          {megabytes(model.downloadMb)} download. {memory}.
          <br />
          {backends} on {platforms}. {model.licence}.{model.note && ` ${model.note}.`}
        </>
      }
    >
      <UseButton id={model.id} name={model.name} chosen={chosen} />
    </Row>
  );
}

const cards = ({ gpus }: Hardware) => {
  const [first] = gpus;
  if (!first) return "No separate GPU was found";
  const memory = first.memory ? `, ${gigabytes(first.memory)} GB${gpus.length > 1 ? " each" : ""}` : "";
  const isOneKind = gpus.every(({ name }) => name === first.name);
  return isOneKind ? `${gpus.length > 1 ? `${gpus.length}x ` : ""}${first.name}${memory}` : gpus.map(({ name }) => name).join(", ");
};
const RUNS_ON: Readonly<Record<Hardware["acceleration"], string>> = {
  cuda: "CUDA", rocm: "ROCm", vulkan: "Vulkan", metal: "Apple GPU", cpu: "CPU only",
};

const ComputerRow = ({ hardware }: { hardware: Hardware }) => (
  <Fact
    label={hardware.cpu || "Unknown processor"} value={RUNS_ON[hardware.acceleration]}
    note={`${hardware.cores || "Unknown"} cores, ${gigabytes(hardware.memory) || "unknown"} GB of memory. ${cards(hardware)}.`}
  />
);

interface ModelsProps {
  chosen: string;
  /** Null while it is read, and in a browser, which cannot read it. */
  here: Computer | null;
  first: Preset | "here";
  installed: readonly string[];
}
export function Models({ chosen, here, first, installed }: ModelsProps) {
  const [target, setTarget] = useState(first);
  const [isOpen, setIsOpen] = useState(false);
  const found = here && "hardware" in here ? here.hardware : null;
  const hardware = target === "here" ? found : PRESETS[target].hardware;
  const choices: readonly Choice<Preset | "here">[] = first === "here" ? [{ value: "here", label: "This computer" }, ...PRESET_CHOICES] : PRESET_CHOICES;
  const isInstalled = ({ run }: VoiceModel) =>
    (run.runtime === "whisper" && installed.includes(run.file)) || (run.runtime === "sherpa" && installed.includes(run.folder));
  return (
    <>
      <Section title="Hardware">
        <PickRow
          label="Recommend for" name="voiceTarget" choices={choices} value={target} onPick={setTarget}
          note={target === "here" ? "Read on this computer and sent nowhere" : "An example for planning. Dictation always runs on this computer."}
        />
        {hardware
          ? <ComputerRow hardware={hardware} />
          : <Fact label={here ? "The hardware could not be read" : "Reading the hardware"} value="" note={here && "trouble" in here ? `${here.trouble}. Pick a similar computer above.` : undefined} />}
      </Section>
      {hardware && (
        <Section title="Recommended">
          {recommend(hardware, navigator.language).map(({ title, model }) => (
            <ModelRow key={title} title={title} model={model} hardware={hardware} chosen={chosen} isInstalled={isInstalled(model)} />
          ))}
          <Row label="All models" note="Speed and memory are estimates. Word errors come from the Open ASR Leaderboard, November 2026.">
            <button className="pill is-quiet" data-action="all-models" aria-expanded={isOpen} onClick={() => setIsOpen(!isOpen)}>
              {isOpen ? "Hide" : `Show all ${MODELS.length}`}
            </button>
          </Row>
        </Section>
      )}
      {hardware && isOpen && FAMILIES.map((family) => (
        <Section key={family} title={family}>
          {MODELS.filter((model) => model.family === family).map((model) => (
            <ModelRow key={model.id} model={model} hardware={hardware} chosen={chosen} isInstalled={isInstalled(model)} />
          ))}
        </Section>
      ))}
      <Section title="Your own">
        {CUSTOM.map(({ id, name, note }) => (
          <Row key={id} label={name} note={note}><UseButton id={id} name={name} chosen={chosen} /></Row>
        ))}
      </Section>
    </>
  );
}
