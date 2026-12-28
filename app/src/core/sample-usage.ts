import type { UsageCall, Week } from "./usage";

export function sampleUsage({ days, today }: Week): UsageCall[] {
  const call = (
    day: number, tokens: number, source: UsageCall["source"], botId: string, via: "main" | "mini" | "router",
    routineId: string | null = null, routineName: string | null = null,
  ): UsageCall => ({
    at: days[Math.min(day, today)]!.toISOString(), tokens, source, botId, routineId, routineName,
    provider: via === "router" ? "openrouter" : "openai", model: via === "mini" ? "gpt-4.1-mini" : "gpt-4.1", estimated: false,
  });
  return [
    call(0, 80, "you", "marlow", "main"),
    call(0, 60, "bot", "quill", "router"),
    call(0, 30, "routine", "pip", "mini", "r1", "Morning brief"),
    call(1, 300, "you", "marlow", "main"),
    call(1, 90, "bot", "sprocket", "router"),
    call(1, 120, "routine", "quill", "mini", "r3", "Battery news digest"),
    call(1, 70, "bot", "pip", "main"),
    call(2, 45, "you", "pip", "main"),
    call(2, 65, "bot", "retired", "router"),
    call(2, 5, "routine", "retired", "main", "retired"),
    call(3, 100, "you", "fern", "main"),
    call(3, 35, "routine", "sprocket", "router", "r4", "Nightly dependency check"),
  ];
}
