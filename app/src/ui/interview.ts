import { useMemo } from "react";
import { CHIEF_OF_STAFF } from "../core/fresh";
import { createInterview } from "../core/interview";
import type { Item } from "../core/types";
import { useStore } from "../lib/store";
import { isNative, shell, troubleOf } from "../native/bridge";
import { memoryService } from "./memories";
import { announce, toast } from "./overlay-state";
import { withNotes } from "./routine-results";
import { core, mode, onTrouble, savedToDisk, saveNow, uiStorage, useItems, useView, useWorld, view, withTextBack } from "./session";
import type { ChatNote, StartedRun } from "./state";

const nameNow = () => core.snapshot().bots.find(({ id }) => id === CHIEF_OF_STAFF.id)?.name ?? CHIEF_OF_STAFF.name;

function rename(name: string) {
  core.updateBot({ botId: CHIEF_OF_STAFF.id, patch: { name } });
  return saveNow();
}

/** The title of a session never changes, so agentd gets the name only when the disk has it. */
export async function nameBot(name: string) {
  if (!(await rename(name))) throw new Error("Skydocked could not save the name on this computer");
  if (isNative) await shell.openSession(CHIEF_OF_STAFF.id, name);
}

/** A name that the user gave the Bot in the meantime stays. */
export async function takeBack(name: string, before: string) {
  if (nameNow() === name) await rename(before);
}

export const interview = createInterview({
  storage: uiStorage,
  written: () => savedToDisk("interview"),
  memory: memoryService,
  async nameBot(name) {
    const before = nameNow();
    try {
      await nameBot(name);
    } catch (error) {
      await takeBack(name, before);
      throw error;
    }
  },
  onSaid: (text) => announce(`${nameNow()}: ${text}`),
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

/** A skipped interview can still be saving the Bot's name. A message sent before that would give agentd a name that can be refused. */
export function isInterviewing(botId: string) {
  const { question, saving } = interview.get();
  return botId === CHIEF_OF_STAFF.id && (question !== null || saving);
}

const NO_ITEMS: readonly Item[] = [];
const NO_NOTES: readonly ChatNote[] = [];
const NO_RUNS: readonly StartedRun[] = [];

export function useChatItems(botId: string): readonly Item[] {
  const items = useItems(botId);
  const asked = useStore(interview, (state) => (botId === CHIEF_OF_STAFF.id ? state.items : NO_ITEMS));
  const reports = useView(state => state.desktopReports?.[botId]);
  const notes = useView(state => state.chatNotes?.[botId] ?? NO_NOTES);
  const started = useView(state => state.startedRuns ?? NO_RUNS);
  const runs = useWorld(world => world.runs);
  return useMemo(() => {
    const noted = withNotes(asked.length > 0 ? [...asked, ...items] : items, notes, asked.length);
    const waiting = started.filter((run) => run.botId === botId && runs.some(({ id, outcome }) => id === run.runId && outcome === "waiting_approval"));
    const chat = waiting.length === 0 ? noted : [...noted, ...waiting.map(({ runId, routineId, title }): Item => (
      { id: `waiting-${runId}`, kind: "event", icon: "clock", lead: "Needs your answer", detail: title, routine: { id: routineId, runId } }
    ))];
    if (mode.kind !== "local" || !reports?.length) return chat;
    const shown = [...chat];
    for (const { id, after, task, answer } of reports.toReversed()) {
      const index = after ? shown.findIndex(item => item.id === after) : asked.length - 1;
      shown.splice(index + 1, 0,
        { id: id + "-task", kind: "text", from: "user", md: task, replyable: false },
        { id, kind: "text", from: "bot", md: answer, replyable: false });
    }
    return shown;
  }, [asked, items, reports, notes, started, runs, botId]);
}

export const useQuestion = (botId: string) => useStore(interview, ({ question }) => (botId === CHIEF_OF_STAFF.id ? question : null));
