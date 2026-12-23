import type { Shape } from "../core/types";

type Radius = (angle: number) => number;
type Point = readonly [x: number, y: number];
type Wave = readonly [amplitude: number, frequency: number, phase?: number];

const TAU = Math.PI * 2;
const SAMPLES = 96;
const BOX = 100;
const FILL = 97;

const waves = (...terms: Wave[]): Radius => (a) =>
  terms.reduce((sum, [amp, freq, phase = 0]) => sum + amp * Math.cos(freq * a + phase), 1);
const superellipse = (n: number): Radius => (a) =>
  (Math.abs(Math.cos(a)) ** n + Math.abs(Math.sin(a)) ** n) ** (-1 / n);
const polygon = (sides: number, sharpness: number, turn = 0): Radius => (a) => {
  let sum = 0;
  for (let i = 0; i < sides; i++) {
    sum += Math.max(0, Math.cos(a - turn - (i * TAU) / sides)) ** sharpness;
  }
  return sum ** (-1 / sharpness);
};
const times = (f: Radius, g: Radius): Radius => (a) => f(a) * g(a);

export const shapes: Record<Shape, { label: string; radius: Radius; eyes: readonly [number, number] }> = {
  pebble: { label: "Pebble", radius: times(superellipse(2.5), waves([0.045, 1, 2.5], [0.02, 3, 1])), eyes: [51, 47] },
  clover: { label: "Clover", radius: waves([0.14, 4, Math.PI]), eyes: [50, 47] },
  trefoil: { label: "Trefoil", radius: waves([0.13, 3]), eyes: [50, 45] },
  petal: { label: "Petal", radius: waves([0.1, 6]), eyes: [50, 47] },
  ripple: { label: "Ripple", radius: waves([0.042, 11]), eyes: [50, 47] },
  tile: { label: "Tile", radius: superellipse(4.6), eyes: [50, 46] },
  gem: { label: "Gem", radius: polygon(6, 15, TAU / 12), eyes: [50, 47] },
  drop: { label: "Drop", radius: waves([0.16, 1], [0.1, 2], [0.07, 3], [0.03, 4]), eyes: [50, 60] },
  bean: { label: "Bean", radius: waves([0.17, 2, 1.9], [0.07, 3, 0.6]), eyes: [51, 48] },
  crest: { label: "Crest", radius: polygon(5, 9, Math.PI), eyes: [50, 47] },
  nova: { label: "Nova", radius: waves([0.15, 5], [0.03, 10]), eyes: [50, 49] },
  drift: { label: "Drift", radius: waves([0.09, 2, 0.7], [0.08, 3, 2.3], [0.04, 5, 1]), eyes: [49, 47] },
  kite: { label: "Kite", radius: polygon(4, 6, TAU / 8), eyes: [50, 49] },
};

const cache = new Map<Shape, string>();

export function outline(id: Shape): string {
  const known = cache.get(id);
  if (known) return known;
  const { radius } = shapes[id];
  const raw = Array.from({ length: SAMPLES }, (_, i): Point => {
    const a = (i * TAU) / SAMPLES;
    const r = radius(a);
    return [r * Math.sin(a), -r * Math.cos(a)];
  });
  const xs = raw.map(([x]) => x);
  const ys = raw.map(([, y]) => y);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  const scale = FILL / Math.max(x1 - x0, y1 - y0);
  const pts = raw.map(([x, y]): Point => [
    BOX / 2 + (x - (x0 + x1) / 2) * scale,
    BOX / 2 + (y - (y0 + y1) / 2) * scale,
  ]);
  const at = (i: number): Point => pts[(i + SAMPLES) % SAMPLES] ?? [0, 0];
  const f = (n: number) => n.toFixed(2);
  const start = at(0);
  let d = `M${f(start[0])} ${f(start[1])}`;
  for (let i = 0; i < SAMPLES; i++) {
    const [a, b, c, e] = [at(i - 1), at(i), at(i + 1), at(i + 2)];
    const c1: Point = [b[0] + (c[0] - a[0]) / 6, b[1] + (c[1] - a[1]) / 6];
    const c2: Point = [c[0] - (e[0] - b[0]) / 6, c[1] - (e[1] - b[1]) / 6];
    d += `C${f(c1[0])} ${f(c1[1])} ${f(c2[0])} ${f(c2[1])} ${f(c[0])} ${f(c[1])}`;
  }
  d += "Z";
  cache.set(id, d);
  return d;
}

export function seedOf(text: string): number {
  let h = 2166136261;
  for (const ch of text) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
  return (h >>> 0) / 4294967296;
}
