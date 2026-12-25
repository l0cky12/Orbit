export type Platform = "linux" | "macos" | "windows" | "ios";
export type Backend = "cpu" | "cuda" | "rocm" | "vulkan" | "metal" | "coreml" | "mlx" | "onnx";
export type Speed = "Fast" | "Medium" | "Slow";
export const ACCURACIES = ["Basic", "Fair", "Good", "High", "Best"] as const;
export type Accuracy = (typeof ACCURACIES)[number];

export type SherpaKind = "moonshine" | "transducer" | "nemo-ctc" | "canary" | "sense-voice" | "whisper";
export type ServerName = "speaches" | "vllm" | "nemoSpeech" | "mlxAudio" | "whisperKit";

export interface SherpaRun {
  readonly runtime: "sherpa";
  readonly kind: SherpaKind;
  readonly folder: string;
  /** On Hugging Face. The files of a commit never change, unlike those of a GitHub release. */
  readonly repo: string;
  readonly commit: string;
  /** The SHA-256 of each file. */
  readonly files: Readonly<Record<string, string>>;
}

export type Run =
  | { readonly runtime: "whisper"; readonly file: string; readonly sha256: string }
  | SherpaRun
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
  /** The oldest CUDA compute capability that its server supports. */
  readonly compute?: number;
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
const VLLM = { platforms: ["linux"], backends: ["cuda"], cpu: null, compute: 7.5 } as const;
const MISTRAL_FLAGS = "--tokenizer_mode mistral --config_format mistral --load_format mistral";

/** From the first choice to the last among models of one accuracy, because that order settles a draw. */
export const MODELS: readonly VoiceModel[] = [
  {
    id: "moonshine-tiny", name: "Moonshine Tiny", family: "Moonshine", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "moonshine", folder: "sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27",
      repo: "csukuangfj2/sherpa-onnx-moonshine-tiny-en-quantized-2026-02-27", commit: "d1e6c30921780b8508d04b492dfb3ce8a51605d4",
      files: {
        "decoder_model_merged.ort": "cf524c4862d36e9e5ab032eddc73637efd822d70e868ac575cf1a46e1e4708a0",
        "encoder_model.ort": "94e90a4654fc45cdfedb77c4c08e1739f48862998e58fada384b25118134f221",
        "tokens.txt": "2870d843e14c1e187bf1913a521562a63b53933814bd7f2145120468f494a049",
      },
    },
    downloadMb: 44, memoryGb: 0.2, cpu: "Fast", accuracy: "Basic", platforms: WITH_PHONES, licence: "MIT",
  },
  {
    id: "moonshine-base", name: "Moonshine Base", family: "Moonshine", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "moonshine", folder: "sherpa-onnx-moonshine-base-en-quantized-2026-02-27",
      repo: "csukuangfj2/sherpa-onnx-moonshine-base-en-quantized-2026-02-27", commit: "8f4d6c58c03d40bcea40043bb7120a878f2bbef6",
      files: {
        "decoder_model_merged.ort": "d9d7b333af34bc552580576ddcf248a1c6c839e0d3b43b09afb9376ed009899d",
        "encoder_model.ort": "7c66495948d0d08ec1af454cd4b5514862ae6511e94712a60e6d83eaec8dc8cf",
        "tokens.txt": "2870d843e14c1e187bf1913a521562a63b53933814bd7f2145120468f494a049",
      },
    },
    downloadMb: 141, memoryGb: 0.4, cpu: "Fast", accuracy: "Fair", platforms: WITH_PHONES, licence: "MIT",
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
      repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v3-int8", commit: "1b9656b62082e659d631466eedad15e7fa75b2e0",
      files: {
        "decoder.int8.onnx": "0222a86147299d4dee90edf95b6d13827edb42ad8b7c9cf0b2582f030937c0b5",
        "encoder.int8.onnx": "75746d7d8c3c386eb12e4a853f97bc821c577f2635aba078777ed3466c5dfd2f",
        "joiner.int8.onnx": "cbd02f3696e9944970111fb439d9c3fd365a80374565f13f2b9c7007d253fc98",
        "tokens.txt": "d58544679ea4bc6ac563d1f545eb7d474bd6cfa467f0a6e2c1dc1c7d37e3c35d",
      },
    },
    downloadMb: 672, memoryGb: 1.5, cpu: "Fast", accuracy: "High", wer: 7.04, platforms: DESKTOPS, licence: "CC BY 4.0",
  },
  {
    id: "parakeet-v2", name: "Parakeet v2", family: "NVIDIA Parakeet", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "transducer", folder: "sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8",
      repo: "csukuangfj/sherpa-onnx-nemo-parakeet-tdt-0.6b-v2-int8", commit: "c71fb9dd741f3f98f5149db796c59affd29341f3",
      files: {
        "decoder.int8.onnx": "4d097bae3bac5c96018d5293ba39f1b657296102b142affda40378f38b020f41",
        "encoder.int8.onnx": "928beda4b0aeebed5f577a60d7047a798228073fc3d32782ed3e7526f5760353",
        "joiner.int8.onnx": "77a29f3e5ac7d37074e0af465391b80f314015d5b97f0f90c6c7767f1d56f428",
        "tokens.txt": "ec182b70dd42113aff6c5372c75cac58c952443eb22322f57bbd7f53977d497d",
      },
    },
    downloadMb: 661, memoryGb: 1.5, cpu: "Fast", accuracy: "High", platforms: DESKTOPS, licence: "CC BY 4.0",
  },
  {
    id: "parakeet-110m", name: "Parakeet CTC 110M", family: "NVIDIA Parakeet", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "nemo-ctc", folder: "sherpa-onnx-nemo-parakeet_tdt_ctc_110m-en-36000-int8",
      repo: "VocaHQ/sherpa-onnx-nemo-parakeet-tdt-ctc-110m-en-int8", commit: "43869f73831659dd8b0ccee617ee42474b7aa974",
      files: {
        "model.int8.onnx": "9177a9146cf32ee0cc8152276ef95116f312018d316be37ccf57f7efea81fc1a",
        "tokens.txt": "450e56bd2f036fe5b6aa821865838cc5aa9d8b0106134ce9a9ba0664abe6cd10",
      },
    },
    downloadMb: 132, memoryGb: 0.4, cpu: "Fast", accuracy: "Fair", platforms: WITH_PHONES, licence: "CC BY 4.0",
  },
  {
    id: "canary-180m", name: "Canary 180M Flash", family: "NVIDIA Canary", ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "canary", folder: "sherpa-onnx-nemo-canary-180m-flash-en-es-de-fr-int8",
      repo: "csukuangfj/sherpa-onnx-nemo-canary-180m-flash-en-es-de-fr-int8", commit: "9077164e0d3dd1d5353743e89ceaa1d3a770838c",
      files: {
        "decoder.int8.onnx": "e41a2ab9c0c2fe81a1e8ade5a45fb02a74bc4db7d1f91b89a54a25e2cf79cba2",
        "encoder.int8.onnx": "7a75b4e2a5857a6dcc0819503bbe3fad66943db4a3ccf21d3f27c633667d303f",
        "tokens.txt": "2dae6fc7815f9640645e0c765522b278ee0cef49b482d91f6913e334628d3e77",
      },
    },
    downloadMb: 207, memoryGb: 0.6, cpu: "Fast", accuracy: "Good", languages: "English, Spanish, German, French", only: ["en", "es", "de", "fr"],
    platforms: DESKTOPS, licence: "CC BY 4.0",
  },
  {
    id: "sense-voice", name: "SenseVoice Small", family: "SenseVoice", ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "sense-voice", folder: "sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09",
      repo: "csukuangfj/sherpa-onnx-sense-voice-zh-en-ja-ko-yue-int8-2025-09-09", commit: "355f4d4884d8afd08aef04b9007a8556d7b463b2",
      files: {
        "model.int8.onnx": "12ca1a2ae7ecf3e0019ef2822307ee0b5cadc9196569e379b4c4026f8205276d",
        "tokens.txt": "f449eb28dc567533d7fa59be34e2abca8784f771850c78a47fb731a31429a1dc",
      },
    },
    downloadMb: 237, memoryGb: 0.6, cpu: "Fast", accuracy: "Good", languages: "Chinese, Cantonese, Japanese, Korean, English", only: ["zh", "yue", "ja", "ko", "en"],
    platforms: DESKTOPS, licence: "FunASR model licence", note: "Writes English in capitals without punctuation",
  },
  {
    id: "distil-small", name: "Distil-Whisper Small", family: "Distil-Whisper", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "whisper", folder: "sherpa-onnx-whisper-distil-small.en",
      repo: "csukuangfj/sherpa-onnx-whisper-distil-small.en", commit: "0492324bca9e12a6fca0089bb846f2dd723b50d8",
      files: {
        "distil-small.en-decoder.int8.onnx": "3074092bca078786ecda9c9e88449f14e9ebde1d60be4d41de8cacda55e065e0",
        "distil-small.en-encoder.int8.onnx": "397a76d2308c2c1ec91a4ecc12f20fede69bb17be41a1cef050993520328beca",
        "distil-small.en-tokens.txt": "306cd27f03c1a714eca7108e03d66b7dc042abe8c258b44c199a7ed9838dd930",
      },
    },
    downloadMb: 299, memoryGb: 0.8, cpu: "Medium", accuracy: "Good", platforms: DESKTOPS, licence: "MIT",
  },
  {
    id: "distil-large", name: "Distil-Whisper Large v3.5", family: "Distil-Whisper", ...ENGLISH, ...ON_CPU,
    run: {
      runtime: "sherpa", kind: "whisper", folder: "sherpa-onnx-whisper-distil-large-v3.5",
      repo: "csukuangfj/sherpa-onnx-whisper-distil-large-v3.5", commit: "2933155a51e982b9ebd9ca3b7fb80fc78162fa64",
      files: {
        "distil-large-v3.5-decoder.int8.onnx": "7cef98c7b5491ba52a520fd61da957a62e6e64c702c6c8aeac8cdfb146cbdb6a",
        "distil-large-v3.5-encoder.int8.onnx": "c30727100ba2dfbe64f2309a2ec44a5049b005d8a6c0acce49952f635083cbdb",
        "distil-large-v3.5-tokens.txt": "b34b360dbb493e781e479794586d661700670d65564001f23024971d1f2fa126",
      },
    },
    downloadMb: 984, memoryGb: 2.5, cpu: "Slow", accuracy: "High", platforms: DESKTOPS, licence: "MIT",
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
