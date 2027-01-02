import type { RecordingChange } from "../../core/meeting-report";
import type { OpenMeeting, Recordings } from "../../core/recordings";
import { sampleRecordings } from "../../core/sample-recordings";
import { agentdCall } from "../../native/agentd-call";
import { isNative, isWindows, selectClient, shell } from "../../native/bridge";
import { showsSample } from "../../ui/params";
import { mode } from "../../ui/session";

/** Skydocked for Windows and a shared Home record nothing. A browser on Windows can show an agentd on Linux. */
export const hasRecordings = mode.kind === "local" && !(isNative && isWindows());

interface RecordingsClient {
  act(action: RecordingChange): Promise<Recordings>;
  /** Null when the meeting is not on this computer, such as after it was deleted. */
  open(id: string): Promise<OpenMeeting | null>;
}

const desktop: RecordingsClient = {
  act: (action) => shell.recordings<Recordings>(action),
  async open(id) {
    try {
      return await shell.recordings<OpenMeeting>({ kind: "open", id });
    } catch (error) {
      if (typeof error === "object" && error !== null && "kind" in error && error.kind === "missing") return null;
      throw error;
    }
  },
};

function agentd(): RecordingsClient {
  const send = agentdCall("/v1/meetings");
  class NotHere extends Error {}
  const read = agentdCall("/v1/meetings", async (...request) => {
    const response = await fetch(...request);
    if (response.status === 404) throw new NotHere();
    return response;
  });
  const at = (id: string) => `/${encodeURIComponent(id)}`;
  return {
    act(action) {
      switch (action.kind) {
        case "overview":
          return send("GET", "");
        case "keepLocal":
          return send("PUT", "/settings", { keepLocal: action.on });
        case "stop":
          return send("POST", `${at(action.id)}/stop`, {});
        case "mute":
          return send("POST", `${at(action.id)}/mute`, { muted: action.on });
        case "local":
          return send("POST", `${at(action.id)}/local`, { local: action.on });
        case "writeReport":
          return send("POST", `${at(action.id)}/report`, {});
        case "remove":
          return send("DELETE", at(action.id));
        case "removeProfile":
          return send("DELETE", `/profiles${at(action.id)}`);
        default:
          return action satisfies never;
      }
    },
    async open(id) {
      try {
        return await read<OpenMeeting>("GET", at(id));
      } catch (error) {
        if (error instanceof NotHere) return null;
        throw error;
      }
    },
  };
}

function sample(): RecordingsClient {
  if (showsSample) sampleRecordings.showPast();
  return sampleRecordings;
}

export const client = selectClient<RecordingsClient>(desktop, sample, agentd);
