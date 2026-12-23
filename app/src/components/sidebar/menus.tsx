import type { Bot } from "../../core/types";
import { openMenu, type Anchor } from "../../ui/overlay-state";

export const openBotMenu = (anchor: Anchor, _bot: Bot) => openMenu(anchor, []);
