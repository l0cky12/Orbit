import type { MeetingAction, Meetings, TabAction } from "../../core/meetings";
import { createStore } from "../../lib/store";
import { agentdCall } from "../../native/agentd-call";
import { isNative, isSimulated, isWindows, shell, troubleOf } from "../../native/bridge";
import { mode } from "../../ui/session";

/** The desktop app for Windows runs an agentd without Google Meet. A browser on Windows can show an agentd on Linux. */
export const localMeetings = mode.kind === "local" && !isSimulated && !(isNative && isWindows());

/** The desktop command and the same-origin agentd preview expose the same fixed actions. */
async function request<T>(bot: string, action: MeetingAction): Promise<T> {
  if (!localMeetings) throw new Error("Google Meet needs a local Bot in Skydocked for Linux.");
  if (isNative) return shell.meeting<T>(bot, action);
  const send = agentdCall("/v1/meetings/bots/" + encodeURIComponent(bot));
  switch (action.kind) {
    case "overview": return send("GET", "");
    case "signIn": return send("POST", "/sign-in", {});
    case "disconnect": return send("DELETE", "/profile");
    case "join": return send("POST", "/join", action.options);
    case "decide": return send("POST", "/" + encodeURIComponent(action.id) + "/decide", action.choice);
    case "privateTab": return send("POST", "/" + encodeURIComponent(action.id) + "/private-tab", { action: action.action });
    case "leave": return send("POST", "/" + encodeURIComponent(action.id) + "/leave", {});
    case "mute": return send("POST", "/" + encodeURIComponent(action.id) + "/mute", { muted: action.muted });
    case "skipSummary": return send("POST", "/" + encodeURIComponent(action.id) + "/skip-summary", {});
    case "notes": return send("GET", "/notes/" + encodeURIComponent(action.id));
    case "remove": return send("DELETE", "/notes/" + encodeURIComponent(action.id));
  }
}

interface State {
  data: Meetings | null;
  error: string;
  busy: boolean;
  revision: number;
}

/** Share one refresh loop between a Bot's header and its dialog. Idle Bots have no timer. */
export function trackMeetings(bot: string) {
  const state = createStore<State>({ data: null, error: "", busy: false, revision: 0 });
  let latest = 0;
  let timer: number | undefined;
  let watching = 0;
  let queued = false;
  const refresh = async (action: MeetingAction = { kind: "overview" }) => {
    if (state.get().busy) { queued = true; return; }
    const read = action.kind === "overview";
    const ticket = ++latest;
    clearTimeout(timer);
    if (!read) state.set({ busy: true, error: "" });
    try {
      const data = await request<Meetings>(bot, action);
      if (ticket === latest) state.set({ data, error: "", busy: false, revision: ticket });
    } catch (error) {
      // A stale decision or a lost response may already have changed the call.
      const data = !read ? await request<Meetings>(bot, { kind: "overview" }).catch(() => null) : null;
      if (ticket === latest) state.set({ ...(data && { data, revision: ticket }), error: troubleOf(error), busy: false });
    }
    if (ticket !== latest || !watching) return;
    if (queued) { queued = false; void refresh(); return; }
    const { data } = state.get();
    if (data?.active || data?.signingIn) timer = window.setTimeout(() => void refresh(), 1500);
  };
  // Restoring a long chat can mount many historical cards in one render.
  let scheduled = false;
  const sync = () => {
    if (scheduled) return;
    scheduled = true;
    queueMicrotask(() => { scheduled = false; if (watching) void refresh(); });
  };
  const watch = () => {
    watching++;
    sync();
    return () => {
      if (--watching === 0) clearTimeout(timer);
    };
  };
  // Keep tab pixels out of the shared meeting store, message history and model.
  const privateTab = (id: string, action: TabAction) =>
    request<{ visible: boolean; jpeg?: string }>(bot, { kind: "privateTab", id, action });
  return { state, watch, refresh, sync, privateTab, notes: (id: string) => request<{ notes: string; captions: string }>(bot, { kind: "notes", id }) };
}
