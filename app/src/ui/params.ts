const query = new URLSearchParams(location.search);

const ms = Number(query.get("slow"));

export const params = {
  theme: query.get("theme"),
  layout: query.get("layout"),
  bot: query.get("bot"),
  quick: query.get("quick"),
  point: query.get("point"),
  selector: query.get("selector"),
  /** The number of the account that the desktop app opened this page for. */
  account: query.get("account") ?? "0",
  frozen: query.has("freeze"),
  demo: query.has("demo"),
  agentd: query.has("agentd"),
  onboarding: query.has("onboarding"),
  slow: Number.isFinite(ms) && ms > 0 ? ms : 0,
} as const;

export const showsSample = params.demo || params.frozen;
