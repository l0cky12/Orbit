import { useEffect, useState } from "react";
import { packs, recommendedPack, storageOf, type VoicePack } from "../../core/voice/local-speech";
import type { HostedSpeech } from "../../core/voice/read-aloud";
import { CATALOG, defaultVoice, hostedOf, isSourceReady, packOf, sourceNames, voiceModelOf, VOICE_SOURCES, type VoiceSource } from "../../core/voice/voices";
import { createStore, useStore } from "../../lib/store";
import { isNative, shell, troubleOf, type DownloadProgress } from "../../native/bridge";
import { afterRemoving, botsWith, findVoices, found, keyOfVoice, lookAgainAt, namesOf, playSample, sample, stopSample, useFound, voiceModel } from "../../ui/bot-voices";
import { providers, useProviders } from "../../ui/models";
import { toast } from "../../ui/overlay-state";
import { useView, useWorld, view } from "../../ui/session";
import { stopReading } from "../chat/reading";
import { Switch } from "../Switch";
import { ask } from "./form";
import { KeyForm } from "./provider-keys";
import { Chip } from "./provider-row";
import { PickRow, Row, Section, setPref } from "./setting-rows";
import { settingsLook } from "./voice-models";
import { useAnswer } from "./voice-state";

type Operation =
  | { pack: VoicePack; kind: "download"; progress: DownloadProgress }
  | { pack: VoicePack; kind: "remove" }
  | { pack: VoicePack; kind: "failed"; reason: string };

// Downloads continue when the settings close.
const library = createStore<{ operation: Operation | null }>({ operation: null });
const CANCELLED = "The offline voice download was cancelled.";

const rates: Readonly<Record<HostedSpeech, string>> = {
  xai: "$15 per million characters",
  gemini: "$0.50 per million input tokens and $9 per million audio tokens through Dec 31, 2026",
  elevenlabs: "About $0.04 per thousand characters on Flash",
  deepgram: "About $0.03 per thousand characters on Aura-2",
};

async function work(pack: VoicePack, act: () => Promise<void>) {
  const { operation } = library.get();
  if (operation && operation.kind !== "failed") return;
  try {
    await act();
    library.set({ operation: null });
  } catch (error) {
    library.set({ operation: { pack, kind: "failed", reason: troubleOf(error) } });
  }
}

const download = (pack: VoicePack) => work(pack, async () => {
  const update = (progress: DownloadProgress) => library.set({ operation: { pack, kind: "download", progress } });
  update({ done: 0, total: 0 });
  await shell.installKokoro(pack, update);
  await lookAgainAt(pack);
  // The first voice model that works is the one in use. After that only the user changes it.
  if (isSourceReady(voiceModel(), found.get()) === false) setPref("voiceModel", pack);
  toast(`${packs[pack].name} is ready`);
});

const remove = (pack: VoicePack) => work(pack, async () => {
  stopReading();
  stopSample();
  library.set({ operation: { pack, kind: "remove" } });
  await shell.removeKokoro(pack);
  await afterRemoving(pack);
});

function askToRemove(pack: VoicePack) {
  const users = botsWith(({ source }) => source === pack);
  if (!users.length) return void remove(pack);
  ask({
    title: `Remove ${packs[pack].name}?`, danger: true, confirm: "Remove",
    text: `${namesOf(users)} ${users.length === 1 ? "speaks" : "speak"} with it. You will have to choose another voice for ${users.length === 1 ? "this Bot" : "each of them"}.`,
    onSubmit: () => void remove(pack),
  });
}

function Actions({ source, ready }: { source: VoiceSource; ready: boolean | null }) {
  const operation = useStore(library, (state) => state.operation);
  const calling = useView((v) => v.voiceChat);
  const pack = packOf(source);
  if (!pack) return null;
  const { name } = packs[pack];
  const busy = operation !== null && operation.kind !== "failed";
  if (operation?.pack === pack && operation.kind === "download") {
    const { done, total } = operation.progress;
    const percent = total ? Math.floor((done * 100) / total) : 0;
    return (
      <>
        <span className="fact" role="progressbar" aria-label={name} aria-valuemin={0} aria-valuemax={100} aria-valuenow={percent}>{percent === 100 ? "Installing…" : `${percent}%`}</span>
        <button className="pill is-quiet" aria-label={`Cancel ${name}`} onClick={() => void shell.cancelKokoro(pack).catch((error: unknown) => toast(troubleOf(error)))}>Cancel</button>
      </>
    );
  }
  if (ready) return <button className="pill is-quiet" aria-label={`Remove ${name}`} disabled={busy || calling} onClick={() => askToRemove(pack)}>Remove</button>;
  return (
    <button className="pill is-quiet" data-download-pack={pack} aria-label={`Download ${name}`} disabled={busy || ready === null} onClick={() => void download(pack)}>
      {operation?.pack === pack && operation.kind === "failed" ? "Retry" : "Download"}
    </button>
  );
}

function VoiceKey({ provider }: { provider: HostedSpeech }) {
  const { overview } = useProviders();
  const speech = useAnswer(shell.speechProviders);
  const isChat = provider === "gemini" || provider === "xai";
  useEffect(() => { if (isChat) void providers.load(); }, [isChat]);
  const status = isChat ? overview?.api?.find((item) => item.provider === provider)?.key : speech.value?.find(({ id }) => id === provider)?.key;
  if (!status) return <Row label="API key" note={speech.trouble ?? "Checking the saved key…"}>{null}</Row>;
  return (
    <KeyForm
      brand={{ id: provider, name: sourceNames[provider] }} status={status} problem={null} hint="The voices show up in each Bot's side panel once a key is saved."
      onSave={async (secret) => {
        if (isChat) await providers.saveKey(provider, secret);
        else await shell.saveSpeechKey(provider, secret);
        speech.askAgain();
        void lookAgainAt(provider);
      }}
      onDelete={async () => {
        stopReading();
        if (isChat) await providers.deleteKey(provider);
        else await shell.deleteSpeechKey(provider);
        speech.askAgain();
        void afterRemoving(provider);
      }}
    />
  );
}

const count = (source: VoiceSource) => `${CATALOG[source].length} voice${CATALOG[source].length === 1 ? "" : "s"}`;

function noteOf(source: VoiceSource, ready: boolean | null, arch: string | undefined): string {
  const hosted = hostedOf(source);
  if (hosted) return `${count(source)}. Sends the text of each reply to ${sourceNames[source]}. ${rates[hosted]}.`;
  const pack = packOf(source);
  if (pack) return `${count(source)}. ${packs[pack].description} ${storageOf(pack, !!ready, arch)}`;
  return ready === false ? "This computer has no system voice." : "The voice that this computer already has. No key and no download.";
}

function ModelRow({ source, recommended, arch }: { source: VoiceSource; recommended: boolean; arch: string | undefined }) {
  const state = useFound();
  const ready = isSourceReady(source, state);
  const inUse = useView(({ prefs }) => voiceModelOf(prefs, isNative) === source);
  const operation = useStore(library, (each) => each.operation);
  const [open, setOpen] = useState(false);
  useWorld((world) => world.bots);
  const users = botsWith((voice) => voice.source === source);
  const name = sourceNames[source];
  const hosted = hostedOf(source);
  const trouble = operation?.pack === source && operation.kind === "failed" && operation.reason !== CANCELLED ? operation.reason : null;
  if (source === "legacy" && !ready) return null;
  return (
    <>
      <Row
        label={<>{name}{recommended && <Chip tone="good">Recommended for this device</Chip>}{hosted && <Chip tone="quiet">Online</Chip>}</>}
        note={<>{noteOf(source, ready, arch)}{users.length > 0 && <><br />Used by {namesOf(users)}</>}{trouble && <span className="voice-trouble" role="alert"><br />{trouble}</span>}</>}
      >
        {hosted && (
          <button className="pill is-quiet" data-voice-key={hosted} aria-expanded={open} aria-label={`${ready ? "Manage" : "Add"} the ${name} key`} onClick={() => setOpen(!open)}>
            {ready ? "Key" : "Add key"}
          </button>
        )}
        <Actions source={source} ready={ready} />
        {ready && (
          <button
            className="pill is-quiet" data-use-voices={source} aria-pressed={inUse} aria-label={inUse ? `${name} is in use` : `Use ${name}`}
            onClick={() => setPref("voiceModel", source)}
          >
            {inUse ? "In use" : "Use"}
          </button>
        )}
      </Row>
      {hosted && open && <VoiceKey provider={hosted} />}
    </>
  );
}

function Preview() {
  const source = useView(({ prefs }) => voiceModelOf(prefs, isNative));
  const ready = isSourceReady(source, useFound());
  const calling = useView((v) => v.voiceChat);
  const voice = defaultVoice(source);
  const playing = useStore(sample, (state) => state.playing === keyOfVoice(voice));
  const timing = useStore(sample, (state) => state.timing);
  useEffect(() => stopSample, []);
  if (!ready) return null;
  const slow = timing && timing.seconds > timing.audio && source !== "piper" ? " Try Piper for faster replies." : "";
  const note = playing && !timing ? "Preparing the voice…" : timing && packOf(source) ? `Ready in ${timing.seconds.toFixed(1)} s for ${timing.audio.toFixed(1)} s of speech.${slow}` : `New Bots start with ${voice.name}`;
  return (
    <Row label={`Hear ${voice.name}`} note={note}>
      <button className="pill is-quiet" data-action="preview-voice" disabled={calling} onClick={() => (playing ? stopSample() : playSample(voice, 1))}>{playing ? "Stop" : "Play"}</button>
    </Row>
  );
}

export function ReadAloudSettings() {
  const on = useView(({ prefs }) => prefs.readAloud ?? prefs.speech !== "off");
  const inUse = useView(({ prefs }) => voiceModelOf(prefs, isNative));
  const { value: hardware } = useAnswer(shell.detectHardware);
  useEffect(() => {
    findVoices();
        window.addEventListener("focus", findVoices);
    return () => window.removeEventListener("focus", findVoices);
  }, []);
  const recommended = hardware && recommendedPack(hardware);
  const noPacks = !isNative || (hardware?.arch !== undefined && !["x86_64", "aarch64"].includes(hardware.arch));
  const all = VOICE_SOURCES.filter((source) => (isNative || source === "system") && !(noPacks && packOf(source)));
  const shown = settingsLook === "list" ? all : all.filter((source) => source === inUse);
  return (
    <>
      <Section>
        <Row label="Play button on replies" note={on ? "Play is beside Copy on each reply" : "Replies have no Play button. Calls still work."}>
          <Switch
            large on={on} label="Play button on replies" data={{ "data-toggle": "readAloud" }}
            onToggle={() => {
              stopReading();
              view.set({ prefs: { ...view.get().prefs, readAloud: !on } });
            }}
          />
        </Row>
        {settingsLook === "pick" && (
          <PickRow label="Voice model" name="voiceModel" value={inUse} choices={all.map((value) => ({ value, label: sourceNames[value] }))} onPick={(source) => setPref("voiceModel", source)} />
        )}
        {isNative && <Preview />}
      </Section>
      <Section title="Voice models">
        {shown.map((source) => <ModelRow key={source} source={source} recommended={source === recommended} arch={hardware?.arch} />)}
        {isNative && noPacks && <Row label="Offline voices are unavailable" note="Downloads support Linux on x86-64 and ARM64.">{null}</Row>}
      </Section>
      <p className="voice-hint">The model in use gives new Bots their first voice. Bots that you already have keep theirs. Choose the voice of a Bot in its side panel.</p>
    </>
  );
}
