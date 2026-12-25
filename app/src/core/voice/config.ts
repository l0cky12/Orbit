import { object, oneOf, text, type Parse } from "../../lib/parse";
import { modelOf, type SherpaKind } from "./catalog";
import { SERVERS } from "./setup";

const ENGINES = ["builtin", "local"] as const;
export const LANGUAGES = ["en", "es", "de", "fr"] as const;

/** Every field stays when another choice hides it, so going back to a choice finds the old text. */
export interface VoiceConfig {
  readonly engine: (typeof ENGINES)[number];
  /** The id of a model in the catalog, "file" for a whisper.cpp file of the user, or "server" for their speech server. */
  readonly model: string;
  readonly modelPath: string;
  readonly whisperPath: string;
  readonly sherpaPath: string;
  readonly serverUrl: string;
  readonly serverModel: string;
  /** Only Canary has to be told. */
  readonly language: (typeof LANGUAGES)[number];
}

export const firstVoice: VoiceConfig = {
  engine: "builtin", model: "base", modelPath: "", whisperPath: "", sherpaPath: "", serverUrl: "", serverModel: "", language: "en",
};

/** A model that left the catalog must not make the saved settings unreadable. */
const knownModel: Parse<string> = (input, path) => {
  const id = text(input, path);
  return id === "file" || id === "server" || modelOf(id) ? id : firstVoice.model;
};

export const parseVoice: Parse<VoiceConfig> = object<VoiceConfig>({
  engine: oneOf(ENGINES), model: knownModel, modelPath: text, whisperPath: text, sherpaPath: text,
  serverUrl: text, serverModel: text, language: oneOf(LANGUAGES),
}, {});

/** The engine as src-tauri/src/voice.rs reads it. */
export type LocalEngine =
  | { readonly runtime: "whisper"; readonly program: string; readonly model: { readonly name: string } | { readonly file: string } }
  | { readonly runtime: "sherpa"; readonly program: string; readonly kind: SherpaKind; readonly folder: string; readonly language: string }
  | { readonly runtime: "server"; readonly address: string; readonly model: string };

export function localEngine(voice: VoiceConfig): LocalEngine {
  const run = modelOf(voice.model)?.run;
  const program = voice.whisperPath.trim();
  if (run?.runtime === "whisper") return { runtime: "whisper", program, model: { name: run.file } };
  if (run?.runtime === "sherpa") {
    const language = run.kind === "canary" ? voice.language : "";
    return { runtime: "sherpa", program: voice.sherpaPath.trim(), kind: run.kind, folder: run.folder, language };
  }
  if (run) return { runtime: "server", address: SERVERS[run.server].address, model: run.model };
  if (voice.model === "file") return { runtime: "whisper", program, model: { file: voice.modelPath.trim() } };
  return { runtime: "server", address: voice.serverUrl.trim(), model: voice.serverModel.trim() };
}
