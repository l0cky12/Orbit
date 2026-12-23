import { useEffect } from "react";
import { currentBot, useView, view } from "../../ui/session";
import { highlight, rangeIn, textNodes } from "./highlight";

const WORD_MS = 300;

const wordsIn = (bubble: Element) =>
  textNodes(bubble).flatMap((node) => [...node.data.matchAll(/\S+/g)].map((word) => rangeIn(node, word.index, word[0].length)));

export const readAloud = (id: string) => view.set({ reading: { id, paused: false } });
export const stopReading = () => view.set({ reading: null });
export function toggleReading() {
  const { reading } = view.get();
  if (reading) view.set({ reading: { ...reading, paused: !reading.paused } });
}

/** Moves a mark from word to word through the message in `view.reading`. No sound is played. */
export function useReading() {
  const id = useView((v) => v.reading?.id);
  useEffect(() => {
    if (id === undefined) return;
    const bubble = document.querySelector(`[data-id="${CSS.escape(id)}"] .bubble`);
    if (!bubble) return stopReading();
    const words = wordsIn(bubble);
    let at = 0;
    const timer = setInterval(() => {
      if (view.get().reading?.paused) return;
      const word = words[at++];
      if (word && bubble.isConnected) highlight("reading", [word]);
      else stopReading();
    }, WORD_MS / (currentBot()?.voice.speed ?? 1));
    return () => {
      clearInterval(timer);
      highlight("reading", []);
    };
  }, [id]);
}
