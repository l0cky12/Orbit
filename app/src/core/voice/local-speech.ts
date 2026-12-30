import { gigabytes, type Hardware } from "./recommend";

export const localSpeed = (speed: number) => Math.max(0.7, Math.min(1.5, speed));

export const PACKS = ["piper", "kitten", "kokoro", "paradee", "pico", "northern", "supertonic", "legacy"] as const;
export type VoicePack = typeof PACKS[number];
export const KITTEN_SPEAKERS = ["Jasper", "Bruno", "Luna", "Hugo", "Rosie", "Kiki"] as const;
export type KittenSpeaker = typeof KITTEN_SPEAKERS[number];
export const SPEAKERS = ["af_heart", "af_bella", "am_michael", "bf_emma", "bm_george"] as const;
export type Speaker = typeof SPEAKERS[number];

export const packs = {
  // Approximate MB including the pinned Linux runtime, in x86-64 and ARM64 order.
  paradee: { name: "Paradee 1.3", size: [18, 21], installed: [41, 49], description: "Puck and Fable. US and UK English." },
  pico: { name: "KittenTTS 2 Pico", size: [23, 26], installed: [46, 54], description: "Otis. US English." },
  northern: { name: "Piper Northern English", size: [77, 80], installed: [114, 121], description: "Northern English Male. UK English, medium quality model." },
  supertonic: { name: "Supertonic 3 FP32", size: [497, 499], installed: [432, 441], description: "F1, M4 and F5. Full precision, five steps. Subject to the model’s OpenRAIL-M use restrictions." },
  legacy: { name: "Kokoro Legacy", size: [157, 160], installed: [248, 255], description: "US English. You cannot download this version again." },
  piper: { name: "Piper", size: [77, 80], installed: [114, 121], description: "US English. Fastest on older computers." },
  kitten: { name: "KittenTTS", size: [41, 44], installed: [78, 85], description: "English. Six voices." },
  kokoro: { name: "Kokoro", size: [360, 363], installed: [434, 441], description: "US and UK English. For four or more cores." },
} as const;

export function storageOf(pack: VoicePack, installed: boolean, arch?: string, windows = false) {
  const mb = ([x64, arm]: readonly [number, number]) => (arch === "x86_64" ? x64 : arch === "aarch64" ? arm : x64 + " to " + arm) + " MB";
  const model = packs[pack];
  // Compared with Linux x64, the Windows runtime saves about 2 MB in transit and 9 MB on disk.
  if (windows) {
    const disk = (model.installed[0] - 9) + " MB on disk.";
    return installed ? disk : (model.size[0] - 2) + " MB download · " + disk;
  }
  return installed ? mb(model.installed) + " on disk." : mb(model.size) + " download · " + mb(model.installed) + " on disk.";
}

// Leave room for the recognizer and Ollama when recommending the larger Kokoro pack.
export function recommendedPack({ cores, physicalCores = cores, memory }: Hardware): VoicePack {
  const isWeak = (physicalCores > 0 && physicalCores < 4) || (memory > 0 && gigabytes(memory) < 8);
  return isWeak ? "piper" : "kokoro";
}

export function localSpeech({ voicePack = "kokoro", speaker = "af_heart", kittenSpeaker = "Jasper" }: {
  voicePack?: VoicePack; speaker?: Speaker; kittenSpeaker?: KittenSpeaker;
}) {
  switch (voicePack) {
    case "paradee": return { pack: voicePack, voice: "am_puck" } as const;
    case "pico": return { pack: voicePack, voice: "Otis" } as const;
    case "northern": return { pack: voicePack, voice: "northern_english_male" } as const;
    case "supertonic": return { pack: voicePack, voice: "F1" } as const;
    case "legacy": return { pack: voicePack, voice: "af_maple" } as const;
    case "piper": return { pack: voicePack, voice: "kristin" } as const;
    case "kitten": return { pack: voicePack, voice: kittenSpeaker } as const;
    default: return { pack: voicePack, voice: speaker } as const;
  }
}
export type LocalSpeech = { readonly pack: VoicePack; readonly voice: string };
