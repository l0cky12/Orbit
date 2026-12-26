import { modelOf } from "../core/voice/catalog";
import { firstVoice, type VoiceConfig } from "../core/voice/config";
import { createStore } from "../lib/store";
import { shell, troubleOf, type DownloadProgress } from "../native/bridge";
import { cancelActiveRecording } from "../native/dictation";
import { toast } from "./overlay-state";
import { view } from "./session";

export const voiceOf = () => view.get().prefs.voice ?? firstVoice;

/** A recording keeps the engine it started with, so it must not outlive a change between Local and a cloud provider. */
export function changeVoice(next: Partial<VoiceConfig>) {
  const voice = voiceOf();
  if (next.engine && next.engine !== voice.engine) cancelActiveRecording();
  view.set({ prefs: { ...view.get().prefs, voice: { ...voice, ...next } } });
}

interface Downloads {
  readonly running: (DownloadProgress & { readonly id: string; readonly isCancelled: boolean }) | null;
  readonly trouble: { readonly id: string; readonly reason: string } | null;
}

/** Outlives the settings page, so a download goes on after the user closes it. */
export const downloads = createStore<Downloads>({ running: null, trouble: null });

/** Downloads what is missing, then chooses the model, unless the user chose another one than `before` in the meantime. */
export async function downloadAndChoose(id: string, before = voiceOf().model) {
  const model = modelOf(id);
  if (!model || downloads.get().running) return;
  downloads.set({ running: { id, done: 0, total: model.bytes, isCancelled: false }, trouble: null });
  try {
    await shell.downloadModel(id, (progress) => {
      const { running } = downloads.get();
      if (running?.id === id) downloads.set({ running: { ...running, ...progress } });
    });
    if (voiceOf().model === before) changeVoice({ model: id });
    toast(voiceOf().model === id ? `Dictate now uses ${model.name}` : `Downloaded ${model.name}`);
  } catch (error) {
    if (!downloads.get().running?.isCancelled) {
      downloads.set({ trouble: { id, reason: troubleOf(error) } });
      toast(`${model.name} was not downloaded`);
    }
  } finally {
    downloads.set({ running: null });
  }
}

/** Uses a model that is already on this computer. A folder can still miss the program that runs it. */
export async function useExisting(path: string) {
  const before = voiceOf().model;
  const adopted = await shell.adoptModel(path);
  if ("model" in adopted) await downloadAndChoose(adopted.model, before);
  else changeVoice({ modelPath: adopted.file, ...(voiceOf().model === before && { model: "file" }) });
}

export function cancelDownload() {
  const { running } = downloads.get();
  if (!running) return;
  downloads.set({ running: { ...running, isCancelled: true } });
  shell.cancelDownload().catch((error: unknown) => toast(troubleOf(error)));
}
