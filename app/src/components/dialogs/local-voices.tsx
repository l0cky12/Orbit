import { useEffect } from "react";
import { KITTEN_SPEAKERS, localSpeech, PACKS, packs, recommendedPack, SPEAKERS, speakers, storageOf, type VoicePack } from "../../core/voice/local-speech";
import { createStore, useStore } from "../../lib/store";
import { shell, troubleOf, type DownloadProgress } from "../../native/bridge";
import { openDialog, toast } from "../../ui/overlay-state";
import { useView, view } from "../../ui/session";
import { stopReading } from "../chat/reading";
import { Chip } from "./provider-row";
import { PickRow, Row, setPref } from "./setting-rows";
import { VoicePreview } from "./voice-preview";
import { useAnswer } from "./voice-state";

type Operation =
  | { pack: VoicePack; kind: "download"; progress: DownloadProgress }
  | { pack: VoicePack; kind: "remove" }
  | { pack: VoicePack; kind: "failed"; reason: string };

// Downloads continue when the dialog closes.
const library = createStore<{ operation: Operation | null }>({ operation: null });
const choices = SPEAKERS.map((value) => ({ value, label: speakers[value] }));
const kittenChoices = KITTEN_SPEAKERS.map((value) => ({ value, label: value }));

function select(pack: VoicePack) {
  stopReading();
  view.set({ prefs: { ...view.get().prefs, speech: "kokoro", voicePack: pack } });
}

async function change(pack: VoicePack, remove: boolean) {
  const { operation } = library.get();
  if (operation && operation.kind !== "failed") return;
  const before = view.get().prefs;
  try {
    if (remove) {
      stopReading();
      library.set({ operation: { pack, kind: "remove" } });
      await shell.removeKokoro(pack);
      const remaining = await installations();
      const prefs = view.get().prefs;
      if (localSpeech(prefs).pack === pack) {
        const replacement = PACKS.find((id) => remaining.has(id));
        if (replacement || pack === "legacy") setPref("voicePack", replacement ?? "kokoro");
      }
    } else {
      const update = (progress: DownloadProgress) => library.set({ operation: { pack, kind: "download", progress } });
      update({ done: 0, total: 0 });
      await shell.installKokoro(pack, update);
      const { prefs, voiceChat } = view.get();
      if (prefs.speech === before.speech && prefs.voicePack === before.voicePack && !voiceChat) select(pack);
      toast(packs[pack].name + " is ready");
    }
    library.set({ operation: null });
  } catch (error) {
    library.set({ operation: { pack, kind: "failed", reason: troubleOf(error) } });
  }
}

async function installations() {
  const states = await Promise.all(PACKS.map((id) => shell.kokoroInstalled(id)));
  return new Set(PACKS.filter((_, index) => states[index]));
}

function PackRow({ pack, recommended, installed, arch }: { pack: VoicePack; recommended: boolean; installed: boolean | undefined; arch: string | undefined }) {
  const model = packs[pack];
  const operation = useStore(library, (state) => state.operation);
  const pending = operation && operation.kind !== "failed";
  const calling = useView((v) => v.voiceChat);
  const selected = useView(({ prefs }) => (prefs.speech ?? "kokoro") === "kokoro" && localSpeech(prefs).pack === pack);
  const here = operation?.pack === pack ? operation : null;
  const progress = here?.kind === "download" ? here.progress : null;
  const percent = progress?.total ? Math.floor(progress.done * 100 / progress.total) : 0;
  const error = here?.kind === "failed" ? here.reason : null;
  const cancelled = error === "The offline voice download was cancelled.";
  if (pack === "legacy" && !installed) return null;
  return (
    <Row label={<>{model.name}{recommended && <Chip tone="good">Recommended for this device</Chip>}</>}
      note={<>{model.description}<br />{storageOf(pack, !!installed, arch)}
        {error && !cancelled && <span className="voice-trouble" role="alert"><br />{error}</span>}</>}>
      {progress ? <>
        <span className="fact" role="progressbar" aria-label={model.name} aria-valuenow={percent}>{percent === 100 ? "Installing…" : percent + "%"}</span>
        <button className="pill is-quiet" aria-label={"Cancel " + model.name} onClick={() => void shell.cancelKokoro(pack).catch((e: unknown) => toast(troubleOf(e)))}>Cancel</button>
      </> : installed ? <>
        <button className="pill is-quiet" aria-label={"Remove " + model.name} disabled={!!pending || calling || (pack === "legacy" && selected)} onClick={() => void change(pack, true)}>Remove</button>
        <button className="pill is-quiet" data-use-pack={pack} aria-label={selected ? model.name + " is in use" : "Use " + model.name} aria-pressed={selected} disabled={!!pending} onClick={() => select(pack)}>{selected ? "In use" : "Use"}</button>
      </> :
        <button className={"pill " + (recommended ? "is-solid" : "is-quiet")} data-download-pack={pack} aria-label={"Download " + model.name}
          disabled={!!pending || installed === undefined} onClick={() => void change(pack, false)}>{error ? "Retry" : "Download"}</button>}
    </Row>
  );
}

export function LocalVoices() {
  const { value: installed, trouble, askAgain } = useAnswer(installations);
  const pending = useStore(library, ({ operation }) => operation?.kind);
  useEffect(() => {
    if (!pending) askAgain();
  }, [askAgain, pending]);
  const { value } = useAnswer(shell.detectHardware);
  const recommended = value && recommendedPack(value);
  const prefs = useView((v) => v.prefs);
  const { pack, voice } = localSpeech(prefs);
  const calling = useView((v) => v.voiceChat);
  if (value?.arch && !["x86_64", "aarch64"].includes(value.arch)) {
    return <Row label="Offline voices are unavailable" note="Downloads support Linux on x86-64 and ARM64. Choose a system voice in Voice settings." />;
  }
  const selected = (prefs.speech ?? "kokoro") === "kokoro" && installed?.has(pack);
  const note = calling ? "Changes apply to the next reply." : "Switch speakers without downloading again.";
  return <>
    {trouble && <Row label="Could not check installed voices" note={trouble}>
      <button className="pill is-quiet" onClick={askAgain}>Retry</button>
    </Row>}
    {PACKS.map((id) => <PackRow key={id} pack={id} recommended={id === recommended} installed={installed?.has(id)} arch={value?.arch} />)}
    {selected && pack === "kitten" && <PickRow label="KittenTTS voice" name="kittenSpeaker" value={voice} choices={kittenChoices} note={note}
      onPick={(speaker) => { stopReading(); setPref("kittenSpeaker", speaker); }} />}
    {selected && (pack === "kokoro" || pack === "studio") && <PickRow label={packs[pack].name + " voice"} name="speaker" value={voice} choices={choices} note={note}
      onPick={(speaker) => { stopReading(); setPref("speaker", speaker); }} />}
    {selected && !calling && pending !== "remove" && <VoicePreview key={pack + voice} speech="kokoro" />}
  </>;
}

export function openLocalVoices(reason?: string) {
  openDialog({
    className: "dialog-local-voices", title: "Offline voices",
    body: <div className="voice-library scrolls">
      <p>{reason ?? "Choose the voice for the next reply. Switching models may take a moment. Downloads use the internet. Playback stays on this computer."}</p>
      <div className="setting-card"><LocalVoices /></div>
    </div>,
  });
}
