import type { Item } from "../../core/types";
import { openMenu, type Anchor } from "../../ui/overlay-state";

export const openMessageMenu = (anchor: Anchor, _botId: string, _item: Item) => openMenu(anchor, []);
