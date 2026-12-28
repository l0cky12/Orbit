import { localSpeech } from "../../core/voice/local-speech";
import { ask } from "../dialogs/form";
import { openLocalVoices } from "../dialogs/local-voices";
import { useEffect } from "react";
import { firstSpeech, readingPassages, speechNames } from "../../core/voice/read-aloud";
import { isNative } from "../../native/bridge";
import { NO_VOICES, speak, type Speaking } from "../../native/speaking";
import { toast } from "../../ui/overlay-state";
import { params } from "../../ui/params";
import { currentBot, view } from "../../ui/session";
import { highlight, rangeIn, textNodes } from "./highlight";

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
const chosenSpeech = ({ prefs, voiceChat } = view.get()) => (params.quick || voiceChat ? "off" : prefs.speech ?? firstSpeech(isNative));
export const canReadAloud = (state = view.get()) => chosenSpeech(state) !== "off";

export function stopReading() {
  silence();
  view.set({ reading: null });
}

export function readAloud(id: string) {
  stopReading();
  const provider = chosenSpeech();
  const bubble = document.querySelector(`[data-id="${CSS.escape(id)}"] .bubble`);
  const passages = bubble ? passagesIn(bubble) : [];
  if (provider === "off" || !bubble || passages.length === 0) {
    stopReading();
    toast("This message has no text to read aloud");
    return;
  }
  const play = () => {
    if (!bubble.isConnected || chosenSpeech() !== provider) return;
    playReply(id, bubble, passages, provider);
  };
  if (provider === "system" || provider === "kokoro") return play();
  ask({
    title: `Send this reply to ${speechNames[provider]}?`,
    text: "To read it aloud, the voice service needs the reply text, including any Google data it contains. This permission applies only to this reply.",
    confirm: "Send and read aloud",
    onSubmit: play,
  });
}

function playReply(id: string, bubble: Element, passages: readonly Passage[], provider: Exclude<ReturnType<typeof chosenSpeech>, "off">) {
  view.set({ reading: { id, paused: false, started: false } });
  speaking = speak(provider, passages.map(({ text }) => text), currentBot()?.voice.speed ?? 1, {
    onPassage(index) {
      const { reading } = view.get();
      if (!bubble.isConnected || !reading) return stopReading();
      highlight("reading", passages[index]?.ranges ?? []);
      if (!reading.started) view.set({ reading: { ...reading, started: true } });
    },
    onEnd: stopReading,
    onTrouble(trouble, missingPack) {
      stopReading();
      if (isNative && trouble === NO_VOICES) return openLocalVoices("No system voice is available. Download a voice here, then press Play again.");
      if (missingPack) return openLocalVoices(trouble);
      toast(trouble);
    },
  }, localSpeech(view.get().prefs));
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
