export type Platform = "linux" | "macos" | "windows" | "ios";
export type Backend = "cpu" | "cuda" | "rocm" | "vulkan" | "metal" | "coreml" | "mlx" | "onnx";
export type Speed = "Fast" | "Medium" | "Slow";
export const ACCURACIES = ["Basic", "Fair", "Good", "High", "Best"] as const;
export type Accuracy = (typeof ACCURACIES)[number];

export type SherpaKind = "moonshine" | "transducer" | "nemo-ctc" | "canary" | "sense-voice" | "whisper";
export type ServerName = "speaches" | "vllm" | "nemoSpeech" | "mlxAudio" | "whisperKit";

export type Run =
  | { readonly runtime: "whisper"; readonly file: string; readonly sha256: string }
  | { readonly runtime: "sherpa"; readonly kind: SherpaKind; readonly folder: string; readonly sha256: string }
  | { readonly runtime: "server"; readonly server: ServerName; readonly model: string; readonly flags?: string };

export interface VoiceModel {
  readonly id: string;
  readonly name: string;
  readonly family: string;
  readonly run: Run;
  readonly downloadMb: number;
  /** An estimate of the memory it takes when it runs on the CPU. */
  readonly memoryGb: number;
  /** An estimate, and null when nothing runs it on a GPU. */
  readonly vramGb: number | null;
  /** How many GPUs can share the model. */
  readonly gpus?: number;
  /** Null when it does not run there. */
  readonly cpu: Speed | null;
  readonly gpu: Speed | null;
  readonly accuracy: Accuracy;
  /** Mean word error rate in percent on the Open ASR Leaderboard of November 2026. Rates of other editions do not compare. */
  readonly wer?: number;
  readonly languages: string;
  /** The languages it knows, when that is not nearly all of them. */
  readonly only?: readonly string[];
  readonly platforms: readonly Platform[];
  readonly backends: readonly Backend[];
  readonly licence: string;
  readonly note?: string;
}

const DESKTOPS = ["linux", "macos", "windows"] as const;
const WITH_PHONES = [...DESKTOPS, "ios"] as const;
const ENGLISH = { languages: "English", only: ["en"] } as const;
const ALL_LANGUAGES = { languages: "99 languages" } as const;
const EUROPEAN = {
  languages: "25 European languages",
  only: "bg hr cs da nl en et fi fr de el hu it lv lt mt pl pt ro sk sl es sv ru uk".split(" "),
};
const VOXTRAL = { languages: "8 languages", only: "en es fr pt hi de nl it".split(" ") };

const ON_CPU = { vramGb: null, gpu: null, backends: ["cpu", "onnx"] } as const;
const WHISPER_CPP = {
  family: "Whisper", ...ALL_LANGUAGES, licence: "MIT", backends: ["cpu", "cuda", "rocm", "vulkan", "metal"],
} as const;
const FASTER_WHISPER = {
  family: "Faster-Whisper", licence: "MIT", platforms: DESKTOPS, backends: ["cpu", "cuda"], gpu: "Fast", cpu: "Slow",
} as const;
const APPLE = { platforms: ["macos"], cpu: null, gpu: "Fast" } as const;
const VLLM = { platforms: ["linux"], backends: ["cuda"], cpu: null } as const;
const MISTRAL_FLAGS = "--tokenizer_mode mistral --config_format mistral --load_format mistral";

/** From the first choice to the last among models of one accuracy, because that order settles a draw. */
export const MODELS: readonly VoiceModel[] = [
  {
    id: "moonshine-tiny", name: "Moonshine Tiny", family: "Moonshine", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "moonshine", folder: "sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27",
      sha256: "9ec31b342d8fa3240c3b81b8f82e1cf7e3ac467c93ca5a999b741d5887164f8d",
    },
    downloadMb: 30, memoryGb: 0.2, cpu: "Fast", accuracy: "Basic", platforms: WITH_PHONES, licence: "MIT",
  },
  {
    id: "moonshine-base", name: "Moonshine Base", family: "Moonshine", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "moonshine", folder: "sherpa-onnx-moonshine-base-en-quantized-2026-02-27",
      sha256: "43232c1d13013d37317163baec3135bd771a186a4356f28c889bab453bb0e891",
    },
    downloadMb: 111, memoryGb: 0.4, cpu: "Fast", accuracy: "Fair", platforms: WITH_PHONES, licence: "MIT",
  },
  {
    id: "parakeet-mlx", name: "Parakeet v3 on MLX", family: "NVIDIA Parakeet", ...EUROPEAN, ...APPLE,
    run: { runtime: "server", server: "mlxAudio", model: "mlx-community/parakeet-tdt-0.6b-v3" },
    downloadMb: 2500, memoryGb: 3, vramGb: 3, accuracy: "High", wer: 7.04, backends: ["mlx"], licence: "CC BY 4.0",
  },
  {
    id: "parakeet-v3", name: "Parakeet v3", family: "NVIDIA Parakeet", ...EUROPEAN, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "transducer", folder: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8",
      sha256: "daf34ca320386195087cf4a8fe1080b50cc3da2a5648a6a06291f69be5ca18e8",
    },
    downloadMb: 488, memoryGb: 1.5, cpu: "Fast", accuracy: "High", wer: 7.04, platforms: DESKTOPS, licence: "CC BY 4.0",
  },
  {
    id: "parakeet-v2", name: "Parakeet v2", family: "NVIDIA Parakeet", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "transducer", folder: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
      sha256: "a9f4d77966a4e739464084347424dbaf284f905534cf9864b76bdeb684de4bcc",
    },
    downloadMb: 482, memoryGb: 1.5, cpu: "Fast", accuracy: "High", platforms: DESKTOPS, licence: "CC BY 4.0",
  },
  {
    id: "parakeet-110m", name: "Parakeet CTC 110M", family: "NVIDIA Parakeet", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "nemo-ctc", folder: "sherpa-onnx-nemo-parakeet_tdt_ctc_110m-en-36000-int8",
      sha256: "17f945007b52ccd8b7200ffc7c5652e9e8e961dfdf479cefcabd06cf5703630b",
    },
    downloadMb: 104, memoryGb: 0.4, cpu: "Fast", accuracy: "Fair", platforms: WITH_PHONES, licence: "CC BY 4.0",
  },
  {
    id: "canary-180m", name: "Canary 180M Flash", family: "NVIDIA Canary", ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "canary", folder: "sherpa-onnx-nemo-canary-180m-flash-en-es-de-fr-int8",
      sha256: "7a38ed8b13f014ad632b09ff8d22e0c6f1359dd046af9235d281dfae841b9ab9",
    },
    downloadMb: 154, memoryGb: 0.6, cpu: "Fast", accuracy: "Good", languages: "English, Spanish, German, French", only: ["en", "es", "de", "fr"],
    platforms: DESKTOPS, licence: "CC BY 4.0",
  },
  {
    id: "sense-voice", name: "SenseVoice Small", family: "SenseVoice", ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "sense-voice", folder: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09",
      sha256: "7305f7905bfcf77fa0b39388a313f3da35c68d971661a65475b56fb2162c8e63",
    },
    downloadMb: 166, memoryGb: 0.6, cpu: "Fast", accuracy: "Good", languages: "Chinese, Cantonese, Japanese, Korean, English", only: ["zh", "yue", "ja", "ko", "en"],
    platforms: DESKTOPS, licence: "FunASR model licence", note: "Writes English in capitals without punctuation",
  },
  {
    id: "distil-small", name: "Distil-Whisper Small", family: "Distil-Whisper", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "whisper", folder: "sherpa-onnx-whisper-distil-small.en",
      sha256: "1483a4ddd62ea2e892a366262740f4dd5e24fc6effecbdf277c5b2d34600f7f1",
    },
    downloadMb: 454, memoryGb: 0.8, cpu: "Medium", accuracy: "Good", platforms: DESKTOPS, licence: "MIT",
  },
  {
    id: "distil-large", name: "Distil-Whisper Large v3.5", family: "Distil-Whisper", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "whisper", folder: "sherpa-onnx-whisper-distil-large-v3.5",
      sha256: "ec874c7346d24ef8063e05430ede616d66d80a410360283099d0bdf659187b1d",
    },
    downloadMb: 529, memoryGb: 2.5, cpu: "Slow", accuracy: "High", platforms: DESKTOPS, licence: "MIT",
  },
  {
    id: "tiny", name: "Whisper Tiny", ...WHISPER_CPP,
    run: { runtime: "whisper", file: "ggml-tiny.bin", sha256: "be07e048e1e599ad46341c8d2a135645097a538221678b7acdd1b1919c6e1b21" },
    downloadMb: 78, memoryGb: 0.3, vramGb: 0.5, cpu: "Fast", gpu: "Fast", accuracy: "Basic", platforms: WITH_PHONES,
  },
  {
    id: "base", name: "Whisper Base", ...WHISPER_CPP,
    run: { runtime: "whisper", file: "ggml-base.bin", sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe" },
    downloadMb: 148, memoryGb: 0.4, vramGb: 0.5, cpu: "Fast", gpu: "Fast", accuracy: "Fair", platforms: WITH_PHONES,
  },
  {
    id: "small", name: "Whisper Small", ...WHISPER_CPP,
    run: { runtime: "whisper", file: "ggml-small.bin", sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b" },
    downloadMb: 488, memoryGb: 0.9, vramGb: 1, cpu: "Medium", gpu: "Fast", accuracy: "Good", platforms: DESKTOPS,
  },
  {
    id: "medium", name: "Whisper Medium", ...WHISPER_CPP,
    run: { runtime: "whisper", file: "ggml-medium.bin", sha256: "6c14d5adee5f86394037b4e4e8b59f1673b6cee10e3cf0b11bbdbee79c156208" },
    downloadMb: 1534, memoryGb: 2.1, vramGb: 2.5, cpu: "Slow", gpu: "Fast", accuracy: "Good", platforms: DESKTOPS,
  },
  {
    id: "turbo-q5", name: "Whisper Large v3 Turbo, compact", ...WHISPER_CPP,
    run: { runtime: "whisper", file: "ggml-large-v3-turbo-q5_0.bin", sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2" },
    downloadMb: 574, memoryGb: 1.2, vramGb: 1.5, cpu: "Slow", gpu: "Fast", accuracy: "High", platforms: DESKTOPS,
  },
  {
    id: "turbo", name: "Whisper Large v3 Turbo", ...WHISPER_CPP,
    run: { runtime: "whisper", file: "ggml-large-v3-turbo.bin", sha256: "1fc70f774d38eb169993ac391eea357ef47c88757ef72ee5943879b7e8e2bc69" },
    downloadMb: 1625, memoryGb: 2.3, vramGb: 2.5, cpu: "Slow", gpu: "Fast", accuracy: "High", platforms: DESKTOPS,
  },
  {
    id: "large-q5", name: "Whisper Large v3, compact", ...WHISPER_CPP,
    run: { runtime: "whisper", file: "ggml-large-v3-q5_0.bin", sha256: "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1" },
    downloadMb: 1081, memoryGb: 1.9, vramGb: 2, cpu: "Slow", gpu: "Medium", accuracy: "High", platforms: DESKTOPS,
  },
  {
    id: "large", name: "Whisper Large v3", ...WHISPER_CPP,
    run: { runtime: "whisper", file: "ggml-large-v3.bin", sha256: "64d182b440b98d5203c4f9bd541544d84c605196c4f7b845dfa11fb23594d1e2" },
    downloadMb: 3095, memoryGb: 3.9, vramGb: 4, cpu: "Slow", gpu: "Medium", accuracy: "High", wer: 8.24, platforms: DESKTOPS,
  },
  {
    id: "turbo-mlx", name: "Whisper Large v3 Turbo on MLX", family: "Whisper", ...ALL_LANGUAGES, ...APPLE,
    run: { runtime: "server", server: "mlxAudio", model: "mlx-community/whisper-large-v3-turbo-asr-fp16" },
    downloadMb: 1610, memoryGb: 2.5, vramGb: 2.5, accuracy: "High", backends: ["mlx"], licence: "MIT",
  },
  {
    id: "turbo-coreml", name: "Whisper Large v3 Turbo on Core ML", family: "Whisper", ...ALL_LANGUAGES, ...APPLE,
    run: { runtime: "server", server: "whisperKit", model: "large-v3-v20240930_626MB" },
    downloadMb: 626, memoryGb: 1.5, vramGb: 1.5, accuracy: "High", backends: ["coreml"], licence: "MIT",
  },
  {
    id: "speaches-turbo", name: "Faster-Whisper Large v3 Turbo", ...FASTER_WHISPER, ...ALL_LANGUAGES,
    run: { runtime: "server", server: "speaches", model: "deepdml/faster-whisper-large-v3-turbo-ct2" },
    downloadMb: 1620, memoryGb: 2.5, vramGb: 3, accuracy: "High",
  },
  {
    id: "speaches-distil", name: "Faster-Whisper Distil Large v3", ...FASTER_WHISPER, ...ENGLISH,
    run: { runtime: "server", server: "speaches", model: "Systran/faster-distil-whisper-large-v3" },
    downloadMb: 1510, memoryGb: 2.5, vramGb: 3, accuracy: "High",
  },
  {
    id: "speaches-large", name: "Faster-Whisper Large v3", ...FASTER_WHISPER, ...ALL_LANGUAGES,
    run: { runtime: "server", server: "speaches", model: "Systran/faster-whisper-large-v3" },
    downloadMb: 3090, memoryGb: 4, vramGb: 5, accuracy: "High", wer: 8.24,
  },
  {
    id: "qwen3-asr", name: "Qwen3-ASR 1.7B", family: "Large speech models", ...VLLM,
    run: { runtime: "server", server: "vllm", model: "Qwen/Qwen3-ASR-1.7B" },
    downloadMb: 4700, memoryGb: 8, vramGb: 8, gpu: "Fast", accuracy: "Best", wer: 6.15, languages: "30 languages",
    only: "zh en yue ar de fr es pt id it ko ru th vi ja tr hi ms nl sv da fi pl cs fil fa el hu mk ro".split(" "), licence: "Apache 2.0",
  },
  {
    id: "voxtral-mini", name: "Voxtral Mini 3B", family: "Large speech models", ...VLLM, ...VOXTRAL,
    run: { runtime: "server", server: "vllm", model: "mistralai/Voxtral-Mini-3B-2507", flags: MISTRAL_FLAGS },
    downloadMb: 9300, memoryGb: 10, vramGb: 10, gpu: "Fast", accuracy: "High", licence: "Apache 2.0",
  },
  {
    id: "nemotron-30b", name: "Nemotron 3.5 Transcribe 30B", family: "Large speech models",
    run: { runtime: "server", server: "nemoSpeech", model: "" },
    downloadMb: 22_100, memoryGb: 24, vramGb: 24, cpu: "Slow", gpu: "Medium", accuracy: "Best", wer: 6.13, languages: "40 languages",
    only: "cs nl en fr de hi it ko pl pt ru sk es bg hr da et fi hu ja lv lt ro sl sv th tr uk ar bn zh el he id mt mr tl ta te vi".split(" "),
    platforms: ["linux", "windows"], backends: ["cpu", "cuda"], licence: "OpenMDW 1.1",
  },
  {
    id: "voxtral-small", name: "Voxtral Small 24B", family: "Large speech models", ...VLLM, ...VOXTRAL,
    run: { runtime: "server", server: "vllm", model: "mistralai/Voxtral-Small-24B-2507", flags: MISTRAL_FLAGS },
    downloadMb: 48_500, memoryGb: 55, vramGb: 55, gpus: 2, gpu: "Medium", accuracy: "Best", licence: "Apache 2.0",
  },
];

export const modelOf = (id: string) => MODELS.find((model) => model.id === id);
