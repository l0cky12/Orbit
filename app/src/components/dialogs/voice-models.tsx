import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { isMultilingual, MODELS, modelOf, sizeOf, type VoiceModel } from "../../core/voice/catalog";
import { CLOUD_NAMES, CLOUD_PROVIDERS, cloudNameOf, LANGUAGES, speechEngine, type CloudProvider, type VoiceConfig } from "../../core/voice/config";
import { fit, gigabytes, recommend, type Hardware } from "../../core/voice/recommend";
import { useStore } from "../../lib/store";
import { shell, type SpeechProvider } from "../../native/bridge";
import { openDialog } from "../../ui/overlay-state";
import { params } from "../../ui/params";
import { cancelDownload, changeVoice, downloadAndChoose, downloads, useExisting } from "../../ui/voice";
import { Icon } from "../Icon";
import { Field, SubmitForm, textIn } from "./form";
import { Chip } from "./provider-row";
import { PickButton, PickRow, Row, Section, type Choice } from "./setting-rows";
import { CloudKey } from "./voice-cloud";
import { useAnswer, useVoiceStatus } from "./voice-state";

/** Two looks to compare. One of them stays, so remove this with the other one. */
export const settingsLook: "list" | "pick" = params.voiceSettings === "b" ? "pick" : "list";

const FILTERS = {
  all: { label: "All models", keeps: () => true },
  faster: { label: "Faster", keeps: ({ speed }) => speed === "Fast" },
  accurate: { label: "More accurate", keeps: ({ accuracy }) => accuracy === "High" },
  multilingual: { label: "Multilingual", keeps: isMultilingual },
  downloaded: { label: "Downloaded", keeps: ({ id }, installed) => installed.includes(id) },
} satisfies Readonly<Record<string, { label: string; keeps: (model: VoiceModel, installed: readonly string[]) => boolean }>>;
type Filter = keyof typeof FILTERS;
const FILTER_CHOICES: readonly Choice<Filter>[] = (Object.keys(FILTERS) as Filter[]).map((value) => ({ value, label: FILTERS[value].label }));

const UNKNOWN: Hardware = { cpu: "", cores: 0, memory: 0 };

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
  const use = () => {
    if (!isInstalled) return void downloadAndChoose(model.id);
    changeVoice({ engine: "local", model: model.id });
  };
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

/** A folder or a file is copied from its path, and a speech server is only an address. Both then stand in the list. */
function CustomModel({ voice }: { voice: VoiceConfig }) {
  const [kind, setKind] = useState<"path" | "server">(voice.model === "server" ? "server" : "path");
  const fields = useRef<HTMLDivElement>(null);
  // A dialog gives the focus to its first control, which is the kind and not what the user came to type.
  useEffect(() => fields.current?.querySelector("input")?.focus(), []);
  const submit = async (form: FormData) => {
    const value = (name: string) => textIn(form, name).trim();
    if (kind === "server") return changeVoice({ engine: "local", model: "server", serverUrl: value("serverUrl"), serverModel: value("serverModel") });
    changeVoice({ whisperPath: value("whisperPath") });
    await useExisting(value("path"));
    changeVoice({ engine: "local" });
  };
  return (
    <SubmitForm confirm={kind === "server" ? "Use server" : "Add model"} busyLabel="Adding" troubleClass="voice-trouble" submit={submit}>
      <div className="voice-kinds" role="radiogroup" aria-label="Kind of model">
        {([["path", "File or folder"], ["server", "Speech server"]] as const).map(([value, label]) => (
          <label key={value}><input type="radio" name="kind" value={value} checked={kind === value} onChange={() => setKind(value)} /><span>{label}</span></label>
        ))}
      </div>
      {kind === "path" ? (
        <div className="voice-custom" key="path" ref={fields}>
          <Field label="Path of the model" name="path" defaultValue={voice.modelPath} placeholder="/home/you/models/ggml-base.bin" spellCheck={false} required />
          <p>A whisper.cpp model file, or a folder with one of the models in the list.</p>
          <Field label="whisper-cli program" name="whisperPath" defaultValue={voice.whisperPath} placeholder="Found by itself when empty" spellCheck={false} />
        </div>
      ) : (
        <div className="voice-custom" key="server" ref={fields}>
          <Field label="Address on this computer" name="serverUrl" defaultValue={voice.serverUrl} placeholder="http://127.0.0.1:8080/inference" spellCheck={false} required />
          <p>Any server on this computer that takes OpenAI transcription requests.</p>
          <Field label="Model name" name="serverModel" defaultValue={voice.serverModel} placeholder="Chosen by the server when empty" spellCheck={false} />
        </div>
      )}
    </SubmitForm>
  );
}

const openCustom = (voice: VoiceConfig, title = "Add custom model") =>
  openDialog({ className: "dialog-small dialog-custom-model", title, body: <CustomModel voice={voice} /> });

const isChosen = (voice: VoiceConfig, model: string) => voice.engine === "local" && voice.model === model;

/** What the user added. Each kind has one place in the saved settings. */
const customOf = (voice: VoiceConfig) => [
  ...(voice.modelPath ? [{ id: "file" as const, name: "Your whisper.cpp file", note: voice.modelPath }] : []),
  ...(voice.serverUrl || isChosen(voice, "server") ? [{ id: "server" as const, name: "Your speech server", note: voice.serverUrl || "No address yet" }] : []),
];

function CustomRow({ voice, id, name, note }: { voice: VoiceConfig } & ReturnType<typeof customOf>[number]) {
  const model = voice.model === id ? voice : { ...voice, model: id };
  return (
    <Row label={<>{name}<Chip tone="quiet">Custom</Chip></>} note={note}>
      <button className="pill is-quiet" aria-label={`Edit ${name}`} onClick={() => openCustom(model, `Edit ${name.toLowerCase()}`)}>Edit</button>
      <UseButton id={id} name={name.toLowerCase()} isActive={isChosen(voice, id)} onUse={() => changeVoice({ engine: "local", model: id })} />
    </Row>
  );
}

type Cloud = SpeechProvider & { id: CloudProvider };

function CloudRow({ provider, voice, onChange }: { provider: Cloud; voice: VoiceConfig; onChange: () => void }) {
  const { id, key, model } = provider;
  const name = CLOUD_NAMES[id];
  const ready = key?.configured ?? false;
  const [open, setOpen] = useState(false);
  return (
    <>
      <Row label={<>{name}<Chip tone="quiet">Online</Chip></>} note={`${model}. Sends each recording to ${name}. ${ready ? "Key saved." : "Needs your API key."}`}>
        <button className="pill is-quiet" data-cloud-key={id} aria-expanded={open} aria-label={`${ready ? "Manage" : "Add"} the ${name} key`} onClick={() => setOpen(!open)}>{ready ? "Key" : "Add key"}</button>
        <UseButton id={id} name={name} isActive={voice.engine === id} disabled={!ready && voice.engine !== id} onUse={() => changeVoice({ engine: id })} />
      </Row>
      {open && <CloudKey provider={provider} onChange={onChange} />}
    </>
  );
}

const LANGUAGE_NAMES: Readonly<Record<VoiceConfig["language"], string>> = { en: "English", es: "Spanish", de: "German", fr: "French" };
const LANGUAGE_CHOICES = LANGUAGES.map((value) => ({ value, label: LANGUAGE_NAMES[value] }));
const OWN_NAMES: Readonly<Record<string, string>> = { file: "Your whisper.cpp file", server: "Your speech server" };

/** The model in use and whether it can hear now. It stays above the list, so a search never hides it. */
function InUse({ voice, children, ...status }: { voice: VoiceConfig; children?: ReactNode } & Pick<ReturnType<typeof useVoiceStatus>, "status" | "trouble" | "isChecking">) {
  const isReady = status.status?.engine.state === "ready";
  const cloud = cloudNameOf(voice);
  const name = cloud ?? modelOf(voice.model)?.name ?? OWN_NAMES[voice.model];
  const ready = cloud ? "The first dictation shows whether the key works." : "The microphone button and voice calls use it";
  const missing = name ? status.status?.engine.detail : "Press Use on a model below";
  return (
    <Section>
      {children}
      <Row label={name ?? "No model chosen"} note={status.trouble ?? (isReady ? ready : missing)}>
        <span className="fact" data-check="voice" data-state={status.isChecking ? undefined : isReady ? "ready" : "missing"}>
          {status.isChecking ? "Checking" : isReady ? (cloud ? "Key saved" : "Ready") : "Not ready"}
        </span>
      </Row>
      {isChosen(voice, "canary-180m") && (
        <PickRow
          label="Spoken language" name="voiceLanguage" note="Canary has to know it before it listens" choices={LANGUAGE_CHOICES} value={voice.language}
          onPick={(language) => changeVoice({ language })}
        />
      )}
    </Section>
  );
}

const ENGINE_CHOICES: readonly Choice<VoiceConfig["engine"]>[] = [
  { value: "local", label: "Local" }, ...CLOUD_PROVIDERS.map((value) => ({ value, label: CLOUD_NAMES[value] })),
];
const isCloud = (provider: SpeechProvider): provider is Cloud => CLOUD_PROVIDERS.some((id) => id === provider.id);

export function Models({ voice }: { voice: VoiceConfig }) {
  const { askAgain, ...status } = useVoiceStatus(speechEngine(voice));
  const installed = status.status?.installed ?? [];
  const computer = useAnswer(shell.detectHardware);
  const cloud = useAnswer(shell.speechProviders);
  const [query, setQuery] = useState("");
  const [filter, setFilter] = useState<Filter>("all");
  const downloading = useStore(downloads, ({ running }) => running?.id);
  useEffect(askAgain, [askAgain, downloading]);
  const { askAgain: readKeys } = cloud;
  const keysChanged = useCallback(() => {
    readKeys();
    askAgain();
  }, [readKeys, askAgain]);
  const hardware = computer.value ?? UNKNOWN;
  const recommended = computer.value ? recommend(computer.value, navigator.language) : undefined;
  const words = query.toLowerCase().split(/\s+/);
  const matches = (text: string) => words.every((word) => text.toLowerCase().includes(word));
  const shown = MODELS.filter((model) => model.id === downloading
    || (FILTERS[filter].keeps(model, installed) && matches(`${model.name} ${model.family} ${model.languages} local`)),
  ).toSorted((a, b) => Number(b === recommended) - Number(a === recommended));
  const custom = customOf(voice).filter(({ name, note }) => (filter === "all" || filter === "downloaded") && matches(`${name} ${note} custom local`));
  const inList = settingsLook === "list";
  const online = (cloud.value ?? []).filter(isCloud);
  const clouds = inList && filter === "all" ? online.filter(({ id, model }) => matches(`${CLOUD_NAMES[id]} ${model} online cloud`)) : [];
  const engine = !inList && (
    <PickRow label="Engine" name="voiceEngine" choices={ENGINE_CHOICES} value={voice.engine} onPick={(value) => changeVoice({ engine: value })}
      note={voice.engine === "local" ? "Runs on this computer. Recordings stay here and no key is needed." : `Sends each recording to ${cloudNameOf(voice)}`} />
  );
  const chosenCloud = !inList && online.find(({ id }) => id === voice.engine);
  return (
    <>
      <InUse voice={voice} {...status}>{engine}</InUse>
      {chosenCloud ? <Section title="API key"><CloudKey key={chosenCloud.id} provider={chosenCloud} onChange={keysChanged} /></Section> : (
        <section>
          <div className="memory-search">
            <label className="library-search">
              <Icon name="search" size={16} />
              <input type="search" placeholder="Search models" aria-label="Search models" value={query} onChange={({ target }) => setQuery(target.value)} />
            </label>
            <PickButton label="Show" name="voice-filter" choices={FILTER_CHOICES} value={filter} onPick={setFilter} />
            <button className="pill is-quiet" data-action="add-custom-model" onClick={() => openCustom(voice)}><Icon name="plus" size={13} />Add custom model</button>
          </div>
          <div className="setting-card" role="group" aria-label="Speech recognition models">
            {custom.map((each) => <CustomRow key={each.id} voice={voice} {...each} />)}
            {shown.map((model) => (
              <ModelRow
                key={model.id} model={model} hardware={hardware} isRecommended={model === recommended}
                isInstalled={installed.includes(model.id)} isChosen={isChosen(voice, model.id)}
              />
            ))}
            {clouds.map((provider) => <CloudRow key={provider.id} provider={provider} voice={voice} onChange={keysChanged} />)}
            {!shown.length && !custom.length && !clouds.length && <Row label="No model matches">{null}</Row>}
          </div>
          <p className="voice-hint">{computer.trouble ?? (computer.value ? `This computer: ${describe(computer.value)}` : "Reading the hardware")}</p>
          {cloud.trouble && <p className="voice-trouble" role="alert">{cloud.trouble}</p>}
        </section>
      )}
    </>
  );
}
