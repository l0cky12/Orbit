import { nameOf } from "./providers/catalog";
import type { Overview } from "./providers/types";

export interface UsageCall {
  at: string;
  tokens: number | null;
  estimated: boolean;
  source: "you" | "routine" | "bot" | "unknown";
  botId: string | null;
  routineId: string | null;
  routineName: string | null;
  provider: string | null;
  model: string | null;
}

export function usageWeek(now: Date) {
  const today = (now.getDay() + 6) % 7;
  const monday = now.getDate() - today;
  const days = Array.from({ length: 7 }, (_, i) => new Date(now.getFullYear(), now.getMonth(), monday + i));
  return { days, today, start: days[0]!.toISOString(), end: new Date(now.getTime() + 1).toISOString() };
}

export type Week = ReturnType<typeof usageWeek>;
export type Grouping = "source" | "bot" | "routine" | "provider" | "model";
export interface UsageGroup {
  key: string;
  name: string;
  provider?: string | null;
  tokens: number;
  daily: number[];
}

const sources = { you: "You", routine: "Routines", bot: "Bot", unknown: "Unknown" };
const cliNames: Record<string, string> = {
  "claude-cli": "Claude CLI", "codex-cli": "Codex CLI", "grok-cli": "Grok CLI", "opencode-cli": "OpenCode CLI",
};

export function providerName(id: string | null, overview?: Overview | null) {
  if (!id) return "Unknown provider";
  return Object.hasOwn(cliNames, id) ? cliNames[id]! : nameOf(id, overview) ?? id;
}

function identify(call: UsageCall, by: Grouping, bots: ReadonlyMap<string, string>, overview?: Overview | null) {
  const { source, botId, routineId, routineName, provider, model } = call;
  switch (by) {
    case "source":
      return { key: source, name: sources[source] };
    case "bot":
      if (!botId) return { key: "unknown", name: "Unknown Bot" };
      if (!bots.has(botId)) return { key: "deleted", name: "Deleted Bots" };
      return { key: "bot:" + botId, name: bots.get(botId)?.trim() || "Unnamed Bot" };
    case "routine":
      if (source === "bot") return { key: "bot", name: "Bot to Bot" };
      if (source === "you") return { key: "none", name: "Not from a routine" };
      if (!routineId) return { key: "unknown", name: "Unknown routine" };
      if (routineName === null) return { key: "deleted", name: "Deleted routines" };
      return { key: "routine:" + routineId, name: routineName.trim() || "Unnamed routine" };
    case "provider":
      return { key: JSON.stringify(provider), name: providerName(provider, overview), provider };
    case "model":
      return { key: JSON.stringify([provider, model]), name: model || "Unknown model", provider };
  }
}

export function breakdown(
  calls: readonly UsageCall[], week: Week, bots: ReadonlyMap<string, string>, by: Grouping, filter?: string | null, overview?: Overview | null,
) {
  const groups = new Map<string, UsageGroup>();
  const daily = week.days.map(() => 0);
  let total = 0;
  let missing = 0;
  let estimated = false;
  for (const call of calls) {
    if (filter !== undefined && filter !== call.provider) continue;
    if (call.at < week.start || call.at >= week.end) continue;
    const at = Date.parse(call.at);
    const day = week.days.findLastIndex((date) => date.getTime() <= at);
    if (day < 0) continue;
    const { tokens } = call;
    if (tokens === null) {
      missing++;
      continue;
    }
    estimated ||= call.estimated;
    const identity = identify(call, by, bots, overview);
    const group = groups.get(identity.key) ?? { ...identity, tokens: 0, daily: week.days.map(() => 0) };
    group.tokens += tokens;
    group.daily[day]! += tokens;
    groups.set(identity.key, group);
    daily[day]! += tokens;
    total += tokens;
  }
  const rows = [...groups.values()];
  const order = Object.keys(sources);
  if (by === "source") rows.sort((a, b) => order.indexOf(a.key) - order.indexOf(b.key));
  else rows.sort((a, b) => b.tokens - a.tokens);
  const names = new Set<string>();
  const duplicates = new Set<string>();
  for (const { name } of rows) {
    if (names.has(name)) duplicates.add(name);
    names.add(name);
  }
  for (const row of rows) {
    if (by === "model" && filter === undefined) row.name += " · " + providerName(row.provider ?? null, overview);
    else if (duplicates.has(row.name)) row.name += " · " + row.key.slice(-6);
  }
  return { total, daily, groups: rows, estimated, missing };
}

export function summarizeGroups(groups: UsageGroup[]): UsageGroup[] {
  if (groups.length <= 9) return groups;
  const rest = groups.slice(8);
  const other = {
    key: "other",
    name: `Other (${rest.length.toLocaleString()})`,
    tokens: rest.reduce((sum, g) => sum + g.tokens, 0),
    daily: rest[0]!.daily.map((_, day) => rest.reduce((sum, g) => sum + g.daily[day]!, 0)),
  };
  return [...groups.slice(0, 8), other];
}
