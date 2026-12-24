import { useEffect, useMemo, useRef, type KeyboardEvent, type PointerEvent } from "react";
import type { Color, Model } from "./annotations";
import type { Size } from "./geometry";
import { look, solidOf, type Solid, type Turn } from "./solid";

export const MODEL_VIEW: Size = { width: 276, height: 210 };

const START: Turn = { yaw: -0.6, pitch: 0.42 };
const SWING = 1.1;
const SWING_MS = 900;
const PER_PIXEL = 0.011;
const PER_KEY = 0.2;
const STEEPEST = Math.PI / 2;
const DARKEST = 0.62;

const KEYS: Readonly<Record<string, Turn>> = {
  ArrowLeft: { yaw: -PER_KEY, pitch: 0 },
  ArrowRight: { yaw: PER_KEY, pitch: 0 },
  ArrowUp: { yaw: 0, pitch: -PER_KEY },
  ArrowDown: { yaw: 0, pitch: PER_KEY },
};

const degrees = (yaw: number) => ((Math.round((yaw * 180) / Math.PI) % 360) + 360) % 360;

function paint(canvas: HTMLCanvasElement, solids: readonly Solid[], turn: Turn) {
  const context = canvas.getContext("2d");
  if (!context) return;
  const styles = getComputedStyle(canvas);
  const ink = (color: Color) => styles.getPropertyValue(color === "accent" ? "--accent" : `--bot-${color}`);
  const density = canvas.width / MODEL_VIEW.width;
  context.setTransform(density, 0, 0, density, 0, 0);
  context.clearRect(0, 0, MODEL_VIEW.width, MODEL_VIEW.height);
  context.lineJoin = context.lineCap = "round";

  const { shapes, labels } = look(solids, turn, MODEL_VIEW);
  for (const { points, color, outlined, light } of shapes) {
    const path = new Path2D(`M${points.map(({ x, y }) => `${x} ${y}`).join("L")}Z`);
    context.fillStyle = context.strokeStyle = ink(color);
    context.lineWidth = points.length === 2 ? 2 : 1;
    context.stroke(path);
    if (points.length === 2) continue;
    context.fill(path);
    context.fillStyle = context.strokeStyle = `rgba(0, 0, 0, ${(1 - light) * DARKEST})`;
    context.fill(path);
    if (outlined) context.strokeStyle = "rgba(255, 255, 255, 0.55)";
    context.stroke(path);
  }

  context.font = `500 12px ${styles.fontFamily}`;
  context.textAlign = "center";
  context.textBaseline = "middle";
  context.lineWidth = 4;
  context.strokeStyle = styles.getPropertyValue("--menu");
  context.fillStyle = styles.getPropertyValue("--text");
  for (const { text, at } of labels) {
    context.strokeText(text, at.x, at.y);
    context.fillText(text, at.x, at.y);
  }
}

export function ModelCard({ model }: { model: Model }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const turn = useRef(START);
  const swing = useRef(0);
  const solids = useMemo(() => model.parts.map(solidOf), [model]);

  const show = (next: Turn) => {
    turn.current = { yaw: next.yaw, pitch: Math.max(-STEEPEST, Math.min(next.pitch, STEEPEST)) };
    if (!canvas.current) return;
    paint(canvas.current, solids, turn.current);
    canvas.current.setAttribute("aria-valuenow", String(degrees(turn.current.yaw)));
  };
  const turnBy = ({ yaw, pitch }: Turn) => {
    cancelAnimationFrame(swing.current);
    show({ yaw: turn.current.yaw + yaw, pitch: turn.current.pitch + pitch });
  };

  useEffect(() => {
    const element = canvas.current;
    if (!element) return;
    const density = Math.max(1, devicePixelRatio);
    element.width = MODEL_VIEW.width * density;
    element.height = MODEL_VIEW.height * density;
    show(START);
    if (matchMedia("(prefers-reduced-motion: reduce)").matches || "frozen" in document.documentElement.dataset) return;
    const started = performance.now();
    const step = () => {
      const left = (1 - Math.min(1, (performance.now() - started) / SWING_MS)) ** 3;
      show({ ...START, yaw: START.yaw - SWING * left });
      if (left > 0) swing.current = requestAnimationFrame(step);
    };
    step();
    return () => cancelAnimationFrame(swing.current);
  }, [solids]);

  const onPointerDown = (event: PointerEvent<HTMLCanvasElement>) => event.currentTarget.setPointerCapture(event.pointerId);
  const onPointerMove = (event: PointerEvent<HTMLCanvasElement>) => {
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    turnBy({ yaw: event.movementX * PER_PIXEL, pitch: event.movementY * PER_PIXEL });
  };
  const onKeyDown = (event: KeyboardEvent) => {
    const step = KEYS[event.key];
    if (!step) return;
    event.preventDefault();
    turnBy(step);
  };

  return (
    <>
      <canvas
        ref={canvas}
        className="pac-model"
        style={MODEL_VIEW}
        role="slider"
        tabIndex={0}
        aria-label={`${model.title}. Drag or use the arrow keys to turn it.`}
        aria-valuemin={0}
        aria-valuemax={359}
        aria-valuenow={degrees(START.yaw)}
        onPointerDown={onPointerDown}
        onPointerMove={onPointerMove}
        onDoubleClick={() => turnBy({ yaw: START.yaw - turn.current.yaw, pitch: START.pitch - turn.current.pitch })}
        onKeyDown={onKeyDown}
      />
      {model.caption && <p>{model.caption}</p>}
    </>
  );
}
