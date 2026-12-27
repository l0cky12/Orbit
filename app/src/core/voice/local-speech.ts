import { gigabytes, type Hardware } from "./recommend";

export const localSpeed = (speed: number) => Math.max(0.7, Math.min(1.5, speed));

export const PACKS = ["piper", "kokoro", "studio", "legacy"] as const;
export type VoicePack = typeof PACKS[number];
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
  legacy: { name: "Kokoro Legacy", size: "", installed: "248 to 255 MB", description: "Maple · US English. Download Kokoro for five more voices. You cannot download this version again." },
  piper: { name: "Piper", size: "77 to 80 MB", installed: "114 to 121 MB", description: "Kristin · US English. Lightest option for older CPUs." },
  kokoro: { name: "Kokoro", size: "142 to 145 MB", installed: "222 to 230 MB", description: "Five US and UK English voices. Compact 8-bit model." },
  studio: { name: "Kokoro Studio", size: "360 to 363 MB", installed: "434 to 441 MB", description: "Five US and UK English voices. Full precision for fast CPUs with 32 GB RAM or more." },
};

export function recommendedPack(hardware: Hardware): VoicePack {
  const { cores, memory, physicalCores } = hardware;
  const gb = gigabytes(memory);
  // Leave room for the recognizer and Ollama. Logical threads are an upper bound.
  const available = physicalCores ?? cores;
  if ((available > 0 && available < 4) || (memory > 0 && (gb < 8 || (gb === 8 && available < 8)))) return "piper";
  if ((physicalCores ?? cores / 2) >= 8 && gb >= 32) return "studio";
  return "kokoro";
}

export function localSpeech({ voicePack = "kokoro", speaker = "af_heart" }: { voicePack?: VoicePack; speaker?: Speaker }) {
  if (voicePack === "legacy") return { pack: voicePack, voice: "af_maple" as const };
  return voicePack === "piper" ? { pack: voicePack, voice: "kristin" as const } : { pack: voicePack, voice: speaker };
}
export type LocalSpeech = ReturnType<typeof localSpeech>;

// A short opening like “Sure!” can end well before Kokoro finishes the next sentence.
export function callPhrases(sentences: readonly string[]): readonly string[] {
  const [first, next] = sentences;
  if (!first || !next || first.length > 16 || first.length + next.length > 64) return sentences;
  return [first + " " + next, ...sentences.slice(2)];
}
