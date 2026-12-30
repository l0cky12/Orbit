import { useEffect, type RefObject } from "react";
import { callSound } from "../../ui/call-sound";
import { params } from "../../ui/params";

export type CallState = "connecting" | "listening" | "hearing" | "thinking" | "speaking" | "waiting" | "muted";

interface Bar {
  height: number;
  who: "you" | "bot" | null;
}

const BAR_MS = 55;
const BAR_WIDTH = 3;
const BAR_STEP = 5;
const MAX_BARS = 80;
/** Lower than this is a dot. */
const QUIET = 0.04;
const WAITING = "#fa9716";

const reducedMotion = "(prefers-reduced-motion: reduce)";

function colorsOf(root: HTMLElement) {
  const css = getComputedStyle(root);
  const color = (name: string) => css.getPropertyValue(name).trim();
  return { you: color("--text"), bot: color("--tone"), dots: color("--text-soft") };
}

/** A wave of light that runs through the dots while the Bot is busy without a sound. */
const pulse = (now: number, i: number) => Math.max(0, Math.cos(now / 200 - i * 0.35));

function paint(canvas: HTMLCanvasElement, state: CallState, bars: readonly Bar[], colors: ReturnType<typeof colorsOf>, now: number, unheard: boolean) {
  const { clientWidth: width, clientHeight: height } = canvas;
  const context = canvas.getContext("2d");
  if (!context || !width) return;
  const ratio = devicePixelRatio || 1;
  const [w, h] = [Math.round(width * ratio), Math.round(height * ratio)];
  if (canvas.width !== w || canvas.height !== h) Object.assign(canvas, { width: w, height: h });
  context.setTransform(ratio, 0, 0, ratio, 0, 0);
  context.clearRect(0, 0, width, height);
  const count = Math.min(MAX_BARS, Math.floor((width - BAR_WIDTH) / BAR_STEP) + 1);
  const isBusy = state === "thinking" || unheard;
  for (let i = 0; i < count; i++) {
    const bar = state === "muted" ? undefined : bars[bars.length - count + i];
    const run = isBusy ? pulse(now, i) : 0;
    const level = Math.max(bar?.height ?? 0, run * 0.5);
    const isQuiet = level <= QUIET;
    if (state === "waiting") context.fillStyle = WAITING;
    else if (isBusy) context.fillStyle = colors.bot;
    else context.fillStyle = isQuiet || !bar?.who ? colors.dots : colors[bar.who];
    context.globalAlpha = isBusy ? 0.35 + run * 0.65 : isQuiet ? 0.5 : 1;
    const size = Math.max(BAR_WIDTH, level * height);
    context.beginPath();
    context.roundRect(i * BAR_STEP, (height - size) / 2, BAR_WIDTH, size, BAR_WIDTH / 2);
    context.fill();
  }
}

/**
 * Moves the face and the waveform with the real sound of the call. `--level` is the loudness of whoever talks. With
 * reduced motion the face rests and the waveform shows dots, and only the words tell what happens.
 */
export function useCallMotion(ref: RefObject<HTMLElement | null>, state: CallState) {
  useEffect(() => {
    const root = ref.current;
    if (!root) return;
    const colors = colorsOf(root);
    const canvas = () => root.querySelector("canvas");
    const reduced = matchMedia(reducedMotion);
    let bars: Bar[] = historyOf.get(root) ?? [];
    let frame = 0;
    let before = performance.now();
    let barAt = before;
    let level = 0;
    let loudest = 0;

    const rest = () => {
      root.style.setProperty("--level", "0");
      root.toggleAttribute("data-unheard", false);
      const at = canvas();
      if (at) paint(at, state === "thinking" ? "listening" : state, [], colors, 0, false);
    };
    const step = (now: number) => {
      const passed = Math.min(100, now - before) / 1000;
      before = now;
      const who = state === "speaking" ? "bot" : state === "hearing" ? "you" : null;
      const sound = who ? callSound[who]() : 0;
      const goal = sound ?? 0;
      level += (goal - level) * Math.min(1, passed * (goal > level ? 26 : 11));
      loudest = Math.max(loudest, goal);
      if (now - barAt >= BAR_MS) {
        barAt = now;
        bars = [...bars.slice(1 - MAX_BARS), { height: loudest, who }];
        loudest = 0;
        historyOf.set(root, bars);
      }
      root.style.setProperty("--level", level.toFixed(3));
      root.toggleAttribute("data-unheard", sound === null);
      const at = canvas();
      if (at) paint(at, state, bars, colors, now, sound === null);
      frame = requestAnimationFrame(step);
    };
    const begin = () => {
      cancelAnimationFrame(frame);
      if (reduced.matches || params.frozen) rest();
      else frame = requestAnimationFrame(step);
    };
    begin();
    reduced.addEventListener("change", begin);
    const resized = new ResizeObserver(() => { if (reduced.matches || params.frozen) rest(); });
    resized.observe(root);
    return () => {
      cancelAnimationFrame(frame);
      reduced.removeEventListener("change", begin);
      resized.disconnect();
    };
  }, [ref, state]);
}

/** The waveform goes on where it was when the state changes. */
const historyOf = new WeakMap<HTMLElement, Bar[]>();
