import downloads from "./downloads.json" with { type: "json" };

export const SPEEDS = ["Slow", "Medium", "Fast"] as const;
export type Speed = (typeof SPEEDS)[number];
export const ACCURACIES = ["Basic", "Fair", "Good", "High"] as const;

interface Facts {
  readonly name: string;
  readonly family: string;
  /** An estimate for a computer with four cores or more. */
  readonly speed: Speed;
  readonly accuracy: (typeof ACCURACIES)[number];
  /** An estimate of the memory it takes. */
  readonly memoryGb: number;
  readonly languages: string;
  /** The languages it knows, when that is not nearly all of them. */
  readonly only?: readonly string[];
  readonly licence: string;
}

type ModelId = keyof typeof downloads.models;

export interface VoiceModel extends Facts {
  readonly id: ModelId;
  readonly bytes: number;
}

const ENGLISH = { languages: "English", only: ["en"] } as const;
const EUROPEAN = {
  languages: "25 European languages",
  only: "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk".split(" "),
};
const MOONSHINE = { family: "Moonshine", ...ENGLISH, speed: "Fast", licence: "MIT" } as const;
const PARAKEET = { family: "NVIDIA Parakeet", speed: "Fast", accuracy: "High", memoryGb: 1.5, licence: "CC BY 4.0" } as const;
const DISTIL = { family: "Distil-Whisper", ...ENGLISH, licence: "MIT" } as const;
const WHISPER = { family: "OpenAI Whisper", languages: "99 languages", licence: "MIT" } as const;

/** Between models that are equally accurate and fast, the first one is recommended. */
const FACTS: Readonly<Record<ModelId, Facts>> = {
  "parakeet-v3": { name: "Parakeet v3", ...PARAKEET, ...EUROPEAN },
  "parakeet-v2": { name: "Parakeet v2", ...PARAKEET, ...ENGLISH },
  "canary-180m": {
    name: "Canary 180M Flash", family: "NVIDIA Canary", speed: "Fast", accuracy: "Good", memoryGb: 0.6,
    languages: "English, Spanish, German and French", only: ["en", "es", "de", "fr"], licence: "CC BY 4.0",
  },
  "moonshine-base": { name: "Moonshine Base", ...MOONSHINE, accuracy: "Fair", memoryGb: 0.4 },
  "moonshine-tiny": { name: "Moonshine Tiny", ...MOONSHINE, accuracy: "Basic", memoryGb: 0.2 },
  turbo: { name: "Whisper Large v3 Turbo", ...WHISPER, speed: "Slow", accuracy: "High", memoryGb: 2.3 },
  small: { name: "Whisper Small", ...WHISPER, speed: "Medium", accuracy: "Good", memoryGb: 0.9 },
  base: { name: "Whisper Base", ...WHISPER, speed: "Fast", accuracy: "Fair", memoryGb: 0.4 },
  "distil-large": { name: "Distil-Whisper Large v3.5", ...DISTIL, speed: "Slow", accuracy: "High", memoryGb: 2.5 },
  "distil-small": { name: "Distil-Whisper Small", ...DISTIL, speed: "Medium", accuracy: "Good", memoryGb: 0.8 },
};

export const MODELS: readonly VoiceModel[] = (Object.keys(FACTS) as ModelId[]).map((id) => ({
  id, ...FACTS[id], bytes: Object.values(downloads.models[id].files).reduce((sum, { bytes }) => sum + bytes, 0),
}));

export const modelOf = (id: string) => MODELS.find((model) => model.id === id);

export const isMultilingual = ({ only }: VoiceModel) => only?.length !== 1;

export const sizeOf = (bytes: number) => (bytes < 999.5e6 ? `${Math.round(bytes / 1e6)} MB` : `${(bytes / 1e9).toFixed(1)} GB`);
