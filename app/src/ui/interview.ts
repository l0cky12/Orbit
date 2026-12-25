import { useMemo } from "react";
import { CHIEF_OF_STAFF } from "../core/fresh";
import { createInterview } from "../core/interview";
import type { Item } from "../core/types";
import { useStore } from "../lib/store";
import { troubleOf } from "../native/bridge";
import { memoryService } from "./memories";
import { announce, toast } from "./overlay-state";
import { onTrouble, savedToDisk, uiStorage, useItems, view, withTextBack } from "./session";

export const interview = createInterview({
  storage: uiStorage,
  written: () => savedToDisk("interview"),
  memory: memoryService,
  onSaid: (text) => announce(`${CHIEF_OF_STAFF.name}: ${text}`),
  onSaving(answer) {
    const { drafts } = view.get();
    if (drafts[CHIEF_OF_STAFF.id]?.trim() === answer) view.set({ drafts: { ...drafts, [CHIEF_OF_STAFF.id]: "" } });
  },
  onRefused(answer, error) {
    view.set(withTextBack(CHIEF_OF_STAFF.id, answer));
    toast(troubleOf(error));
  },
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
