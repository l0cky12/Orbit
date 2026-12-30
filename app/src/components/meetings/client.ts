import type { MeetingAction, Meetings, RecordMeeting } from "../../core/meetings";
import { speechEngine } from "../../core/voice/config";
import { createStore } from "../../lib/store";
import { agentdCall } from "../../native/agentd-call";
import { isNative, isSimulated, isWindows, shell, troubleOf } from "../../native/bridge";
import { mode } from "../../ui/session";
import { voiceOf } from "../../ui/voice";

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
    case "leave": return send("POST", "/" + encodeURIComponent(action.id) + "/leave", {});
    case "mute": return send("POST", "/" + encodeURIComponent(action.id) + "/mute", { muted: action.muted });
    case "skipSummary": return send("POST", "/" + encodeURIComponent(action.id) + "/skip-summary", {});
    case "notes": return send("GET", "/notes/" + encodeURIComponent(action.id));
    case "remove": return send("DELETE", "/notes/" + encodeURIComponent(action.id));
  }
}

/** A meeting is never sent to a speech service, also when dictation uses one. */
async function localEngine() {
  const voice = { ...voiceOf(), engine: "local" as const };
  if (voice.model) return speechEngine(voice);
  const { installed: [model] } = await shell.voiceStatus(speechEngine(voice));
  if (!model) throw new Error("Recording needs a speech model on this computer. Choose one in Settings under Voice.");
  return speechEngine({ ...voice, model });
}

interface State {
  data: Meetings | null;
  error: string;
  busy: boolean;
}

/** Share one refresh loop between a Bot's header and its dialog. Idle Bots have no timer. */
export function trackMeetings(bot: string) {
  const state = createStore<State>({ data: null, error: "", busy: false });
  let latest = 0;
  let timer: number | undefined;
  let watching = 0;
  const refresh = (action: MeetingAction = { kind: "overview" }) => run(() => request<Meetings>(bot, action), action.kind === "overview");
  const run = async (work: () => Promise<Meetings>, read = false) => {
    if (state.get().busy) return;
    const ticket = ++latest;
    clearTimeout(timer);
    if (!read) state.set({ busy: true, error: "" });
    try {
      const data = await work();
      if (ticket === latest) state.set({ data, error: "", busy: false });
    } catch (error) {
      if (ticket === latest) state.set({ error: troubleOf(error), busy: false });
    }
    if (ticket !== latest || !watching) return;
    const { data } = state.get();
    if (data?.active || data?.signingIn) timer = window.setTimeout(() => void refresh(), 1500);
  };
  const watch = () => {
    watching++;
    void refresh();
    return () => {
      if (--watching === 0) clearTimeout(timer);
    };
  };
  // The desktop app records and only sends the words to agentd, so these do not go through its meeting routes.
  const record = (options: RecordMeeting) => run(async () => shell.startMeetingRecording(bot, {
    ...options, engine: await localEngine(), microphones: voiceOf().microphones.map(({ id }) => id),
  }));
  const stopRecording = (id: string) => run(() => shell.stopMeetingRecording(bot, id));
  const muteRecording = (id: string, muted: boolean) => run(() => shell.muteMeetingRecording(bot, id, muted));
  return { state, watch, refresh, record, stopRecording, muteRecording, notes: (id: string) => request<{ notes: string; captions: string }>(bot, { kind: "notes", id }) };
}
