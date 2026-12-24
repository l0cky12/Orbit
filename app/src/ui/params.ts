const query = new URLSearchParams(location.search);

const ms = Number(query.get("slow"));

export const params = {
  theme: query.get("theme"),
  layout: query.get("layout"),
  bot: query.get("bot"),
  quick: query.get("quick"),
  point: query.get("point"),
  frozen: query.has("freeze"),
  demo: query.has("demo"),
  onboarding: query.has("onboarding"),
  slow: Number.isFinite(ms) && ms > 0 ? ms : 0,
} as const;

/** The sample Bots and chats show only where somebody asked for them. */
export const showsSample = params.demo || params.frozen;
