import { useMemo } from "react";
import { PACKS } from "../core/voice/local-speech";
import type { HostedSpeech } from "../core/voice/read-aloud";
import {
  botVoice, hostedOf, newBotVoice, packOf, providerOf, readyVoices, SAMPLE_LINE, sameVoice, sourceNames, speechOf, troubleWith, voiceModelOf,
  type BotVoice, type Found, type VoiceRef, type VoiceSource,
} from "../core/voice/voices";
import type { Bot } from "../core/types";
import { createStore, useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { hasSystemVoice, speak, type Speaking } from "../native/speaking";
import { providers } from "./models";
import { toast } from "./overlay-state";
import { core, useView, view } from "./session";

export const voiceOfBot = (bot: Bot): BotVoice => botVoice(bot.voice, view.get().prefs, isNative);
export function useVoiceOf(bot: Bot): BotVoice {
  const prefs = useView((v) => v.prefs);
  return useMemo(() => botVoice(bot.voice, prefs, isNative), [bot.voice, prefs]);
}
export const voiceForNewBot = () => newBotVoice(view.get().prefs, isNative);
export const voiceModel = () => voiceModelOf(view.get().prefs, isNative);

const NOTHING: Found = { packs: null, keys: {}, system: null, listed: {} };
export const found = createStore<Found>(NOTHING);
export const useFound = () => useStore(found, (state) => state);
export function useReadyVoices() {
  const state = useFound();
  return useMemo(() => readyVoices(state), [state]);
}

const asked: Partial<Record<keyof Found, number>> = {};

/** A look that started before a download ended must not hide the new voices, so only the newest answer counts. */
async function look<K extends keyof Found>(name: K, ask: () => Promise<Found[K]>) {
  const mine = (asked[name] = (asked[name] ?? 0) + 1);
  // What cannot be read stays unknown, so no Bot is told that its voice is gone.
  const answer = await ask().catch(() => undefined);
  if (answer !== undefined && asked[name] === mine) found.set({ [name]: answer });
}

async function readKeys(): Promise<Found["keys"]> {
  const [speech] = await Promise.all([shell.speechProviders(), providers.load()]);
  const configured = (id: string) => speech.find((provider) => provider.id === id)?.key?.configured ?? false;
  const { overview } = providers.get();
  // xAI speaks with the default account of the chat provider. The speech services only know the first key.
  const hasXaiAccount = overview?.accounts?.some(({ provider, id, isDefault }) => provider === "xai" && isDefault && id !== "primary") ?? false;
  const gemini = overview?.api?.find(({ provider }) => provider === "gemini");
  const keys: Partial<Record<HostedSpeech, boolean>> = { xai: configured("xai") || hasXaiAccount, elevenlabs: configured("elevenlabs"), deepgram: configured("deepgram") };
  return { ...keys, ...(gemini && { gemini: gemini.key?.configured ?? false }) };
}

const LIST_AGAIN_MS = 5 * 60_000;
let listedAt = -Infinity;
const lookAtPacks = () => look("packs", async () => {
  if (!isNative) return [];
  const states = await Promise.all(PACKS.map((pack) => shell.kokoroInstalled(pack)));
  return PACKS.filter((_, at) => states[at]);
});
const lookAtKeys = () => look("keys", readKeys);
function lookAtLists() {
  listedAt = performance.now();
  return look("listed", async () => await shell.hostedVoices() ?? {});
}

/** Looks at the packs, the keys and this computer. The voices of an account seldom change, so the services are not asked each time. */
export function findVoices() {
  void lookAtPacks();
  void look("system", hasSystemVoice);
  if (!isNative) return;
  void lookAtKeys();
  if (performance.now() - listedAt > LIST_AGAIN_MS) void lookAtLists();
}

/** Looks again where something changed, and waits for the answer. */
export async function lookAgainAt(source: VoiceSource) {
  if (hostedOf(source)) await Promise.all([lookAtKeys(), lookAtLists()]);
  else await lookAtPacks();
}

/** A system voice can show up at any time, so the attempt to speak is what tells whether there is one. */
export function troubleOfBot(bot: Bot) {
  const voice = voiceOfBot(bot);
  return voice.source === "system" ? null : troubleWith(voice, found.get());
}
export const botsWith = (test: (voice: VoiceRef) => boolean) => core.snapshot().bots.filter((bot) => test(voiceOfBot(bot)));

export function namesOf(bots: readonly Bot[]): string {
  const [first, second, ...rest] = bots.map(({ name }) => name);
  if (!second) return first ?? "";
  return rest.length ? `${first}, ${second} and ${rest.length} more` : `${first} and ${second}`;
}

/** Looks again after a pack or a key went away, and says which Bots that leaves without a voice. */
export async function afterRemoving(source: VoiceSource) {
  await lookAgainAt(source);
  const silent = botsWith((voice) => voice.source === source).filter(troubleOfBot);
  if (silent.length) toast(`${namesOf(silent)} ${silent.length === 1 ? "needs" : "need"} a new voice`);
}

/** A call has the consent of the user for one service. Another one would get their replies without a question. */
export function refusalInCall(bot: Bot, voice: VoiceRef): string | null {
  const { voiceChat } = view.get();
  if (voiceChat?.botId !== bot.id || !isNative) return null;
  if (voiceChat.mode === "offline" && !packOf(voice.source)) return "Offline calls only use downloaded voices";
  if (!hostedOf(voice.source) || providerOf(voice.source) === voiceChat.speech) return null;
  return `End the call before you switch to a voice from ${sourceNames[voice.source]}`;
}

export function giveVoice(bot: Bot, { source, id, name }: VoiceRef) {
  const refusal = refusalInCall(bot, { source, id, name });
  if (refusal) return toast(refusal);
  if (!sameVoice(voiceOfBot(bot), { source, id, name })) core.updateBot({ botId: bot.id, patch: { voice: { source, id, name, speed: bot.voice.speed } } });
}

/** Writes the whole voice, because a Bot from before it had its own only has a speed. */
export const setSpeed = (bot: Bot, speed: number) => core.updateBot({ botId: bot.id, patch: { voice: { ...voiceOfBot(bot), speed } } });

export const keyOfVoice = ({ source, id }: VoiceRef) => `${source}/${id}`;
interface Sample {
  readonly playing: string | null;
  readonly started: boolean;
  /** How long the last voice took to start, against how long it spoke. */
  readonly timing: { readonly seconds: number; readonly audio: number } | null;
}
export const sample = createStore<Sample>({ playing: null, started: false, timing: null });
let speaking: Speaking | null = null;
let turn = 0;

export function stopSample() {
  turn += 1;
  speaking?.stop();
  speaking = null;
  if (sample.get().playing) sample.set({ playing: null, started: false });
}

export function playSample(voice: VoiceRef, speed: number) {
  stopSample();
  const mine = ++turn;
  const isCurrent = () => mine === turn;
  view.set({ reading: null });
  sample.set({ playing: keyOfVoice(voice), started: false, timing: null });
  const speech = speechOf(voice);
  const start = () => { speaking = speak(providerOf(voice.source), [SAMPLE_LINE], speed, {
    onPassage: () => { if (isCurrent()) sample.set({ started: true }); },
    onReady: (seconds, audio) => { if (isCurrent()) sample.set({ timing: { seconds, audio } }); },
    onEnd: () => { if (isCurrent()) stopSample(); },
    onTrouble(trouble) {
      if (!isCurrent()) return;
      stopSample();
      toast(troubleOf(trouble));
      findVoices();
    },
  }, "pack" in speech ? speech : { ...speech, sample: true }); };
  const pack = packOf(voice.source);
  if (!pack) return start();
  // A call loads the model before it connects, so the time of a sample leaves that wait out.
  shell.prepareKokoro(pack).then(() => { if (isCurrent()) start(); }, (error: unknown) => {
    if (!isCurrent()) return;
    stopSample();
    toast(troubleOf(error));
    findVoices();
  });
}
