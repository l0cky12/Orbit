import { flushSync } from "react-dom";
import type { Bot, Routine } from "../../core/types";
import { troubleOf } from "../../native/bridge";
import { isMainWindow } from "../../native/documents";
import { focusComposer, writeMessage } from "../../ui/actions";
import { cancelDesktopMode } from "../../ui/desktop-chat";
import { toast } from "../../ui/overlay-state";
import { addNote, lastItemOf } from "../../ui/routine-results";
import { core, mode, view } from "../../ui/session";
import { changeIn, changePrefix, readChange } from "./change";
import { cancelSetup, hasExtras } from "./RoutineSetup";
import { confirmDeleteRoutine, openRoutines } from "./Routines";

/** The routine picked last for each Bot, because two routines can have one title. */
const picked = new Map<string, string>();
const saving = new Set<string>();

/** Quick Chat does not know the routines. */
export const changeInDraft = (bot: Bot, draft: string) => (isMainWindow ? changeIn(draft, bot.routines, picked.get(bot.id)) : null);

/** Names the routine in the message box. What the user had typed stays as the change. */
export function startChange(bot: Bot, routine: Routine) {
  if (view.get().recording) return toast("Finish dictating first");
  flushSync(() => {
    cancelDesktopMode(bot.id);
    cancelSetup(bot.id);
    const draft = view.get().drafts[bot.id] ?? "";
    const earlier = changeInDraft(bot, draft);
    picked.set(bot.id, routine.id);
    view.set({ drawer: null });
    writeMessage(bot.id, changePrefix(routine) + (earlier ? earlier.want : draft.trim()));
  });
  focusComposer();
  const field = document.getElementById("composer-input");
  if (field instanceof HTMLTextAreaElement) field.setSelectionRange(field.value.length, field.value.length);
}

export function cancelChange(botId: string, want: string) {
  writeMessage(botId, want);
  focusComposer();
}

/** Makes the change, and answers in the chat. Returns why not, and then the message stays in the box. */
export async function submitChange(bot: Bot, draft: string, { routine, want, problem }: NonNullable<ReturnType<typeof changeIn>>): Promise<string> {
  if (!routine) return problem;
  if (hasExtras(bot.id)) return "Remove attachments and replies before changing a routine.";
  const change = readChange(routine, want, mode.kind === "home");
  if (change.kind === "ask") return change.text;
  const clear = () => {
    if (view.get().drafts[bot.id] === draft) writeMessage(bot.id, "");
  };
  if (change.kind === "delete") {
    confirmDeleteRoutine(bot.id, routine, clear);
    return "";
  }
  if (change.kind === "review") {
    clear();
    openRoutines(bot.id, routine.id);
    return "";
  }
  if (saving.has(bot.id)) return "";
  saving.add(bot.id);
  try {
    await core.saveRoutine({ botId: bot.id, routine: change.routine });
  } catch (error) {
    return `Not changed. ${troubleOf(error)}`;
  } finally {
    saving.delete(bot.id);
  }
  clear();
  addNote(bot.id, {
    after: lastItemOf(bot.id), routineId: routine.id, title: change.routine.title, lead: "Changed routine", ask: draft.trim(), text: change.said,
  });
  return "";
}
