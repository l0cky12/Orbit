import { useEffect } from "react";
import { nameOf, stageOf, type RecordingChange } from "../../core/meeting-report";
import type { Meeting, OpenMeeting, Recordings } from "../../core/recordings";
import { createStore, useStore } from "../../lib/store";
import { troubleOf } from "../../native/bridge";
import { toast } from "../../ui/overlay-state";
import { createPolled } from "../../ui/polled";
import { ask } from "../dialogs/form";
import { closeMeeting } from "../pages/state";
import { refreshReminders } from "../reminders/client";
import { client } from "./client";

const LIVE_MS = 1_500;
const IDLE_MS = 5_000;

export const overview = createPolled<Recordings>(
  () => client.act({ kind: "overview" }),
  (value) => (value?.active ? LIVE_MS : IDLE_MS),
);

export type Loaded =
  | { readonly kind: "loading" }
  | { readonly kind: "gone" }
  | { readonly kind: "trouble"; readonly reason: string }
  | { readonly kind: "open"; readonly meeting: OpenMeeting };

const LOADING: Loaded = { kind: "loading" };
const GONE: Loaded = { kind: "gone" };

const meetings = createStore<{ readonly byId: Readonly<Record<string, Loaded>> }>({ byId: {} });
const keep = (id: string, loaded: Loaded) => meetings.set({ byId: { ...meetings.get().byId, [id]: loaded } });

/** Only the newest answer counts, so that a slow one cannot bring back a meeting that was deleted. */
const newest = new Map<string, symbol>();

async function load(id: string) {
  const mine = Symbol(id);
  newest.set(id, mine);
  const loaded = await client.open(id).then(
    (meeting): Loaded => (meeting ? { kind: "open", meeting } : GONE),
    (error: unknown): Loaded => ({ kind: "trouble", reason: troubleOf(error) }),
  );
  if (newest.get(id) !== mine) return;
  // What is on show stays readable while agentd restarts.
  if (loaded.kind === "trouble" && meetings.get().byId[id]?.kind === "open") return;
  keep(id, loaded);
}

const isSettled = (loaded: Loaded) => loaded.kind === "gone" || (loaded.kind === "open" && !["live", "writing"].includes(stageOf(loaded.meeting)));

/** One meeting with its words. It is read again until its report is there. */
export function useMeeting(id: string): Loaded {
  const loaded = useStore(meetings, ({ byId }) => byId[id] ?? LOADING);
  const settled = isSettled(loaded);
  useEffect(() => {
    let watching = true;
    let timer = 0;
    const read = async () => {
      await load(id);
      if (watching && !settled) timer = window.setTimeout(read, LIVE_MS);
    };
    void read();
    return () => {
      watching = false;
      clearTimeout(timer);
    };
  }, [id, settled]);
  return loaded;
}

/** Whether the change was made. A refusal is shown to the user. Asking twice does no harm, because each action names the state it wants. */
export async function change(action: RecordingChange): Promise<boolean> {
  try {
    await client.act(action);
  } catch (error) {
    toast(troubleOf(error));
    return false;
  } finally {
    await overview.refresh();
  }
  return true;
}

export async function writeReport(id: string) {
  if (await change({ kind: "writeReport", id })) await load(id);
}

async function remove(id: string) {
  if (!(await change({ kind: "remove", id }))) return;
  newest.delete(id);
  keep(id, GONE);
  closeMeeting(id);
  refreshReminders();
  toast("Meeting deleted");
}

export const askToDelete = (meeting: Pick<Meeting, "id" | "title" | "startedAt">) =>
  ask({
    title: `Delete “${nameOf(meeting)}”?`,
    text: "Its report, its transcript and the reminders linked to it will be deleted from this computer. You can’t undo this.",
    danger: true,
    confirm: "Delete meeting",
    onSubmit: () => void remove(meeting.id),
  });
