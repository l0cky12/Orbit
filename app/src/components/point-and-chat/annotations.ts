import { byKind, list, number, object, oneOf, text, type Parse } from "../../lib/parse";

const COLORS = ["accent", "red", "orange", "amber", "green", "teal", "blue", "purple", "pink"] as const;
const SHAPES = ["box", "sphere", "cylinder", "cone", "pyramid", "torus"] as const;
export type Color = (typeof COLORS)[number];

/** From 0 to 1 across the picture, so a scaled monitor needs no correction. */
export interface Spot {
  readonly x: number;
  readonly y: number;
}
export type Vector = readonly [number, number, number];

interface Placed {
  readonly position: Vector;
  readonly color: Color;
  readonly label?: string;
}
export interface Primitive extends Placed {
  readonly kind: (typeof SHAPES)[number];
  readonly size: Vector;
}
interface Mesh extends Placed {
  readonly kind: "mesh";
  readonly vertices: readonly Vector[];
  readonly edges: readonly (readonly number[])[];
  readonly faces: readonly (readonly number[])[];
}
export type Part = Primitive | Mesh;

export type Pointer = { readonly kind: "pointer"; readonly label: string; readonly color: Color } & Spot;
type Circle = { readonly kind: "circle"; readonly radius: number; readonly label?: string; readonly color: Color } & Spot;
type Box = { readonly kind: "box"; readonly width: number; readonly height: number; readonly label?: string; readonly color: Color } & Spot;
type Arrow = { readonly kind: "arrow"; readonly from: Spot; readonly to: Spot; readonly label?: string; readonly color: Color };
type Freehand = { readonly kind: "freehand"; readonly points: readonly Spot[]; readonly color: Color };
export type Card = { readonly kind: "card"; readonly step?: number; readonly title: string; readonly body: string; readonly color: Color } & Spot;
export type Model = { readonly kind: "model3d"; readonly title: string; readonly caption?: string; readonly parts: readonly Part[] } & Spot;
export type Annotation = Pointer | Circle | Box | Arrow | Freehand | Card | Model;

export interface Answer {
  readonly text: string;
  readonly annotations: readonly Annotation[];
  /** How many annotations agentd refused because they were not valid. */
  readonly dropped: number;
}

const fraction: Parse<number> = (input, path = "value") => {
  const value = number(input, path);
  if (value < 0 || value > 1) throw new Error(`${path} is not from 0 to 1`);
  return value;
};
const vector: Parse<Vector> = (input, path = "value") => {
  const [x, y, z, ...rest] = list(number)(input, path);
  if (x === undefined || y === undefined || z === undefined || rest.length) throw new Error(`${path} is not three numbers`);
  return [x, y, z];
};
const color = oneOf(COLORS);
const spot = { x: fraction, y: fraction };
const parseSpot = object<Spot>(spot, {});

const placed = { position: vector, color };
const parsePrimitive = object<Primitive>({ kind: oneOf(SHAPES), size: vector, ...placed }, { label: text });
const parseMesh = object<Mesh>(
  { kind: oneOf(["mesh"]), vertices: list(vector), edges: list(list(number)), faces: list(list(number)), ...placed },
  { label: text },
);
const parseKind = object<{ readonly kind: string }>({ kind: text }, {});
const parsePart: Parse<Part> = (input, path = "value") => {
  if (parseKind(input, path).kind !== "mesh") return parsePrimitive(input, path);
  const mesh = parseMesh(input, path);
  if (![...mesh.edges, ...mesh.faces].flat().every((index) => mesh.vertices[index])) throw new Error(`${path} joins a vertex it does not have`);
  return mesh;
};

export const parseAnswer = object<Answer>(
  {
    text,
    annotations: list(
      byKind<Annotation>({
        pointer: object<Pointer>({ kind: oneOf(["pointer"]), ...spot, label: text, color }, {}),
        circle: object<Circle>({ kind: oneOf(["circle"]), ...spot, radius: fraction, color }, { label: text }),
        box: object<Box>({ kind: oneOf(["box"]), ...spot, width: fraction, height: fraction, color }, { label: text }),
        arrow: object<Arrow>({ kind: oneOf(["arrow"]), from: parseSpot, to: parseSpot, color }, { label: text }),
        freehand: object<Freehand>({ kind: oneOf(["freehand"]), points: list(parseSpot), color }, {}),
        card: object<Card>({ kind: oneOf(["card"]), ...spot, title: text, body: text, color }, { step: number }),
        model3d: object<Model>({ kind: oneOf(["model3d"]), ...spot, title: text, parts: list(parsePart) }, { caption: text }),
      }),
    ),
    dropped: number,
  },
  {},
);
