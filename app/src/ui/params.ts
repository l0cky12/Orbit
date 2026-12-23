const query = new URLSearchParams(location.search);

const ms = Number(query.get("slow"));

/**
 * Address options for development and the visual checks.
 * `freeze` stops all motion and ignores saved data, so a capture is repeatable. `slow` is the loading delay in ms.
 */
export const params = {
  theme: query.get("theme"),
  layout: query.get("layout"),
  bot: query.get("bot"),
  frozen: query.has("freeze"),
  slow: Number.isFinite(ms) && ms > 0 ? ms : 0,
} as const;
