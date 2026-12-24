import type { Color, Part, Primitive, Vector } from "./annotations";
import type { Point, Size } from "./geometry";

interface Surface {
  readonly points: readonly Vector[];
  readonly faces: readonly (readonly number[])[];
  readonly edges: readonly (readonly number[])[];
  /** A round shape shows no lines between its faces. */
  readonly round: boolean;
}

export interface Solid extends Surface {
  readonly color: Color;
  readonly label?: string;
  readonly center: Vector;
}

export interface Turn {
  readonly yaw: number;
  readonly pitch: number;
}

export interface Drawn {
  readonly points: readonly Point[];
  readonly color: Color;
  readonly outlined: boolean;
  /** From 0 for a face in the dark to 1 for a face in full light. */
  readonly light: number;
  readonly depth: number;
}

export interface Picture {
  readonly shapes: readonly Drawn[];
  readonly labels: readonly { readonly text: string; readonly at: Point }[];
}

const SEGMENTS = 24;
const RINGS = 10;
const CAMERA = 4;
const LIGHT: Vector = [-0.37, 0.74, 0.56];

const range = (count: number) => Array.from({ length: count }, (_, i) => i);
const circle = (count: number, radius: number, y: number): Vector[] =>
  range(count).map((i) => [radius * Math.cos((i / count) * 2 * Math.PI), y, radius * Math.sin((i / count) * 2 * Math.PI)]);
const next = (i: number, count: number) => (i + 1) % count;

const pointed = (points: readonly Vector[], round: boolean): Surface => {
  const sides = points.length;
  return {
    points: [...points, [0, 0.5, 0]],
    faces: [range(sides), ...range(sides).map((i) => [i, next(i, sides), sides])],
    edges: [],
    round,
  };
};

/** Every shape fits in a cube with sides of 1 around the origin. */
const SURFACES: Record<Primitive["kind"], () => Surface> = {
  box: () => ({
    points: range(8).map((i) => [i & 1 ? 0.5 : -0.5, i & 2 ? 0.5 : -0.5, i & 4 ? 0.5 : -0.5]),
    faces: [[0, 1, 3, 2], [4, 5, 7, 6], [0, 1, 5, 4], [2, 3, 7, 6], [0, 2, 6, 4], [1, 3, 7, 5]],
    edges: [],
    round: false,
  }),
  pyramid: () => pointed([[-0.5, -0.5, -0.5], [0.5, -0.5, -0.5], [0.5, -0.5, 0.5], [-0.5, -0.5, 0.5]], false),
  cone: () => pointed(circle(SEGMENTS, 0.5, -0.5), true),
  cylinder: () => ({
    points: [...circle(SEGMENTS, 0.5, -0.5), ...circle(SEGMENTS, 0.5, 0.5)],
    faces: [
      range(SEGMENTS),
      range(SEGMENTS).map((i) => i + SEGMENTS),
      ...range(SEGMENTS).map((i) => [i, next(i, SEGMENTS), next(i, SEGMENTS) + SEGMENTS, i + SEGMENTS]),
    ],
    edges: [],
    round: true,
  }),
  sphere: () => {
    const rings = range(RINGS + 1).map((i) => (i / RINGS - 0.5) * Math.PI);
    return {
      points: rings.flatMap((angle) => circle(SEGMENTS, Math.cos(angle) / 2, Math.sin(angle) / 2)),
      faces: joinRings(RINGS, RINGS + 1),
      edges: [],
      round: true,
    };
  },
  torus: () => {
    const rings = range(RINGS).map((i) => (i / RINGS) * 2 * Math.PI);
    return {
      points: rings.flatMap((angle) => circle(SEGMENTS, 0.35 + 0.15 * Math.cos(angle), Math.sin(angle) / 2)),
      faces: joinRings(RINGS, RINGS),
      edges: [],
      round: true,
    };
  },
};

function joinRings(bands: number, rings: number): number[][] {
  return range(bands).flatMap((band) => {
    const [low, high] = [band * SEGMENTS, next(band, rings) * SEGMENTS];
    return range(SEGMENTS).map((i) => [low + i, low + next(i, SEGMENTS), high + next(i, SEGMENTS), high + i]);
  });
}

export function solidOf(part: Part): Solid {
  const surface: Surface = part.kind === "mesh" ? { points: part.vertices, faces: part.faces, edges: part.edges, round: false } : SURFACES[part.kind]();
  const [w, h, d] = part.kind === "mesh" ? [1, 1, 1] : part.size;
  const [px, py, pz] = part.position;
  return {
    ...surface,
    points: surface.points.map(([x, y, z]): Vector => [x * w + px, y * h + py, z * d + pz]),
    center: part.position,
    color: part.color,
    ...(part.label && { label: part.label }),
  };
}

const mean = (points: readonly Vector[], axis: 0 | 1 | 2) => points.reduce((sum, point) => sum + point[axis], 0) / points.length;

function rotate([x, y, z]: Vector, { yaw, pitch }: Turn): Vector {
  const across = x * Math.cos(yaw) + z * Math.sin(yaw);
  const away = z * Math.cos(yaw) - x * Math.sin(yaw);
  return [across, y * Math.cos(pitch) - away * Math.sin(pitch), y * Math.sin(pitch) + away * Math.cos(pitch)];
}

function lightOn([a, b, c]: readonly Vector[]): number {
  if (!a || !b || !c) return 1;
  const [ux, uy, uz] = [b[0] - a[0], b[1] - a[1], b[2] - a[2]];
  const [vx, vy, vz] = [c[0] - a[0], c[1] - a[1], c[2] - a[2]];
  const normal: Vector = [uy * vz - uz * vy, uz * vx - ux * vz, ux * vy - uy * vx];
  const length = Math.hypot(...normal);
  if (length === 0) return 1;
  const facing = (normal[2] < 0 ? -1 : 1) / length;
  return Math.max(0, (normal[0] * LIGHT[0] + normal[1] * LIGHT[1] + normal[2] * LIGHT[2]) * facing);
}

/** What the viewer sees from one side, with the farthest shapes first. */
export function look(solids: readonly Solid[], turn: Turn, { width, height }: Size): Picture {
  const all = solids.flatMap(({ points }) => points);
  const spread = ([0, 1, 2] as const).map((axis) => all.map((point) => point[axis]));
  const [mx = 0, my = 0, mz = 0] = spread.map((values) => (Math.min(...values) + Math.max(...values)) / 2);
  const radius = Math.max(0.01, ...all.map(([x, y, z]) => Math.hypot(x - mx, y - my, z - mz)));
  const scale = (Math.min(width, height) / 2) * 0.92;

  const place = ([x, y, z]: Vector) => rotate([(x - mx) / radius, (y - my) / radius, (z - mz) / radius], turn);
  const flatten = ([x, y, z]: Vector): Point => {
    const near = (CAMERA / (CAMERA - z)) * scale;
    return { x: width / 2 + x * near, y: height / 2 - y * near };
  };

  const shapes = solids.flatMap(({ points, faces, edges, color, round }) => {
    const turned = points.map(place);
    return [...faces, ...edges].map((indexes): Drawn => {
      const corners = indexes.map((index) => turned[index]).filter((point) => point !== undefined);
      return { points: corners.map(flatten), color, outlined: !round, light: lightOn(corners), depth: mean(corners, 2) };
    });
  });
  return {
    shapes: shapes.sort((a, b) => a.depth - b.depth),
    labels: solids.flatMap(({ label, center }) => (label ? [{ text: label, at: flatten(place(center)) }] : [])),
  };
}
