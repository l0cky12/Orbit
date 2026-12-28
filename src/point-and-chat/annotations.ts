import { z } from 'zod';
import { parseJson } from '../provider.js';

export const COLORS = ['accent', 'red', 'orange', 'amber', 'green', 'teal', 'blue', 'purple', 'pink'] as const;
export const SHAPES = ['box', 'sphere', 'cylinder', 'cone', 'pyramid', 'torus'] as const;
export const LIMITS = { annotations: 12, text: 4_000, label: 80, body: 400, points: 64, parts: 12, vertices: 64, edges: 128, faces: 64 } as const;

const ROUNDING = 1e-6;

const Unit = z.number().min(0).max(1);
const Color = z.enum(COLORS).default('accent');
const Label = z.string().trim().min(1).max(LIMITS.label);
const Point = z.strictObject({ x: Unit, y: Unit });
const Space = z.tuple([z.number().min(-10).max(10), z.number().min(-10).max(10), z.number().min(-10).max(10)]);
const Size = z.number().min(0.01).max(10);

const placed = { position: Space.default([0, 0, 0]), color: Color, label: Label.optional() };
const Primitive = z.strictObject({ kind: z.enum(SHAPES), size: z.tuple([Size, Size, Size]).default([1, 1, 1]), ...placed });
const VertexIndex = z.number().int().nonnegative();
const Mesh = z
  .strictObject({
    kind: z.literal('mesh'),
    vertices: z.array(Space).min(2).max(LIMITS.vertices),
    edges: z.array(z.tuple([VertexIndex, VertexIndex])).max(LIMITS.edges).default([]),
    faces: z.array(z.array(VertexIndex).min(3).max(8)).max(LIMITS.faces).default([]),
    ...placed,
  })
  .refine(({ edges, faces }) => edges.length + faces.length > 0, 'a mesh needs an edge or a face')
  .refine(({ vertices, edges, faces }) => [...edges, ...faces].flat().every((index) => index < vertices.length), 'a mesh may only join its own vertices');

export const Annotation = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('pointer'), x: Unit, y: Unit, label: Label, color: Color }),
  z.strictObject({ kind: z.literal('circle'), x: Unit, y: Unit, radius: z.number().min(0.005).max(0.5), label: Label.optional(), color: Color }),
  z
    .strictObject({ kind: z.literal('box'), x: Unit, y: Unit, width: Unit.positive(), height: Unit.positive(), label: Label.optional(), color: Color })
    .refine(({ x, y, width, height }) => x + width <= 1 + ROUNDING && y + height <= 1 + ROUNDING, 'a box must stay on the screen'),
  z.strictObject({ kind: z.literal('arrow'), from: Point, to: Point, label: Label.optional(), color: Color }),
  z.strictObject({ kind: z.literal('freehand'), points: z.array(Point).min(2).max(LIMITS.points), color: Color }),
  z.strictObject({
    kind: z.literal('card'),
    x: Unit,
    y: Unit,
    step: z.number().int().min(1).max(99).optional(),
    title: Label,
    body: z.string().trim().min(1).max(LIMITS.body),
    color: Color,
  }),
  z.strictObject({
    kind: z.literal('model3d'),
    x: Unit,
    y: Unit,
    title: Label,
    caption: z.string().trim().min(1).max(LIMITS.body).optional(),
    parts: z.array(z.discriminatedUnion('kind', [Primitive, Mesh])).min(1).max(LIMITS.parts),
  }),
]);
export type Annotation = z.infer<typeof Annotation>;
export type ScreenAnswer = { text: string; annotations: Annotation[]; dropped: number };

const Envelope = z.object({ text: z.string().trim().min(1), annotations: z.array(z.unknown()).default([]) });

const cut = (text: string) => (text.length > LIMITS.text ? `${text.slice(0, LIMITS.text - 1)}…` : text);

function findObject(reply: string): unknown {
  const start = reply.indexOf('{');
  const end = reply.lastIndexOf('}');
  return parseJson(reply) ?? (start < end ? parseJson(reply.slice(start, end + 1)) : undefined);
}

export function readAnswer(reply: string): ScreenAnswer {
  const plain = reply.trim();
  const { data } = Envelope.safeParse(findObject(plain));
  if (data) {
    const valid = data.annotations.flatMap((candidate) => Annotation.safeParse(candidate).data ?? []);
    const annotations = valid.slice(0, LIMITS.annotations);
    return { text: cut(data.text), annotations, dropped: data.annotations.length - annotations.length };
  }
  if (plain === '' || /^(```\w*\s*)?\{/.test(plain)) throw new Error('the model gave an answer that Skydocked cannot read');
  return { text: cut(plain), annotations: [], dropped: 0 };
}
