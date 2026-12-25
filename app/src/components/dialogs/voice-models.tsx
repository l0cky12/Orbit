import { useState, type FormEvent } from "react";
import { isMultilingual, MODELS, sizeOf, type VoiceModel } from "../../core/voice/catalog";
import type { VoiceConfig } from "../../core/voice/config";
import { fit, gigabytes, recommend, type Hardware } from "../../core/voice/recommend";
import { useStore } from "../../lib/store";
import { shell, troubleOf } from "../../native/bridge";
import { cancelDownload, changeVoice, downloadAndChoose, downloads } from "../../ui/voice";
import { Icon } from "../Icon";
import { Field, textIn } from "./form";
import { Chip } from "./provider-row";
import { PickButton, Row, Section, type Choice } from "./setting-rows";
import { useAnswer } from "./voice-state";

const FILTERS = {
  all: { label: "All models", keeps: () => true },
  faster: { label: "Faster", keeps: ({ speed }) => speed === "Fast" },
  accurate: { label: "More accurate", keeps: ({ accuracy }) => accuracy === "High" },
  multilingual: { label: "Multilingual", keeps: isMultilingual },
  downloaded: { label: "Downloaded", keeps: ({ id }, installed) => installed.includes(id) },
} satisfies Readonly<Record<string, { label: string; keeps: (model: VoiceModel, installed: readonly string[]) => boolean }>>;
type Filter = keyof typeof FILTERS;
const FILTER_CHOICES: readonly Choice<Filter>[] = (Object.keys(FILTERS) as Filter[]).map((value) => ({ value, label: FILTERS[value].label }));

const UNKNOWN: Hardware = { os: "", arch: "", cpu: "", cores: 0, memory: 0 };

const describe = ({ cpu, cores, memory }: Hardware) =>
  [cpu || "Unknown processor", cores && `${cores} cores`, memory && `${gigabytes(memory)} GB of memory`].filter(Boolean).join(", ");

function UseButton({ id, name, isActive, disabled, onUse }: { id: string; name: string; isActive: boolean; disabled?: boolean; onUse: () => void }) {
  return (
    <button
      className="pill is-quiet" data-use-model={id} aria-label={isActive ? `${name} is in use` : `Use ${name}`} aria-pressed={isActive}
      disabled={disabled} onClick={onUse}
    >
      {isActive ? "In use" : "Use"}
    </button>
  );
}

function Downloading() {
  const running = useStore(downloads, (state) => state.running);
  if (!running) return null;
  const percent = Math.min(100, Math.floor((running.done / running.total) * 100));
  return (
    <>
      <div className="meter" role="progressbar" aria-label="Download" aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>
        <i style={{ width: `${percent}%` }} />
      </div>
      <span className="fact">{percent}%</span>
      <button className="pill is-quiet" data-action="cancel-download" disabled={running.isCancelled} onClick={cancelDownload}>Cancel</button>
    </>
  );
}

interface ModelRowProps {
  model: VoiceModel;
  hardware: Hardware;
  isRecommended: boolean;
  isInstalled: boolean;
  isChosen: boolean;
}
function ModelRow({ model, hardware, isRecommended, isInstalled, isChosen }: ModelRowProps) {
  const downloading = useStore(downloads, ({ running }) => running?.id);
  const trouble = useStore(downloads, (state) => (state.trouble?.id === model.id ? state.trouble.reason : null));
  const fits = fit(model, hardware);
  const isFit = "speed" in fits;
  const use = () => (isInstalled ? changeVoice({ model: model.id }) : void downloadAndChoose(model.id));
  return (
    <Row
      label={
        <>
          {model.name}
          {isRecommended && <Chip tone="good">Recommended for this device</Chip>}
          {isFit && fits.speed === "Fast" && <Chip tone="quiet">Faster</Chip>}
          {model.accuracy === "High" && <Chip tone="quiet">More accurate</Chip>}
        </>
      }
      note={
        <>
          {model.languages}. {model.accuracy} accuracy. {isFit ? `${fits.speed} speed` : fits.reason}. {sizeOf(model.bytes)}{isInstalled ? ", downloaded" : ""}.
          {trouble && <span className="voice-trouble" role="alert"><br />{trouble}</span>}
        </>
      }
    >
      {downloading === model.id
        ? <Downloading />
        : <UseButton id={model.id} name={model.name} isActive={isChosen && isInstalled} disabled={!isInstalled && (!isFit || downloading !== undefined)} onUse={use} />}
    </Row>
  );
}

function UseExisting() {
  const [trouble, setTrouble] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const downloading = useStore(downloads, ({ running }) => running !== null);
  const adopt = async (path: string) => {
    setBusy(true);
    setTrouble(null);
    try {
      const adopted = await shell.adoptModel(path);
      if ("model" in adopted) await downloadAndChoose(adopted.model);
      else changeVoice({ model: "file", modelPath: adopted.file });
    } catch (error) {
      setTrouble(troubleOf(error));
    }
    setBusy(false);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault();
    const path = textIn(new FormData(event.currentTarget), "path").trim();
    if (path) void adopt(path);
  };
  return (
    <>
      <Row label="Already downloaded elsewhere?" note="Paste the path of a model folder or of a whisper.cpp model file">{null}</Row>
      <form className="voice-adopt" onSubmit={onSubmit}>
        <input name="path" aria-label="Path of the model" placeholder="/home/you/models/ggml-base.bin" autoComplete="off" spellCheck={false} required />
        <button className="pill is-quiet" data-action="use-existing" disabled={busy || downloading}>Use existing</button>
      </form>
      {trouble && <p className="voice-trouble" role="alert">{trouble}</p>}
    </>
  );
}

interface TextSettingProps {
  voice: VoiceConfig;
  label: string;
  name: "modelPath" | "whisperPath" | "serverUrl" | "serverModel";
  placeholder: string;
}
const TextSetting = ({ voice, label, name, placeholder }: TextSettingProps) => (
  <Field
    label={label} name={name} placeholder={placeholder} spellCheck={false} value={voice[name]}
    onChange={({ target }) => changeVoice({ [name]: target.value })}
  />
);

const OwnModel = ({ voice }: { voice: VoiceConfig }) => (
  <Section title="Your own model">
    <UseExisting />
    {voice.modelPath && (
      <Row label="Your whisper.cpp file" note={voice.modelPath}>
        <UseButton id="file" name="your whisper.cpp file" isActive={voice.model === "file"} onUse={() => changeVoice({ model: "file" })} />
      </Row>
    )}
    {voice.model === "file" && (
      <div className="voice-fields">
        <TextSetting voice={voice} label="whisper-cli program" name="whisperPath" placeholder="Found by itself when empty" />
      </div>
    )}
    <Row label="Your speech server" note="Any server on this computer that takes OpenAI transcription requests">
      <UseButton id="server" name="your speech server" isActive={voice.model === "server"} onUse={() => changeVoice({ model: "server" })} />
    </Row>
    {voice.model === "server" && (
      <div className="voice-fields">
        <TextSetting voice={voice} label="Address on this computer" name="serverUrl" placeholder="http://127.0.0.1:8080/inference" />
        <TextSetting voice={voice} label="Model name" name="serverModel" placeholder="Chosen by the server when empty" />
      </div>
    )}
  </Section>
);

export function Models({ voice, installed }: { voice: VoiceConfig; installed: readonly string[] }) {
  const computer = useAnswer(shell.detectHardware);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const hardware = computer.value ?? UNKNOWN;
  const recommended = computer.value ? recommend(computer.value, navigator.language) : undefined;
  const words = query.toLowerCase().split(/\s+/);
  const shown = MODELS.filter((model) => {
    const text = `${model.name} ${model.family} ${model.languages}`.toLowerCase();
    return FILTERS[filter].keeps(model, installed) && words.every((word) => text.includes(word));
  }).toSorted((a, b) => Number(b === recommended) - Number(a === recommended));
  return (
    <>
      <section>
        <h3>Models</h3>
        <div className="memory-search">
          <label className="library-search">
            <Icon name="search" size={16} />
            <input type="search" placeholder="Search models" aria-label="Search models" value={query} onChange={({ target }) => setQuery(target.value)} />
          </label>
          <PickButton label="Show" name="voice-filter" choices={FILTER_CHOICES} value={filter} onPick={setFilter} />
        </div>
        <div className="setting-card">
          <Row label="This computer" note={computer.trouble ?? (computer.value ? describe(computer.value) : "Reading the hardware")}>{null}</Row>
          {shown.map((model) => (
            <ModelRow
              key={model.id} model={model} hardware={hardware} isRecommended={model === recommended}
              isInstalled={installed.includes(model.id)} isChosen={voice.model === model.id}
            />
          ))}
          {!shown.length && <Row label="No model matches">{null}</Row>}
        </div>
      </section>
      <OwnModel voice={voice} />
    </>
  );
}
