import { CHIEF_OF_STAFF } from "./fresh";
import type { Bot } from "./types";

/** The Bot that Skydocked opens on. A home from another device can hold no primary Bot. */
export const defaultBot = (bots: readonly Bot[]): Bot | undefined =>
  bots.find((bot) => bot.primary) ?? bots.find(({ id }) => id === CHIEF_OF_STAFF.id) ?? bots[0];
