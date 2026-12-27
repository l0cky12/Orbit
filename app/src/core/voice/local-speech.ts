import { gigabytes, type Hardware } from "./recommend";

export const localSpeed = (speed: number) => Math.max(0.7, Math.min(1.5, speed));

export const PACKS = ["piper", "kitten", "kokoro", "studio", "legacy"] as const;
export type VoicePack = typeof PACKS[number];
export const KITTEN_SPEAKERS = ["Jasper", "Bella", "Bruno", "Luna", "Hugo", "Rosie", "Leo", "Kiki"] as const;
export type KittenSpeaker = typeof KITTEN_SPEAKERS[number];
export const SPEAKERS = ["af_heart", "af_bella", "am_michael", "bf_emma", "bm_george"] as const;
export type Speaker = typeof SPEAKERS[number];

export const speakers: Record<Speaker, string> = {
  af_heart: "Heart · US",
  af_bella: "Bella · US",
  am_michael: "Michael · US",
  bf_emma: "Emma · UK",
  bm_george: "George · UK",
};

export const packs = {
  // Approximate MB including the pinned Linux runtime, in x86-64 and ARM64 order.
  legacy: { name: "Kokoro Legacy", size: [157, 160], installed: [248, 255], description: "Maple · US English. You cannot download this version again." },
  piper: { name: "Piper", size: [77, 80], installed: [114, 121], description: "Kristin · US English. Fast replies on older computers." },
  kitten: { name: "KittenTTS", size: [41, 44], installed: [78, 85], description: "Eight English voices. Smallest download." },
  kokoro: { name: "Kokoro", size: [142, 145], installed: [222, 230], description: "Five US and UK English voices. Uses less memory than Studio." },
  studio: { name: "Kokoro Studio", size: [360, 363], installed: [434, 441], description: "The same five voices at full precision. Best on fast CPUs with 32 GB RAM or more." },
} as const;

export function storageOf(pack: VoicePack, installed: boolean, arch?: string) {
  const mb = ([x64, arm]: readonly [number, number]) => (arch === "x86_64" ? x64 : arch === "aarch64" ? arm : x64 + " to " + arm) + " MB";
  const model = packs[pack];
  return installed ? mb(model.installed) + " on disk." : mb(model.size) + " download · " + mb(model.installed) + " on disk.";
}

export function recommendedPack(hardware: Hardware): VoicePack {
  const { cores, memory, physicalCores } = hardware;
  const gb = gigabytes(memory);
  // Leave room for the recognizer and Ollama. Logical threads are an upper bound.
  const available = physicalCores ?? cores;
  if ((available > 0 && available < 4) || (memory > 0 && gb < 8)) return "piper";
  if ((available > 0 && available < 8) || (memory > 0 && gb < 16)) return "kitten";
  if ((physicalCores ?? cores / 2) >= 8 && gb >= 32) return "studio";
  return "kokoro";
}

export function localSpeech({ voicePack = "kokoro", speaker = "af_heart", kittenSpeaker = "Jasper" }: {
  voicePack?: VoicePack; speaker?: Speaker; kittenSpeaker?: KittenSpeaker;
}) {
  switch (voicePack) {
    case "legacy": return { pack: voicePack, voice: "af_maple" } as const;
    case "piper": return { pack: voicePack, voice: "kristin" } as const;
    case "kitten": return { pack: voicePack, voice: kittenSpeaker } as const;
    default: return { pack: voicePack, voice: speaker } as const;
  }
}
export type LocalSpeech = ReturnType<typeof localSpeech>;

// A short opening like “Sure!” can end well before Kokoro finishes the next sentence.
export function callPhrases(sentences: readonly string[]): readonly string[] {
  const [first, next] = sentences;
  if (!first || !next || first.length > 16 || first.length + next.length > 64) return sentences;
  return [first + " " + next, ...sentences.slice(2)];
}
