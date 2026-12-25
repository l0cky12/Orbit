import type { Run, ServerName, VoiceModel } from "./catalog";
import { cardsFor, type Hardware } from "./recommend";

export interface Command {
  readonly label: string;
  readonly note: string;
  /** Null when the user has to follow the page instead. */
  readonly command: string | null;
  readonly page: string;
}

const WHISPER_PAGE = "https://github.com/ggml-org/whisper.cpp";
const HUGGING_FACE = "https://huggingface.co";
const WHISPER_MODELS = `${HUGGING_FACE}/ggerganov/whisper.cpp/resolve/5359861c739e955e79d9a303bcbc70fb988958b1`;
const SHERPA_PAGE = "https://github.com/k2-fsa/sherpa-onnx/releases";
const SHERPA_VERSION = "v2.0.4";
const SHERPA_PROGRAMS: Readonly<Record<string, { name: string; sha256: string }>> = {
  x86_64: {
    name: `sherpa-onnx-${SHERPA_VERSION}-linux-x64-shared`,
    sha256: "941e4d2617bd6cc7a57c0b5db13d1066cecaf1972c500e885bbfd754d441f4d0",
  },
  aarch64: {
    name: `sherpa-onnx-${SHERPA_VERSION}-linux-aarch64-shared-cpu`,
    sha256: "e17a7c8a8871863f7d6ea5521d33b1ac9700dbf5ee131772834fbe17a1eced4e",
  },
};

const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

/** Runs in a subshell, so the terminal of the user stays in its own folder and keeps its Python. */
const inFolder = (folder: string, ...steps: string[]) => `(mkdir -p ${quoted(folder)} && cd ${quoted(folder)} && ${steps.join(" && ")})`;

const checked = (url: string, file: string, sha256: string) => [
  `curl -L --fail -o ${file} ${url}`,
  `echo '${sha256}  ${file}' | sha256sum -c`,
];
/**
 * Until a folder is complete and checked it is called `.part`, so it never counts as installed.
 * An incomplete folder from before is kept beside the new one, because `mv` does not replace a folder that has files.
 */
const filled = (name: string, ...steps: string[]) => [`mkdir -p ${name}.part`, ...steps, `mv -T --backup=numbered ${name}.part ${name}`];

const WHISPER_BUILDS: Readonly<Record<Hardware["acceleration"], { flag: string; needs: string }>> = {
  cuda: { flag: " -DGGML_CUDA=1", needs: ", plus the CUDA toolkit" },
  rocm: { flag: " -DGGML_VULKAN=1", needs: ", plus the Vulkan SDK" },
  vulkan: { flag: " -DGGML_VULKAN=1", needs: ", plus the Vulkan SDK" },
  metal: { flag: "", needs: "" },
  cpu: { flag: "", needs: "" },
};

/** Installs the program in the place where src-tauri/src/voice/programs.rs looks for it. */
export function programCommand(runtime: "whisper" | "sherpa", hardware: Hardware, folder: string): Command {
  if (runtime === "whisper") {
    const { flag, needs } = WHISPER_BUILDS[hardware.acceleration];
    return {
      label: "Build whisper.cpp",
      note: `Takes a few minutes. Needs git, cmake and a C++ compiler${needs}.`,
      command: inFolder(
        folder,
        "([ -d whisper.cpp ] || git clone --depth 1 --branch v1.9.6 https://github.com/ggml-org/whisper.cpp)",
        "cd whisper.cpp",
        `cmake -B build${flag}`,
        "cmake --build build -j 4 --target whisper-cli",
      ),
      page: WHISPER_PAGE,
    };
  }
  const program = hardware.os === "linux" ? SHERPA_PROGRAMS[hardware.arch] : undefined;
  return {
    label: "Install sherpa-onnx",
    note: program ? "About 45 MB. One program runs every model of this kind." : "Download it for your system, then enter where the program is.",
    command: program
      ? inFolder(
          folder,
          ...checked(`${SHERPA_PAGE}/download/${SHERPA_VERSION}/${program.name}.tar.bz2`, "sherpa-onnx.tar.bz2", program.sha256),
          ...filled("sherpa-onnx", "tar -xjf sherpa-onnx.tar.bz2 -C sherpa-onnx.part --strip-components=1"),
          "rm sherpa-onnx.tar.bz2",
        )
      : null,
    page: SHERPA_PAGE,
  };
}

export const megabytes = (size: number) => (size < 1000 ? `${size} MB` : `${(size / 1000).toFixed(1)} GB`);

export function modelCommand(run: Exclude<Run, { runtime: "server" }>, downloadMb: number, folder: string): Command {
  const label = "Download the model";
  const note = `${megabytes(downloadMb)}. Needs the internet once, then it works offline.`;
  if (run.runtime === "sherpa") {
    const page = `${HUGGING_FACE}/${run.repo}`;
    const files = Object.entries(run.files).flatMap(([file, sha256]) => checked(`${page}/resolve/${run.commit}/${file}`, `${run.folder}.part/${file}`, sha256));
    return { label, note, command: inFolder(folder, ...filled(run.folder, ...files)), page: `${page}/tree/${run.commit}` };
  }
  const url = `${WHISPER_MODELS}/${run.file}`;
  return { label, note, command: inFolder(folder, ...checked(url, `${run.file}.part`, run.sha256), `mv ${run.file}.part ${run.file}`), page: url };
}

interface Server {
  readonly name: string;
  readonly address: string;
  readonly page: string;
  readonly needs: string;
  readonly commands: (run: Extract<Run, { runtime: "server" }>, model: VoiceModel, hardware: Hardware, folder: string) => readonly (readonly [label: string, command: string])[];
}

const at = (port: number) => `http://127.0.0.1:${port}/v1/audio/transcriptions`;
const NEMOTRON = "NVIDIA-Nemotron-3.5-Transcribe-30B-A4B";
const NEMOTRON_FILE = `nemotron/${NEMOTRON}-IQ4_NL.gguf`;

/** Every server listens on this computer only. */
export const SERVERS: Readonly<Record<ServerName, Server>> = {
  speaches: {
    name: "Speaches", address: at(8000), page: "https://speaches.ai", needs: "Needs git and uv.",
    commands: ({ model }, _, __, folder) => [
      ["Install Speaches", inFolder(
        folder, "([ -d speaches ] || git clone https://github.com/speaches-ai/speaches.git)", "cd speaches", "uv python install",
        "uv venv", ". .venv/bin/activate", "uv sync",
      )],
      ["Start it and keep it open", inFolder(`${folder}/speaches`, ". .venv/bin/activate", "uvicorn --factory --host 127.0.0.1 speaches.main:create_app")],
      ["Download the model in a second terminal", `SPEACHES_BASE_URL=http://127.0.0.1:8000 uvx speaches-cli model download ${model}`],
    ],
  },
  vllm: {
    name: "vLLM", address: at(8000), page: "https://docs.vllm.ai", needs: "Needs uv, the NVIDIA driver and an RTX 20 series card or newer.",
    commands: ({ model: name, flags }, model, hardware, folder) => {
      const cards = cardsFor(model, hardware) ?? [];
      const serve = [
        "VLLM_NO_USAGE_STATS=1", cards.length > 0 && `CUDA_DEVICE_ORDER=PCI_BUS_ID CUDA_VISIBLE_DEVICES=${cards.join(",")}`,
        `vllm serve ${name} --host 127.0.0.1`, flags, cards.length > 1 && `--tensor-parallel-size ${cards.length}`,
      ];
      return [
        ["Install vLLM", inFolder(folder, "uv venv vllm", ". vllm/bin/activate", `uv pip install "vllm[audio]"`)],
        ["Start it and keep it open", inFolder(folder, ". vllm/bin/activate", serve.filter(Boolean).join(" "))],
      ];
    },
  },
  nemoSpeech: {
    name: "NeMo-Speech.cpp", address: at(8080), page: "https://github.com/NVIDIA/NeMo-Speech.cpp", needs: "Needs uv to download the model.",
    commands: (_, __, ___, folder) => [
      ["Install NeMo-Speech.cpp", "curl -fsSL https://github.com/NVIDIA/NeMo-Speech.cpp/raw/main/scripts/install.sh | sh"],
      ["Download the model", inFolder(
        folder,
        `uvx --from huggingface_hub hf download nvidia/${NEMOTRON}-GGUF ${NEMOTRON}-IQ4_NL.gguf ${NEMOTRON}-Encoder-F16.gguf --local-dir nemotron`,
      )],
      ["Start it and keep it open", inFolder(folder, `nemo-speech serve --asr-model ${NEMOTRON_FILE} --host 127.0.0.1 --port 8080`)],
    ],
  },
  mlxAudio: {
    name: "mlx-audio", address: at(8000), page: "https://github.com/Blaizzy/mlx-audio", needs: "Needs Python 3 on Apple Silicon.",
    commands: (_, __, ___, folder) => [
      ["Install mlx-audio", inFolder(folder, "python3 -m venv mlx-audio", ". mlx-audio/bin/activate", `pip install "mlx-audio[server]"`)],
      ["Start it and keep it open", inFolder(folder, ". mlx-audio/bin/activate", "mlx_audio.server --host 127.0.0.1 --port 8000")],
    ],
  },
  whisperKit: {
    name: "WhisperKit", address: at(50060), page: "https://github.com/argmaxinc/WhisperKit", needs: "Needs Homebrew on Apple Silicon.",
    commands: ({ model }) => [
      ["Install WhisperKit", "brew install whisperkit-cli"],
      ["Start it and keep it open", `whisperkit-cli serve --host 127.0.0.1 --port 50060 --model ${model}`],
    ],
  },
};
