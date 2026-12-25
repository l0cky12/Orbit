import { useMemo } from "react";
import { CHIEF_OF_STAFF } from "../core/fresh";
import { createInterview } from "../core/interview";
import type { Item } from "../core/types";
import { useStore } from "../lib/store";
import { memoryService } from "./memories";
import { announce } from "./overlay-state";
import { onTrouble, uiStorage, useItems } from "./session";

export const interview = createInterview({
  storage: uiStorage,
  memory: memoryService,
  onSaid: (text) => announce(`${CHIEF_OF_STAFF.name}: ${text}`),
  onTrouble,
});

export const isInterviewing = (botId: string) => botId === CHIEF_OF_STAFF.id && interview.get().question !== null;

const NO_ITEMS: readonly Item[] = [];

export function useChatItems(botId: string): readonly Item[] {
  const items = useItems(botId);
  const asked = useStore(interview, (state) => (botId === CHIEF_OF_STAFF.id ? state.items : NO_ITEMS));
  return useMemo(() => (asked.length > 0 ? [...asked, ...items] : items), [asked, items]);
}

export const useQuestion = (botId: string) => useStore(interview, ({ question }) => (botId === CHIEF_OF_STAFF.id ? question : null));
