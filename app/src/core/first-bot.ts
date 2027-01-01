import type { Bot } from "./types";

/** What Skydocked opens when the Bot it wants is gone or archived. The sidebar shows the pinned Bots at the top. */
export function firstBot(bots: readonly Bot[]): Bot | undefined {
  const shown = bots.filter(({ hidden }) => !hidden);
  return shown.find(({ pinned }) => pinned) ?? shown[0] ?? bots[0];
}

/** Nobody can archive or delete a Bot that leaves no other one in sight, so that there is always one to talk to. */
export const isLastBot = (bots: readonly Bot[], botId: string) => !bots.some(({ id, hidden }) => id !== botId && !hidden);
