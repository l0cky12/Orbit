import { list, object, oneOf, text, type Parse } from "../../lib/parse";
import { modelOf } from "./catalog";
import type { Microphone } from "./microphones";
import { upgradeVoice } from "./upgrade";

export const CLOUD_PROVIDERS = ["deepgram", "elevenlabs", "openai", "xai"] as const;
export type CloudProvider = (typeof CLOUD_PROVIDERS)[number];
export const CLOUD_NAMES: Readonly<Record<CloudProvider, string>> = {
  deepgram: "Deepgram", elevenlabs: "ElevenLabs", openai: "OpenAI Whisper", xai: "xAI Grok",
};
export const cloudNameOf = (voice: VoiceConfig | undefined) => (voice && voice.engine !== "local" ? CLOUD_NAMES[voice.engine] : null);

export const LANGUAGES = ["en", "es", "de", "fr"] as const;

/** Every field stays when another choice hides it, so going back to a choice finds the old text. */
export interface VoiceConfig {
  readonly engine: "local" | CloudProvider;
  /** The id of a model in the catalog, "file" for a whisper.cpp file of the user, "server" for their speech server, or "" before a choice. */
  readonly model: string;
  readonly modelPath: string;
  readonly whisperPath: string;
  readonly serverUrl: string;
  readonly serverModel: string;
  /** Only Canary has to be told. */
  readonly language: (typeof LANGUAGES)[number];
  /** From the most to the least wanted. Empty until the user moves one. */
  readonly microphones: readonly Microphone[];
}

export const firstVoice: VoiceConfig = {
  engine: "local", model: "", modelPath: "", whisperPath: "", serverUrl: "", serverModel: "", microphones: [],
  language: LANGUAGES.find((language) => language === navigator.language.split("-")[0]) ?? "en",
};

/** An engine or a model that Orbit no longer has must not make the saved settings unreadable. */
const knownEngine: Parse<VoiceConfig["engine"]> = (input) => CLOUD_PROVIDERS.find((provider) => provider === input) ?? "local";
const knownModel: Parse<string> = (input, path) => {
  const id = text(input, path);
  return id === "file" || id === "server" || modelOf(id) ? id : "";
};

const savedMicrophones = list(object<Microphone>({ id: text, name: text }, {}));

const savedVoice = object<VoiceConfig>({
  engine: knownEngine, model: knownModel, modelPath: text, whisperPath: text, serverUrl: text, serverModel: text, language: oneOf(LANGUAGES),
  microphones: (input = [], path) => savedMicrophones(input, path),
}, {});
export const parseVoice: Parse<VoiceConfig> = (input, path) => savedVoice(upgradeVoice(input), path);

/** The engine as src-tauri/src/voice.rs reads it. */
export type SpeechEngine =
  | { readonly runtime: "model"; readonly id: string; readonly language: string }
  | { readonly runtime: "file"; readonly program: string; readonly path: string }
  | { readonly runtime: "server"; readonly address: string; readonly model: string }
  | { readonly runtime: "cloud"; readonly provider: CloudProvider };

export function speechEngine(voice: VoiceConfig): SpeechEngine {
  if (voice.engine !== "local") return { runtime: "cloud", provider: voice.engine };
  if (voice.model === "file") return { runtime: "file", program: voice.whisperPath.trim(), path: voice.modelPath.trim() };
  if (voice.model === "server") return { runtime: "server", address: voice.serverUrl.trim(), model: voice.serverModel.trim() };
  return { runtime: "model", id: voice.model, language: voice.model === "canary-180m" ? voice.language : "" };
}
