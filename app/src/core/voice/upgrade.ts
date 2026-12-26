import { object, text } from "../../lib/parse";

/** The whisper.cpp files that the old page set up in the models folder. */
const OLD_FILES: Readonly<Record<string, string>> = {
  tiny: "ggml-tiny.bin", base: "ggml-base.bin", small: "ggml-small.bin", medium: "ggml-medium.bin",
  "turbo-q5": "ggml-large-v3-turbo-q5_0.bin", turbo: "ggml-large-v3-turbo.bin", "large-q5": "ggml-large-v3-q5_0.bin", large: "ggml-large-v3.bin",
};
const on = (port: number, serverModel = "") => ({ serverUrl: `http://127.0.0.1:${port}/v1/audio/transcriptions`, serverModel });
const OLD_SERVERS: Readonly<Record<string, ReturnType<typeof on>>> = {
  "speaches-turbo": on(8000, "deepdml/faster-whisper-large-v3-turbo-ct2"),
  "speaches-distil": on(8000, "Systran/faster-distil-whisper-large-v3"),
  "speaches-large": on(8000, "Systran/faster-whisper-large-v3"),
  "qwen3-asr": on(8000, "Qwen/Qwen3-ASR-1.7B"),
  "voxtral-mini": on(8000, "mistralai/Voxtral-Mini-3B-2507"),
  "voxtral-small": on(8000, "mistralai/Voxtral-Small-24B-2507"),
  "nemotron-30b": on(8080),
};

const oldChoice = object<{ engine: string; model: string }>({ engine: text, model: text }, {});

/** Settings from 0.2.0 and before named whisper.cpp files and servers by an id. Only those have `sherpaPath`. */
export function upgradeVoice(input: unknown): unknown {
  if (typeof input !== "object" || input === null || !("sherpaPath" in input)) return input;
  const { engine, model } = oldChoice(input);
  if (engine !== "local") return { ...input, model: "" };
  const file = OLD_FILES[model];
  if (file) return { ...input, model: "file", modelPath: file };
  const server = OLD_SERVERS[model];
  return server ? { ...input, model: "server", ...server } : input;
}
