const query = new URLSearchParams(location.search);

const ms = Number(query.get("slow"));

export const params = {
  theme: query.get("theme"),
  layout: query.get("layout"),
  bot: query.get("bot"),
  quick: query.get("quick"),
  point: query.get("point"),
  selector: query.get("selector"),
  voices: query.get("voices"),
  plain: query.has("plain"),
  voiceSettings: query.get("voice-settings"),
  frozen: query.has("freeze"),
  demo: query.has("demo"),
  agentd: query.has("agentd"),
  onboarding: query.has("onboarding"),
  slow: Number.isFinite(ms) && ms > 0 ? ms : 0,
} as const;

export const showsSample = params.demo || params.frozen;
