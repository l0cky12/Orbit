import { createRunResults } from "../core/routine-results";
import type { Item, RoutineRun } from "../core/types";
import { announce } from "./overlay-state";
import { core, currentBot, itemsOf, native, view } from "./session";
import type { ChatNote, StartedRun } from "./state";

const NOTES = 50;
const TEXT_LIMIT = 20_000;
const LEADS = { completed: "Ran", failed: "Could not finish", stopped: "Stopped" } as const;

export function addNote(botId: string, note: Omit<ChatNote, "id">) {
  const { chatNotes } = view.get();
  const short = note.text.length > TEXT_LIMIT ? `${note.text.slice(0, TEXT_LIMIT)}…\n\nThe rest is in the run history.` : note.text;
  const notes = [...(chatNotes?.[botId] ?? []), { ...note, text: short, id: `note-${crypto.randomUUID()}` }];
  view.set({ chatNotes: { ...chatNotes, [botId]: notes.slice(-NOTES) } });
}

export function rememberRun(started: StartedRun) {
  const { startedRuns = [] } = view.get();
  if (!startedRuns.some(({ runId }) => runId === started.runId)) view.set({ startedRuns: [...startedRuns, started].slice(-NOTES) });
}

const leadOf = (run: RoutineRun | undefined) => (run && run.outcome in LEADS ? LEADS[run.outcome as keyof typeof LEADS] : LEADS.completed);

/** The message that a new note follows. */
export const lastItemOf = (botId: string) => itemsOf(botId).findLast(({ id }) => !id.startsWith("draft:"))?.id ?? "";

/** Puts the result of each run that the user started in the chat of its Bot. One window does this, so a result comes once. */
export function watchRunResults() {
  const check = createRunResults<StartedRun>({
    world: core.snapshot,
    started: () => view.get().startedRuns ?? [],
    openRun: (runId) => native?.openRun(runId),
    onResult({ botId, routineId, runId, title }, text) {
      const lead = leadOf(core.snapshot().runs.find(({ id }) => id === runId));
      view.set({ startedRuns: view.get().startedRuns?.filter((each) => each.runId !== runId) ?? [] });
      addNote(botId, { after: lastItemOf(botId), routineId, runId, title, lead, text });
      if (currentBot()?.id === botId) announce(`${lead} ${title}. ${text}`);
      else core.updateBot({ botId, patch: { unread: true } });
    },
  });
  core.subscribe(check);
  view.subscribe(check);
  check();
}

/** The chat with the notes of its routines, each after the message it followed, or last when that message is gone. */
export function withNotes(items: readonly Item[], notes: readonly ChatNote[], start: number): readonly Item[] {
  if (!notes.length) return items;
  const shown = [...items];
  const ids = new Set(items.map(({ id }) => id));
  const last = items.at(-1)?.id;
  for (const { id, after, routineId, runId, title, lead, text, ask } of notes.toReversed()) {
    const index = after ? shown.findIndex(({ id }) => id === (ids.has(after) ? after : last)) : start - 1;
    shown.splice(index + 1, 0,
      ...(ask ? [{ id: `${id}-ask`, kind: "text", from: "user", md: ask, replyable: false } as const] : []),
      { id: `${id}-line`, kind: "event", icon: "clock", lead, detail: title, routine: { id: routineId, ...(runId && { runId }) } },
      { id, kind: "text", from: "bot", md: text, replyable: false });
  }
  return shown;
}
