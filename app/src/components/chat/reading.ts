import { hostedOf, providerOf, sourceNames, speechOf, type BotVoice } from "../../core/voice/voices";
import { askForVoice, voiceFailed } from "../details/VoicePicker";
import { ask } from "../dialogs/form";
import { useEffect } from "react";
import { readingPassages } from "../../core/voice/read-aloud";
import { isNative } from "../../native/bridge";
import { NO_VOICES, speak, type Speaking } from "../../native/speaking";
import { stopSample, troubleOfBot, voiceOfBot } from "../../ui/bot-voices";
import { toast } from "../../ui/overlay-state";
import { params } from "../../ui/params";
import { currentBot, view } from "../../ui/session";
import { highlight, rangeIn, textNodes } from "./highlight";

type Bot = NonNullable<ReturnType<typeof currentBot>>;

interface Passage {
  readonly text: string;
  readonly ranges: readonly Range[];
}

const BLOCKS = "p, li, h1, h2, h3, h4, h5, h6, td, th, blockquote, .bubble";
const UNREAD = ".code, pre, button, svg, [aria-hidden=true]";

function passagesIn(bubble: Element): readonly Passage[] {
  const blocks: { readonly block: Element | null; readonly nodes: Text[] }[] = [];
  for (const node of textNodes(bubble)) {
    if (node.parentElement?.closest(UNREAD)) continue;
    const block = node.parentElement?.closest(BLOCKS) ?? null;
    const last = blocks.at(-1);
    if (last?.block === block) last.nodes.push(node);
    else blocks.push({ block, nodes: [node] });
  }
  return blocks.flatMap(({ nodes }) => {
    const text = nodes.map(({ data }) => data).join("");
    return readingPassages(text).map(({ start, end, text: spoken }) => {
      let offset = 0;
      const ranges = nodes.flatMap((node) => {
        const from = Math.max(start - offset, 0);
        const to = Math.min(end - offset, node.length);
        offset += node.length;
        return from < to ? [rangeIn(node, from, to - from)] : [];
      });
      return { text: spoken, ranges };
    });
  });
}

let speaking: Speaking | null = null;

function silence() {
  speaking?.stop();
  speaking = null;
  highlight("reading", []);
}

/** Quick Chat has no right to ask for hosted speech, and its window hides without an event for the page. */
export const canReadAloud = ({ prefs, voiceChat } = view.get()) => !params.quick && !voiceChat && (prefs.readAloud ?? prefs.speech !== "off");

export function stopReading() {
  silence();
  view.set({ reading: null });
}

export function readAloud(id: string) {
  stopReading();
  stopSample();
  const bot = currentBot();
  const bubble = document.querySelector(`[data-id="${CSS.escape(id)}"] .bubble`);
  const passages = bubble ? passagesIn(bubble) : [];
  if (!bot || !canReadAloud() || !bubble || passages.length === 0) {
    stopReading();
    toast("This message has no text to read aloud");
    return;
  }
  const voice = voiceOfBot(bot);
  const trouble = troubleOfBot(bot);
  if (trouble) return askForVoice(bot, trouble);
  const play = () => {
    if (!bubble.isConnected || !canReadAloud()) return;
    playReply(id, bubble, passages, bot, voice);
  };
  if (!hostedOf(voice.source)) return play();
  ask({
    title: `Send this reply to ${sourceNames[voice.source]}?`,
    text: "To read it aloud, the voice service needs the reply text, including any Google data it contains. This permission applies only to this reply.",
    confirm: "Send and read aloud",
    onSubmit: play,
  });
}

function playReply(id: string, bubble: Element, passages: readonly Passage[], bot: Bot, voice: BotVoice) {
  view.set({ reading: { id, paused: false, started: false } });
  speaking = speak(providerOf(voice.source), passages.map(({ text }) => text), voice.speed, {
    onPassage(index) {
      const { reading } = view.get();
      if (!bubble.isConnected || !reading) return stopReading();
      highlight("reading", passages[index]?.ranges ?? []);
      if (!reading.started) view.set({ reading: { ...reading, started: true } });
    },
    onEnd: stopReading,
    onTrouble(trouble, missingPack) {
      stopReading();
      if ((isNative && trouble === NO_VOICES) || missingPack) return askForVoice(bot, trouble);
      void voiceFailed(bot, trouble);
    },
  }, speechOf(voice));
}

export function toggleReading() {
  const { reading } = view.get();
  if (!reading) return;
  if (reading.paused) speaking?.resume();
  else speaking?.pause();
  view.set({ reading: { ...reading, paused: !reading.paused } });
}

export function useReading() {
  useEffect(() => {
    const leave = view.subscribe(() => {
      if (speaking && view.get().reading === null) silence();
    });
    return () => {
      leave();
      silence();
    };
  }, []);
}
