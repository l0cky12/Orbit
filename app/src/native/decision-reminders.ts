import type { DecisionCount } from "../core/decisions";
import type { AgentEvent } from "../core/agent-event";
import { draftCardIn } from "../core/cards/draft-send";
import type { Item } from "../core/types";
import { createStore } from "../lib/store";
import { shell } from "./bridge";

const HOUR = 60 * 60 * 1_000;

function affectsInbox(event: AgentEvent, items: readonly Item[]) {
  switch (event.kind) {
    case "waiting_approval":
    case "approval_decided":
      return true;
    case "turn_started":
      return event.card !== undefined;
    case "turn_ended":
      return event.status === "cancelled";
    case "tool_result":
      return draftCardIn(event).draftCardId !== undefined || items.some((item) =>
        (item.kind === "question" && item.card?.callId === event.callId) ||
        (item.kind === "approval" && item.id === event.callId && event.status !== "ok"),
      );
    default:
      return false;
  }
}

export function createDecisionReminders(read: () => Promise<readonly DecisionCount[]>) {
  const store = createStore<{ counts: readonly DecisionCount[]; snoozed: boolean }>({ counts: [], snoozed: false });
  let active = false;
  let wake: ReturnType<typeof setTimeout> | undefined;
  let version = 0;
  let reading = false;

  // A batch of settlements can arrive during a slow Home request. Follow it with one fresh count.
  function refresh() {
    if (!active || store.get().snoozed) return;
    version++;
    if (reading) return;
    reading = true;
    queueMicrotask(async () => {
      if (!active || store.get().snoozed) {
        reading = false;
        return;
      }
      const request = version;
      const counts = await read().catch(() => []);
      reading = false;
      if (request !== version) return refresh();
      store.set({ counts });
    });
  }

  function reset() {
    clearTimeout(wake);
    version++;
    store.set({ counts: [], snoozed: false });
    refresh();
  }

  return {
    store, refresh, reset,
    observe(events: readonly AgentEvent[], items: readonly Item[]) {
      if (active && !store.get().snoozed && events.some((event) => affectsInbox(event, items))) refresh();
    },
    setActive(next: boolean) {
      if (active === next) return;
      active = next;
      if (next) refresh();
      else {
        version++;
        store.set({ counts: [] });
      }
    },
    snooze() {
      version++;
      clearTimeout(wake);
      store.set({ counts: [], snoozed: true });
      wake = setTimeout(reset, HOUR);
    },
  };
}

export const decisionReminders = createDecisionReminders(() => shell.decisionCounts());
