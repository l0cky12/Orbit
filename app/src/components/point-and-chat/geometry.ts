import type { Annotation, Spot } from "./annotations";

export interface Point {
  readonly x: number;
  readonly y: number;
}
export interface Size {
  readonly width: number;
  readonly height: number;
}
export type Rect = Point & Size;

const EDGE = 12;
const GAP = 22;
export const PILL_WIDTH = 580;

const clamp = (value: number, low: number, high: number) => Math.max(low, Math.min(value, high));

/** Where a picture sits when all of it must be visible and keep its shape. */
export function contain(picture: Size, viewport: Size): Rect {
  const scale = Math.min(viewport.width / picture.width, viewport.height / picture.height);
  const width = picture.width * scale;
  const height = picture.height * scale;
  return { x: (viewport.width - width) / 2, y: (viewport.height - height) / 2, width, height };
}

export const project = ({ x, y }: Spot, frame: Rect): Point => ({ x: frame.x + x * frame.width, y: frame.y + y * frame.height });

function around(points: readonly Point[]): Rect {
  const xs = points.map(({ x }) => x);
  const ys = points.map(({ y }) => y);
  const [x, y] = [Math.min(...xs), Math.min(...ys)];
  return { x, y, width: Math.max(...xs) - x, height: Math.max(...ys) - y };
}

/** The part of the viewport that an annotation marks. */
export function boundsOf(annotation: Annotation, frame: Rect): Rect {
  switch (annotation.kind) {
    case "circle": {
      const { x, y } = project(annotation, frame);
      const radius = annotation.radius * frame.width;
      return { x: x - radius, y: y - radius, width: radius * 2, height: radius * 2 };
    }
    case "box":
      return { ...project(annotation, frame), width: annotation.width * frame.width, height: annotation.height * frame.height };
    case "arrow":
      return around([project(annotation.from, frame), project(annotation.to, frame)]);
    case "freehand":
      return around(annotation.points.map((point) => project(point, frame)));
    case "pointer":
    case "card":
    case "model3d":
      return { ...project(annotation, frame), width: 0, height: 0 };
  }
}

/** The pill moves to the bottom when it would cover more of the answer at the top. */
export function dockOf(marked: readonly Rect[], viewport: Size): "top" | "bottom" {
  const reach = viewport.height * 0.3;
  const side = (viewport.width - PILL_WIDTH) / 2;
  const under = marked.filter(({ x, width }) => x + width > side && x < viewport.width - side);
  const top = under.filter(({ y }) => y < reach).length;
  const bottom = under.filter(({ y, height }) => y + height > viewport.height - reach).length;
  return top > bottom ? "bottom" : "top";
}

const overlap = (a: Rect, b: Rect) =>
  Math.max(0, Math.min(a.x + a.width, b.x + b.width) - Math.max(a.x, b.x)) *
  Math.max(0, Math.min(a.y + a.height, b.y + b.height) - Math.max(a.y, b.y));

const centered = (rect: Rect, size: Size): Point => ({ x: rect.x + (rect.width - size.width) / 2, y: rect.y + (rect.height - size.height) / 2 });

/** The four places next to `beside`, in line with `target`. */
function placesBeside(beside: Rect, target: Rect, size: Size, dx = 0, dy = 0): Point[] {
  const middle = centered(target, size);
  return [
    { x: beside.x + beside.width + GAP, y: middle.y + dy },
    { x: beside.x - GAP - size.width, y: middle.y + dy },
    { x: middle.x + dx, y: beside.y + beside.height + GAP },
    { x: middle.x + dx, y: beside.y - GAP - size.height },
  ];
}

/** The places next to the target, then the ones next to what may be in the way, closest first. */
function candidates(target: Rect, size: Size, covered: readonly Rect[], viewport: Size): Rect[] {
  const inside = ({ x, y }: Point): Rect => ({
    x: clamp(x, EDGE, Math.max(EDGE, viewport.width - size.width - EDGE)),
    y: clamp(y, EDGE, Math.max(EDGE, viewport.height - size.height - EDGE)),
    ...size,
  });
  const middle = centered(target, size);
  const distance = ({ x, y }: Point) => Math.hypot(x - middle.x, y - middle.y);
  const near = [0, 1, -1, 2, -2].flatMap((step) => placesBeside(target, target, size, step * (size.width / 2 + EDGE), step * (size.height / 2 + EDGE)));
  const around = covered.flatMap((rect) => placesBeside(rect, target, size)).map(inside);
  return [...near.map(inside), ...around.sort((one, other) => distance(one) - distance(other))];
}

export interface Note {
  readonly target: Rect;
  readonly size: Size;
}

/** Puts each note next to its target, where it covers the least of what is already there. */
export function placeNotes(notes: readonly Note[], taken: readonly Rect[], viewport: Size): Rect[] {
  const covered = [...taken];
  return notes.map(({ target, size }) => {
    let best: Rect = { x: EDGE, y: EDGE, ...size };
    let least = Infinity;
    for (const place of candidates(target, size, covered, viewport)) {
      const cost = covered.reduce((sum, rect) => sum + overlap(place, rect), 0);
      if (cost < least) [best, least] = [place, cost];
    }
    covered.push(best);
    return best;
  });
}

/** The point of a rectangle that is closest to another point. */
export const nearest = (rect: Rect, { x, y }: Point): Point => ({
  x: clamp(x, rect.x, rect.x + rect.width),
  y: clamp(y, rect.y, rect.y + rect.height),
});
