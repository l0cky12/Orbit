import type { Voice } from "../types";
import { localSpeech, packs, type KittenSpeaker, type LocalSpeech, type Speaker, type VoicePack } from "./local-speech";
import { firstSpeech, type HostedSpeech, type SpeechProvider } from "./read-aloud";

/** src/voice/voices.ts has the same line for hosted voices, so that it can keep their sound. */
export const SAMPLE_LINE = "Hello, how are you today? How may I help you?";

export const VOICE_SOURCES = ["kokoro", "paradee", "supertonic", "pico", "northern", "kitten", "piper", "legacy", "system", "xai", "gemini", "elevenlabs", "deepgram"] as const;
export type VoiceSource = (typeof VOICE_SOURCES)[number];

export const sourceNames: Readonly<Record<VoiceSource, string>> = {
  paradee: packs.paradee.name, pico: packs.pico.name, northern: packs.northern.name, supertonic: packs.supertonic.name,
  kokoro: "Kokoro", kitten: "KittenTTS", piper: "Piper", legacy: "Kokoro Legacy", system: "This computer",
  xai: "xAI", gemini: "Gemini", elevenlabs: "ElevenLabs", deepgram: "Deepgram",
};

export interface VoiceRef {
  readonly source: VoiceSource;
  /** What the engine or the provider calls the voice. */
  readonly id: string;
  readonly name: string;
}
export interface CatalogVoice extends VoiceRef {
  readonly note: string;
  /** Said only where the voices of one source differ. */
  readonly accent?: string;
}
export type BotVoice = VoiceRef & Pick<Voice, "speed">;

type Entry = readonly [id: string, name: string, note: string, accent?: string];

/**
 * The first voice of each source is its default.
 * The names and ids come from the model packs and the official lists of the providers, read on 2026-12-28.
 * The notes are our own words.
 */
const ENTRIES: Readonly<Record<VoiceSource, readonly Entry[]>> = {
  kokoro: [
    ["af_heart", "Heart", "Bright, lively", "US"], ["af_alloy", "Alloy", "Low, unhurried", "US"], ["af_aoede", "Aoede", "Quick, lively", "US"],
    ["af_bella", "Bella", "Bright, quick", "US"], ["af_jessica", "Jessica", "Light, even", "US"], ["af_kore", "Kore", "Low, brisk", "US"],
    ["af_nicole", "Nicole", "Soft, close", "US"], ["af_nova", "Nova", "Quiet, even", "US"], ["af_river", "River", "Level, light", "US"],
    ["af_sarah", "Sarah", "Bright, even", "US"], ["af_sky", "Sky", "Low, easy", "US"], ["am_adam", "Adam", "Level, firm", "US"],
    ["am_echo", "Echo", "Deep, unhurried", "US"], ["am_eric", "Eric", "Light, steady", "US"], ["am_fenrir", "Fenrir", "Brisk, strong", "US"],
    ["am_liam", "Liam", "Low, varied", "US"], ["am_michael", "Michael", "Low, steady", "US"], ["am_onyx", "Onyx", "Deep, steady", "US"],
    ["am_puck", "Puck", "Quick, light", "US"], ["bf_alice", "Alice", "High, unhurried", "UK"],
    ["bf_emma", "Emma", "Even, clear", "UK"], ["bf_isabella", "Isabella", "Bright, measured", "UK"], ["bf_lily", "Lily", "Light, slow", "UK"],
    ["bm_daniel", "Daniel", "Low, measured", "UK"], ["bm_george", "George", "Calm, slow", "UK"],
    ["bm_lewis", "Lewis", "Deep, measured", "UK"],
  ],
  paradee: [["am_puck", "Puck", "Low, expressive", "US"], ["bm_fable", "Fable", "Measured, clear", "UK"]],
  pico: [["Otis", "Otis", "Low, brisk"]],
  northern: [["northern_english_male", "Northern English Male", "Clear, brisk"]],
  supertonic: [["F1", "F1", "Warm, even"], ["M4", "M4", "Low, conversational"], ["F5", "F5", "Soft, expressive"]],
  kitten: [
    ["Jasper", "Jasper", "Lively, light"], ["Bruno", "Bruno", "Deep, steady"], ["Luna", "Luna", "Bright, slow"],
    ["Hugo", "Hugo", "Quick, strong"], ["Rosie", "Rosie", "Lively, soft"], ["Kiki", "Kiki", "High, lively"],
  ],
  piper: [["kristin", "Kristin", "Clear, quick"]],
  legacy: [["af_maple", "Maple", "US English"]],
  system: [["system", "System voice", "Set by this computer"]],
  xai: [
    ["eve", "Eve", "Bright, energetic"], ["ara", "Ara", "Warm, friendly"], ["leo", "Leo", "Strong, commanding"],
    ["rex", "Rex", "Clear, confident"], ["sal", "Sal", "Smooth, neutral"],
  ],
  gemini: [
    ["Kore", "Kore", "Firm, direct"], ["Zephyr", "Zephyr", "Bright, open"], ["Puck", "Puck", "Upbeat, playful"], ["Charon", "Charon", "Informed, steady"],
    ["Fenrir", "Fenrir", "Excited, quick"], ["Leda", "Leda", "Young, fresh"], ["Orus", "Orus", "Firm, solid"], ["Aoede", "Aoede", "Breezy, light"],
    ["Callirrhoe", "Callirrhoe", "Relaxed, easy"], ["Autonoe", "Autonoe", "Bright, clear"], ["Enceladus", "Enceladus", "Breathy, soft"],
    ["Iapetus", "Iapetus", "Clear, plain"], ["Umbriel", "Umbriel", "Easy, calm"], ["Algieba", "Algieba", "Smooth, warm"], ["Despina", "Despina", "Smooth, light"],
    ["Erinome", "Erinome", "Clear, precise"], ["Algenib", "Algenib", "Gravelly, low"], ["Rasalgethi", "Rasalgethi", "Informed, clear"],
    ["Laomedeia", "Laomedeia", "Upbeat, bright"], ["Achernar", "Achernar", "Soft, gentle"], ["Alnilam", "Alnilam", "Firm, strong"],
    ["Schedar", "Schedar", "Even, balanced"], ["Gacrux", "Gacrux", "Mature, assured"], ["Pulcherrima", "Pulcherrima", "Forward, bold"],
    ["Achird", "Achird", "Friendly, open"], ["Zubenelgenubi", "Zubenelgenubi", "Casual, loose"], ["Vindemiatrix", "Vindemiatrix", "Gentle, kind"],
    ["Sadachbia", "Sadachbia", "Lively, animated"], ["Sadaltager", "Sadaltager", "Knowing, calm"], ["Sulafat", "Sulafat", "Warm, rounded"],
  ],
  elevenlabs: [
    ["JBFqnCBsd6RMkjVDRZzb", "George", "Warm, resonant"], ["CwhRBWXzGAHq8TQ4Fs17", "Roger", "Casual, easygoing"], ["EXAVITQu4vr4xnSDxMaL", "Sarah", "Warm, reassuring"],
    ["FGY2WhTYpPnrIDTdsKH5", "Laura", "Sunny, quirky"], ["IKne3meq5aSn9XLyUdCD", "Charlie", "Confident, lively"], ["N2lVS1w4EtoT3dr4eOWO", "Callum", "Husky, edgy"],
    ["SAz9YHcvj6GT2YYXdXww", "River", "Relaxed, neutral"], ["SOYHLrjzK2X1ezoPC6cr", "Harry", "Rough, fierce"], ["TX3LPaxmHKxFdv7VOQHJ", "Liam", "Energetic, warm"],
    ["Xb7hH8MSUJpSbSDYk0k2", "Alice", "Clear, friendly"], ["XrExE9yKIg1WjnnlVkGX", "Matilda", "Upbeat, polished"], ["bIHbv24MWmeRgasZH58o", "Will", "Laid-back, sunny"],
    ["cgSgspJ2msm6clMCkdW9", "Jessica", "Playful, bright"], ["cjVigY5qzO86Huf0OWal", "Eric", "Smooth, steady"], ["hpp4J3VqNfWAUOO0d1Us", "Bella", "Bright, crisp"],
    ["iP95p4xoKVk53GoZ742B", "Chris", "Natural, down-to-earth"], ["nPczCjzI2devNBz1zQrb", "Brian", "Deep, comforting"], ["onwK4e9ZLuTAKqWW03F9", "Daniel", "Strong, formal"],
    ["pFZP5JQG7iQjIQuC4Bku", "Lily", "Velvety, warm"], ["pNInz6obpgDQGcFmaJgB", "Adam", "Bold, brash"], ["pqHfZKP75CvOlQylNhV4", "Bill", "Wise, comforting"],
  ],
  deepgram: ([
    ["thalia", "Clear, energetic"], ["amalthea", "Cheerful, natural", "PH"], ["andromeda", "Casual, expressive"], ["apollo", "Confident, casual"],
    ["arcas", "Smooth, natural"], ["aries", "Warm, energetic"], ["asteria", "Knowing, clear"], ["athena", "Calm, mature"], ["atlas", "Friendly, keen"],
    ["aurora", "Cheerful, lively"], ["callista", "Clear, polished"], ["cora", "Melodic, caring"], ["cordelia", "Warm, polite"], ["delia", "Breathy, cheerful"],
    ["draco", "Warm, deep", "UK"], ["electra", "Engaging, polished"], ["harmonia", "Calm, caring"], ["helena", "Raspy, friendly"], ["hera", "Smooth, warm"],
    ["hermes", "Expressive, polished"], ["hyperion", "Caring, warm", "AU"], ["iris", "Cheerful, open"], ["janus", "Smooth, southern"], ["juno", "Melodic, breathy"],
    ["jupiter", "Deep, expressive"], ["luna", "Friendly, natural"], ["mars", "Deep, patient"], ["minerva", "Positive, friendly"], ["neptune", "Patient, polite"],
    ["odysseus", "Calm, smooth"], ["ophelia", "Eager, cheerful"], ["orion", "Calm, open"], ["orpheus", "Confident, clear"], ["pandora", "Calm, breathy", "UK"],
    ["phoebe", "Energetic, casual"], ["pluto", "Deep, calm"], ["saturn", "Deep, confident"], ["selene", "Expressive, lively"], ["theia", "Sincere, polite", "AU"],
    ["vesta", "Patient, natural"], ["zeus", "Deep, smooth"],
  ] as const).map(([name, note, accent = "US"]) => [`aura-2-${name}-en`, name.charAt(0).toUpperCase() + name.slice(1), note, accent]),
};

const catalogOf = (source: VoiceSource): readonly CatalogVoice[] =>
  ENTRIES[source].map(([id, name, note, accent]) => ({ source, id, name, note, ...(accent && { accent }) }));
export const CATALOG = Object.fromEntries(VOICE_SOURCES.map((source) => [source, catalogOf(source)])) as Readonly<Record<VoiceSource, readonly CatalogVoice[]>>;

// Match both fields. Other providers also have voices called Puck and George.
const conversationIds: Partial<Record<VoicePack, readonly string[]>> = {
  paradee: ["am_puck", "bm_fable"], supertonic: ["F1", "M4", "F5"], pico: ["Otis"],
  northern: ["northern_english_male"], kokoro: ["bm_george", "bf_emma"],
};

export function isConversationVoice({ source, id }: VoiceRef): boolean {
  const pack = packOf(source);
  return !!pack && !!conversationIds[pack]?.includes(id);
}

export const defaultVoice = (source: VoiceSource): CatalogVoice => CATALOG[source][0]!;
export const sameVoice = (one: VoiceRef, other: VoiceRef) => one.source === other.source && one.id === other.id;

const HOSTED: Readonly<Partial<Record<VoiceSource, HostedSpeech>>> = { xai: "xai", gemini: "gemini", elevenlabs: "elevenlabs", deepgram: "deepgram" };
export const hostedOf = (source: VoiceSource): HostedSpeech | null => HOSTED[source] ?? null;
export const packOf = (source: VoiceSource): VoicePack | null => (source === "system" || hostedOf(source) ? null : (source as VoicePack));
/** Who gets the text of a reply. All the packs count as one, because nothing leaves this computer. */
export const providerOf = (source: VoiceSource): Exclude<SpeechProvider, "off"> => hostedOf(source) ?? (source === "system" ? "system" : "kokoro");
export function speechOf({ source, id }: VoiceRef) {
  const pack = packOf(source);
  return pack ? { pack, voice: id } satisfies LocalSpeech : { voice: id };
}

/** The one voice that every Bot had before each Bot got its own. Skydocked reads it and never changes it again. */
export interface SharedVoice {
  readonly speech?: SpeechProvider;
  readonly voicePack?: VoicePack;
  readonly speaker?: Speaker;
  readonly kittenSpeaker?: KittenSpeaker;
  /** The voice model in use, which new Bots start with. */
  readonly voiceModel?: VoiceSource;
}

function sharedVoice(prefs: SharedVoice, native: boolean): VoiceRef {
  const speech = prefs.speech ?? firstSpeech(native);
  if (speech !== "off" && speech !== "kokoro") return defaultVoice(speech);
  const { pack, voice } = localSpeech(prefs);
  return CATALOG[pack].find(({ id }) => id === voice) ?? defaultVoice(pack);
}

export const voiceModelOf = (prefs: SharedVoice, native: boolean): VoiceSource => prefs.voiceModel ?? sharedVoice(prefs, native).source;

/** A Bot without a voice of its own keeps the shared one. A choice of another voice model does not reach it. */
export function botVoice({ source, id, name, speed }: Voice, prefs: SharedVoice, native: boolean): BotVoice {
  if (source && id) return { source, id, name, speed };
  const { source: from, id: voice, name: called } = sharedVoice(prefs, native);
  return { source: from, id: voice, name: called, speed };
}

export function newBotVoice(prefs: SharedVoice, native: boolean): Voice {
  const { source, id, name } = defaultVoice(voiceModelOf(prefs, native));
  return { source, id, name, speed: 1 };
}

export type Listed = Partial<Readonly<Record<HostedSpeech, readonly Pick<VoiceRef, "id" | "name">[]>>>;

/** What is on this computer and what has a key. Null until Skydocked has looked. */
export interface Found {
  readonly packs: readonly VoicePack[] | null;
  readonly keys: Partial<Readonly<Record<HostedSpeech, boolean>>>;
  readonly system: boolean | null;
  /** The voices that a provider lists for this account. */
  readonly listed: Listed;
}

export function isSourceReady(source: VoiceSource, { packs, keys, system }: Found): boolean | null {
  const hosted = hostedOf(source);
  if (hosted) return keys[hosted] ?? null;
  const pack = packOf(source);
  return pack ? packs && packs.includes(pack) : system;
}

const sameId = (one: string, other: string) => one.toLowerCase() === other.toLowerCase();

export function readyVoices(found: Found): readonly CatalogVoice[] {
  return VOICE_SOURCES.filter((source) => isSourceReady(source, found)).flatMap((source) => {
    const listed = found.listed[hostedOf(source) ?? "gemini"];
    if (!hostedOf(source) || !listed) return CATALOG[source];
    return listed.map(({ id, name }) => {
      const known = CATALOG[source].find((voice) => sameId(voice.id, id));
      return { source, id, name, note: known?.note ?? "", ...(known?.accent && { accent: known.accent }) };
    });
  });
}

/** Why a voice cannot speak now, or null. While Skydocked still looks, there is no reason yet. */
export function troubleWith(voice: VoiceRef, found: Found): string | null {
  const from = sourceNames[voice.source];
  const ready = isSourceReady(voice.source, found);
  if (ready === false) {
    if (hostedOf(voice.source)) return `${voice.name} needs an API key for ${from}.`;
    return voice.source === "system" ? "This computer has no system voice." : `${voice.name} needs ${from}, which is not downloaded.`;
  }
  const listed = found.listed[hostedOf(voice.source) ?? "gemini"];
  if (ready && hostedOf(voice.source) && listed && !listed.some(({ id }) => sameId(id, voice.id))) return `${from} no longer has the voice ${voice.name}.`;
  return null;
}
