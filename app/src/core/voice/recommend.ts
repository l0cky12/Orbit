import { ACCURACIES, MODELS, SPEEDS, type Speed, type VoiceModel } from "./catalog";

/** The computer as src-tauri/src/hardware.rs describes it. Memory is in MiB, and a zero was not found. */
export interface Hardware {
  readonly arch?: string;
  readonly offlineVoices?: boolean;
  readonly physicalCores?: number;
  readonly cpu: string;
  readonly cores: number;
  readonly memory: number;
}

/** The runtime uses at most four. */
const CORES_FOR_FULL_SPEED = 4;

/** Rounded, because a computer sold with 16 GB reports slightly less. */
export const gigabytes = (mebibytes: number) => Math.round(mebibytes / 1024);

export type Fit = { readonly speed: Speed } | { readonly reason: string };

export function fit(model: VoiceModel, { cores, memory }: Hardware): Fit {
  const needed = Math.ceil(model.memoryGb * 2);
  if (memory && gigabytes(memory) < needed) return { reason: `Needs a computer with ${needed} GB of memory` };
  const isWeak = cores > 0 && cores < CORES_FOR_FULL_SPEED;
  return { speed: isWeak ? SPEEDS[SPEEDS.indexOf(model.speed) - 1] ?? "Slow" : model.speed };
}

/** The most accurate model that knows the language and is not slow here. Speed settles a draw. */
export function recommend(hardware: Hardware, locale: string): VoiceModel | undefined {
  const language = locale.split("-")[0]!.toLowerCase();
  return MODELS.flatMap((model) => {
    const fits = fit(model, hardware);
    return "speed" in fits && fits.speed !== "Slow" && (model.only?.includes(language) ?? true) ? [{ model, speed: fits.speed }] : [];
  }).toSorted((a, b) =>
    ACCURACIES.indexOf(b.model.accuracy) - ACCURACIES.indexOf(a.model.accuracy) || SPEEDS.indexOf(b.speed) - SPEEDS.indexOf(a.speed),
  )[0]?.model;
}
