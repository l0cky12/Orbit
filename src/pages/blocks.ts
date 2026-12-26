import { z } from 'zod';

const Text = z.string().trim().min(1).max(120);
const Unit = z.string().trim().max(12).default('');
/** A sum of these is still a number that can be drawn. */
const Value = z.number().min(-1e15).max(1e15);

const Series = z.strictObject({ name: Text, values: z.array(Value.nullable()).min(1).max(60) });

/** Eight series is as many as the palette can tell apart. */
const MAX_SERIES = 8;

export const Chart = z
  .strictObject({
    type: z.enum(['bar', 'line', 'area', 'donut']),
    title: Text,
    unit: Unit,
    stacked: z.boolean().default(false),
    labels: z.array(z.coerce.string().trim().max(60)).min(1).max(60),
    series: z.array(Series).min(1).max(MAX_SERIES),
  })
  .superRefine(({ type, stacked, labels, series }, context) => {
    const refuse = (message: string) => context.addIssue({ code: 'custom', message });
    for (const { name, values } of series) {
      if (values.length !== labels.length) refuse(`the series "${name}" has ${values.length} values for ${labels.length} labels`);
    }
    if (stacked && type !== 'bar') refuse('only a bar chart can be stacked');
    const all = series.flatMap(({ values }) => values);
    if ((stacked || type === 'donut') && all.some((value) => value !== null && value < 0)) refuse('parts of a whole cannot be negative');
    if (type !== 'donut') return;
    if (series.length !== 1) refuse('a donut has exactly one series');
    if (labels.length > MAX_SERIES) refuse(`a donut has at most ${MAX_SERIES} parts`);
    if (!all.some((value) => value !== null && value > 0)) refuse('a donut needs a part above zero');
  });
export type Chart = z.infer<typeof Chart>;

export const Kpi = z.strictObject({
  title: Text.optional(),
  items: z
    .array(
      z.strictObject({
        label: Text,
        value: z.union([Value, Text]),
        unit: Unit,
        change: Value.optional().describe('Percent'),
        changeLabel: Text.optional(),
        better: z.enum(['up', 'down']).default('up'),
        trend: z.array(Value).min(2).max(60).optional(),
      }),
    )
    .min(1)
    .max(12),
});
export type Kpi = z.infer<typeof Kpi>;

export const MAX_DIAGRAM_CHARS = 8_000;

export type Block = { kind: 'chart'; chart: Chart } | { kind: 'kpi'; kpi: Kpi } | { kind: 'mermaid'; source: string };

export class BlockProblem extends Error {}

function parsed<Schema extends z.ZodType>(schema: Schema, source: string): z.infer<Schema> {
  let json: unknown;
  try {
    json = JSON.parse(source);
  } catch (error) {
    throw new BlockProblem(`is not valid JSON: ${error instanceof Error ? error.message : String(error)}`);
  }
  const result = schema.safeParse(json);
  if (!result.success) throw new BlockProblem(`is not valid: ${z.prettifyError(result.error)}`);
  return result.data;
}

export function blockOf(info: string, source: string): Block | null {
  switch (info.trim().split(/\s+/)[0]?.toLowerCase()) {
    case 'chart':
      return { kind: 'chart', chart: parsed(Chart, source) };
    case 'kpi':
      return { kind: 'kpi', kpi: parsed(Kpi, source) };
    case 'mermaid':
      if (source.length > MAX_DIAGRAM_CHARS) throw new BlockProblem(`is longer than ${MAX_DIAGRAM_CHARS} characters`);
      return { kind: 'mermaid', source };
    default:
      return null;
  }
}
