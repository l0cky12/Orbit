import { ACCURACIES, MODELS, type Backend, type Platform, type Speed, type VoiceModel } from "./catalog";

type Vendor = "nvidia" | "amd" | "intel";

/** The computer as src-tauri/src/hardware.rs describes it. Memory is in MiB, and `compute` is the CUDA compute capability. */
export interface Hardware {
  readonly os: Platform;
  readonly arch: string;
  readonly cpu: string;
  readonly cores: number;
  readonly memory: number;
  readonly gpus: readonly { readonly name: string; readonly vendor: Vendor; readonly memory: number | null; readonly compute: number | null }[];
  readonly acceleration: "cuda" | "rocm" | "vulkan" | "metal" | "cpu";
}

const nvidia = (name: string, memory: number, compute: number) => ({ name, vendor: "nvidia", memory, compute }) as const;
const rtx5090 = nvidia("NVIDIA GeForce RTX 5090", 32_607, 12);

export const PRESETS = {
  phone: {
    label: "iPhone 12 or similar",
    hardware: { os: "ios", arch: "aarch64", cpu: "Apple A14", cores: 6, memory: 4096, gpus: [], acceleration: "metal" },
  },
  laptop: {
    label: "Laptop, no GPU",
    hardware: { os: "linux", arch: "x86_64", cpu: "Laptop processor", cores: 8, memory: 16_384, gpus: [], acceleration: "cpu" },
  },
  mac: {
    label: "Apple Silicon Mac",
    hardware: { os: "macos", arch: "aarch64", cpu: "Apple M series", cores: 8, memory: 16_384, gpus: [], acceleration: "metal" },
  },
  desktop: {
    label: "24 GB GPU desktop",
    hardware: {
      os: "linux", arch: "x86_64", cpu: "Desktop processor", cores: 16, memory: 65_536,
      gpus: [nvidia("NVIDIA GeForce RTX 4090", 24_564, 8.9)], acceleration: "cuda",
    },
  },
  server: {
    label: "3x RTX 5090 server",
    hardware: {
      os: "linux", arch: "x86_64", cpu: "Server processor", cores: 32, memory: 131_072,
      gpus: [rtx5090, rtx5090, rtx5090], acceleration: "cuda",
    },
  },
} as const satisfies Record<string, { label: string; hardware: Hardware }>;
export type Preset = keyof typeof PRESETS;

/** A browser does not say what the computer has, so this is the nearest preset. */
export function guessPreset(userAgent: string, renderer: string): Preset {
  if (/iPhone|iPad|Android/.test(userAgent)) return "phone";
  return /Macintosh/.test(userAgent) && /Apple (M\d|GPU)/.test(renderer) ? "mac" : "laptop";
}

const GPU_BACKENDS: Readonly<Record<Hardware["acceleration"], readonly Backend[]>> = {
  cuda: ["cuda"],
  rocm: ["rocm", "vulkan"],
  vulkan: ["vulkan"],
  metal: ["metal", "mlx", "coreml"],
  cpu: [],
};
export const PLATFORM_NAMES: Readonly<Record<Platform, string>> = { linux: "Linux", macos: "macOS", windows: "Windows", ios: "iPhone" };

/** Rounded, because a card sold with 24 GB reports slightly less. */
export const gigabytes = (mebibytes: number) => Math.round(mebibytes / 1024);

const CARDS_USED: Readonly<Record<Hardware["acceleration"], Vendor | null>> = { cuda: "nvidia", rocm: "amd", vulkan: "amd", metal: null, cpu: null };

const usableCards = ({ acceleration, gpus }: Hardware) => gpus.filter(({ vendor }) => vendor === CARDS_USED[acceleration]);

/** The positions of the fewest usable cards that hold the model. Null when they are too small, because each card gets an equal part. */
export function cardsFor({ vramGb, compute = 0, gpus: most = 1 }: VoiceModel, hardware: Hardware): readonly number[] | null {
  if (vramGb === null) return null;
  const largestFirst = usableCards(hardware)
    .map((card, position) => ({ position, size: (card.compute ?? 0) >= compute ? gigabytes(card.memory ?? 0) : 0 }))
    .sort((a, b) => b.size - a.size);
  const holds = largestFirst.slice(0, most).findIndex(({ size }, others) => size * (others + 1) >= vramGb);
  return holds < 0 ? null : largestFirst.slice(0, holds + 1).map(({ position }) => position);
}

function fitsGpu(model: VoiceModel, hardware: Hardware) {
  if (hardware.acceleration === "metal") return model.vramGb !== null && (hardware.memory / 1024) * (2 / 3) >= model.vramGb;
  return cardsFor(model, hardware) !== null;
}

export type Fit = { readonly speed: Speed; readonly on: "GPU" | "CPU" } | { readonly reason: string };

export function fit(model: VoiceModel, hardware: Hardware): Fit {
  if (!model.platforms.includes(hardware.os)) {
    return { reason: `Runs on ${model.platforms.map((platform) => PLATFORM_NAMES[platform]).join(", ")}` };
  }
  const reaches = GPU_BACKENDS[hardware.acceleration].some((backend) => model.backends.includes(backend));
  if (model.gpu && reaches && fitsGpu(model, hardware)) {
    return { speed: model.gpu, on: "GPU" };
  }
  if (!model.cpu) {
    const brand = model.backends.includes("cuda") ? "NVIDIA " : "";
    const share = model.gpus ? `, on one card or in equal parts on ${model.gpus}` : "";
    const age = model.compute ? ", RTX 20 series or newer" : "";
    return { reason: `Needs ${model.vramGb} GB of ${brand}GPU memory${share}${age}` };
  }
  const memoryUnknown = hardware.memory === 0;
  if (memoryUnknown || model.memoryGb <= hardware.memory / 1024 / 2) return { speed: model.cpu, on: "CPU" };
  return { reason: `Needs a computer with ${Math.ceil(model.memoryGb * 2)} GB of memory` };
}

export interface Recommendation {
  readonly title: "Best fit" | "Lightest" | "Most accurate";
  readonly model: VoiceModel;
}

const best = (models: readonly VoiceModel[], compare: (a: VoiceModel, b: VoiceModel) => number) => models.toSorted(compare)[0];
const byAccuracy = (a: VoiceModel, b: VoiceModel) => ACCURACIES.indexOf(b.accuracy) - ACCURACIES.indexOf(a.accuracy);
const byErrors = (a: VoiceModel, b: VoiceModel) => (a.wer ?? 100) - (b.wer ?? 100);

/** Leaves out slow models, models that do not know the language, and a pick that repeats an earlier one. */
export function recommend(hardware: Hardware, locale: string): readonly Recommendation[] {
  const language = locale.split("-")[0]!.toLowerCase();
  const usable = MODELS.flatMap((model) => {
    const fits = fit(model, hardware);
    return "speed" in fits && fits.speed !== "Slow" && (model.only?.includes(language) ?? true) ? [{ model, speed: fits.speed }] : [];
  });
  const all = usable.map(({ model }) => model);
  const fast = usable.filter(({ speed }) => speed === "Fast").map(({ model }) => model);
  const picks: [Recommendation["title"], VoiceModel | undefined][] = [
    ["Best fit", best(fast, byAccuracy)],
    ["Lightest", best(fast, (a, b) => a.downloadMb - b.downloadMb)],
    ["Most accurate", best(all, (a, b) => byAccuracy(a, b) || byErrors(a, b))],
  ];
  const seen = new Set<VoiceModel>();
  return picks.flatMap(([title, model]) => {
    if (!model || seen.has(model)) return [];
    seen.add(model);
    return [{ title, model }];
  });
}
