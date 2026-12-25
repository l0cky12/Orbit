import { object, oneOf, text, type Parse } from "../../lib/parse";

const ENGINES = ["builtin", "local"] as const;
const RUNTIMES = ["whisper", "server"] as const;
const SIZES = ["tiny", "base", "small", "medium"] as const;
export type Size = (typeof SIZES)[number];

/** Every field stays when another choice hides it, so going back to a choice finds the old text. */
export interface VoiceConfig {
  readonly engine: (typeof ENGINES)[number];
  readonly runtime: (typeof RUNTIMES)[number];
  readonly model: Size | "custom";
  readonly modelPath: string;
  readonly programPath: string;
  readonly serverUrl: string;
  readonly serverModel: string;
}

export const firstVoice: VoiceConfig = {
  engine: "builtin", runtime: "whisper", model: "base", modelPath: "", programPath: "", serverUrl: "", serverModel: "",
};

export const parseVoice: Parse<VoiceConfig> = object<VoiceConfig>({
  engine: oneOf(ENGINES), runtime: oneOf(RUNTIMES), model: oneOf([...SIZES, "custom"]),
  modelPath: text, programPath: text, serverUrl: text, serverModel: text,
}, {});

/** The engine as src-tauri/src/voice.rs reads it. */
export type LocalEngine =
  | { readonly runtime: "whisper"; readonly program: string; readonly model: { readonly size: Size } | { readonly file: string } }
  | { readonly runtime: "server"; readonly address: string; readonly model: string };

export function localEngine({ runtime, model, modelPath, programPath, serverUrl, serverModel }: VoiceConfig): LocalEngine {
  if (runtime === "server") return { runtime, address: serverUrl.trim(), model: serverModel.trim() };
  return { runtime, program: programPath.trim(), model: model === "custom" ? { file: modelPath.trim() } : { size: model } };
}

const quoted = (path: string) => `'${path.replaceAll("'", `'\\''`)}'`;

/** A download that stops halfway keeps the name `.part`, so it never counts as an installed model. */
export function downloadCommand(size: Size, folder: string) {
  const name = `ggml-${size}.bin`;
  const file = quoted(`${folder}/${name}`);
  return `curl -L --fail --create-dirs -o ${file}.part https://huggingface.co/ggerganov/whisper.cpp/resolve/main/${name} && mv ${file}.part ${file}`;
}
