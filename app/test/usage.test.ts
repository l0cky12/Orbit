import { describe, expect, it } from "vitest";
import { breakdown, summarizeGroups, usageWeek, type Grouping, type UsageCall } from "../src/core/usage";

const week = usageWeek(new Date(2026, 11, 24, 10));
const bots = new Map([["a", "Marlow"], ["b", "Pip"]]);
const base: UsageCall = {
  at: new Date(2026, 11, 22).toISOString(), tokens: 300, estimated: false, provider: "A", model: "fast",
  source: "you", botId: "a", routineId: null, routineName: null,
};
const calls: UsageCall[] = [
  { ...base, at: new Date(2026, 11, 20, 23, 59, 59).toISOString(), tokens: 10000 },
  { ...base, at: new Date(2026, 11, 21, 23, 59, 59).toISOString(), tokens: 100 },
  base,
  { ...base, tokens: 200 },
  { ...base, source: "routine", routineId: "r", routineName: "Digest", tokens: 150, model: "deep", botId: "b" },
  { ...base, source: "bot", tokens: 245, provider: "B", botId: "gone", estimated: true },
  { ...base, at: new Date(2026, 11, 23).toISOString(), tokens: 5, provider: "B", source: "routine", routineId: "gone", botId: null },
  { ...base, at: new Date(2026, 11, 25).toISOString(), tokens: 10000 },
];

const sums: Record<Grouping, Record<string, number>> = {
  source: { You: 600, Routines: 155, Bot: 245 },
  bot: { Marlow: 600, Pip: 150, "Deleted Bots": 245, "Unknown Bot": 5 },
  routine: { Digest: 150, "Bot to Bot": 245, "Not from a routine": 600, "Deleted routines": 5 },
  provider: { A: 750, B: 250 },
  model: { "fast · A": 600, "deep · A": 150, "fast · B": 250 },
};
const sum = (values: number[]) => values.reduce((a, b) => a + b, 0);

describe("weekly token breakdown", () => {
  it.each(Object.keys(sums) as Grouping[])("conserves each day and the week by %s", (by) => {
    const result = breakdown(calls, week, bots, by);
    expect(result.total).toBe(1000);
    expect(result.daily).toEqual([100, 895, 5, 0, 0, 0, 0]);
    expect(result.estimated).toBe(true);
    expect(Object.fromEntries(result.groups.map((g) => [g.name, g.tokens]))).toEqual(sums[by]);
    for (const [filter, total, daily] of [
      [undefined, 1000, [100, 895, 5, 0, 0, 0, 0]],
      ["A", 750, [100, 650, 0, 0, 0, 0, 0]],
      ["B", 250, [0, 245, 5, 0, 0, 0, 0]],
    ] as const) {
      const view = breakdown(calls, week, bots, by, filter);
      expect(view.total).toBe(total);
      expect(view.daily).toEqual(daily);
      expect(sum(view.groups.map((g) => g.tokens))).toBe(total);
      expect(daily.map((_, i) => sum(view.groups.map((g) => g.daily[i]!)))).toEqual(daily);
      for (const group of view.groups) expect(sum(group.daily)).toBe(group.tokens);
    }
  });

  it("changes the denominator for one provider and keeps model names distinct", () => {
    const { groups, estimated, total } = breakdown(calls, week, bots, "model", "A");
    expect(groups.map((g) => [g.name, g.tokens, g.tokens * 100 / total])).toEqual([["fast", 600, 80], ["deep", 150, 20]]);
    expect(estimated).toBe(false);
  });

  it("keeps missing attribution, distinguishes missing counts and handles an empty week", () => {
    const unknown = { ...base, source: "unknown", model: null, provider: null, botId: null } as const;
    for (const by of Object.keys(sums) as Grouping[]) {
      const view = breakdown([unknown, { ...unknown, tokens: null }], week, bots, by, null);
      expect(view).toMatchObject({ total: 300, missing: 1, groups: [{ name: expect.stringContaining("Unknown"), tokens: 300 }] });
      expect(breakdown([], week, bots, by)).toMatchObject({ total: 0, groups: [], daily: [0, 0, 0, 0, 0, 0, 0] });
    }
  });

  it("uses local calendar dates across a Sunday and year boundary", () => {
    const sunday = usageWeek(new Date(2027, 0, 3, 19));
    expect(sunday.today).toBe(6);
    expect(sunday.days.map((day) => day.getDate())).toEqual([28, 29, 30, 31, 1, 2, 3]);
  });
});

it("keeps every token in the collapsed legend for a thousand models", () => {
  const many = Array.from({ length: 1000 }, (_, i) => ({ ...base, tokens: i + 1, model: "model-" + i }));
  const { groups } = breakdown(many, week, bots, "model");
  const visible = summarizeGroups(groups);
  expect(visible).toHaveLength(9);
  expect(visible.at(-1)).toMatchObject({ tokens: 492528, daily: [0, 492528, 0, 0, 0, 0, 0] });
  expect(sum(visible.map((group) => group.tokens))).toBe(500500);
  expect(groups).toHaveLength(1000);
});
