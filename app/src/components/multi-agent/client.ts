import type { Question, Settlement } from "../../core/question-card";
import { isNative, shell } from "../../native/bridge";
import type { TeamAction } from "../../native/roster";
import { refreshCreatedBots, refreshSettings } from "../../ui/session";

export type Activity = "idle" | "running" | "waiting_approval";

export interface Approval {
  readonly sessionId: string;
  readonly callId: string;
  readonly tool: string;
  readonly input: unknown;
  readonly reason: string;
  readonly form?: unknown;
}

/** A question or a message draft that waits for the user. */
export type WaitingCard = { readonly sessionId: string; readonly callId: string } & (
  | { readonly kind: "question"; readonly questions: readonly Question[] }
  | { readonly kind: "draft"; readonly draftId: string }
);

export interface RoomMessage {
  readonly seq: number;
  readonly requestId?: string;
  readonly id: string;
  readonly kind: "user" | "agent" | "note";
  readonly authorId: string | null;
  readonly authorName: string;
  readonly text: string;
  readonly at: string;
}

/** A turn of a Bot in the room, and the message of the user that it works on. */
export interface RoomRun {
  readonly sessionId: string;
  readonly turnId: string;
  readonly requestId: string;
  readonly status: Exclude<Activity, "idle">;
}

export interface RoomMember {
  readonly id: string;
  readonly name: string;
  readonly sessionId: string;
  readonly status: Activity;
  readonly turnId?: string;
  readonly asks?: true;
  /** An agentd from before this field leaves it out, and runs one turn at a time. */
  readonly runs?: readonly RoomRun[];
}

/** What the other Bots sent to the one that replies for the room. */
export interface RoomGather {
  readonly requestId: string;
  readonly speakerId: string;
  readonly waitingFor: readonly string[];
  readonly reports: readonly RoomMessage[];
}

export interface RoomSummary {
  readonly routing?: true;
  readonly id: string;
  readonly title: string;
  readonly createdAt: string;
  readonly members: readonly RoomMember[];
  /** Older daemons expose only speakerId, where null means Everyone. */
  readonly replyMode?: "auto" | "everyone" | "speaker";
  readonly speakerId?: string | null;
  readonly lastMessage: RoomMessage | null;
}

export interface Subagent {
  readonly id: string;
  readonly title: string;
  readonly status: "running" | "completed" | "failed" | "stopped";
  readonly sessionId: string;
  readonly result: string;
  readonly createdAt: string;
  readonly finishedAt: string | null;
  readonly activity: string;
  readonly approvals: readonly Approval[];
  /** An agentd from before this field leaves it out. */
  readonly cards?: readonly WaitingCard[];
}

export interface RoomView extends RoomSummary {
  readonly messages: readonly RoomMessage[];
  readonly gathers?: readonly RoomGather[];
  readonly approvals: readonly (Approval & { readonly agentId: string })[];
  readonly cards?: readonly (WaitingCard & { readonly agentId: string })[];
  readonly subagents: readonly Subagent[];
}

export interface RoomChange {
  readonly replyMode?: "auto" | "everyone";
  readonly title?: string;
  readonly members?: readonly string[];
}

export interface TeamClient {
  rooms(): Promise<RoomSummary[]>;
  room(id: string): Promise<RoomView>;
  createRoom(title: string, members: readonly string[]): Promise<RoomView>;
  updateRoom(id: string, change: RoomChange): Promise<RoomView>;
  setSpeaker(id: string, speaker: string | null): Promise<RoomView>;
  deleteRoom(id: string): Promise<void>;
  post(id: string, text: string, messageId: string): Promise<void>;
  stopTurn(sessionId: string, turnId: string): Promise<void>;
  stopRoom(id: string): Promise<void>;
  subagents(agentId: string): Promise<Subagent[]>;
  stopSubagent(id: string): Promise<void>;
  decide(sessionId: string, callId: string, allow: boolean): Promise<void>;
  settle(sessionId: string, callId: string, settlement: Settlement): Promise<void>;
  /** Null closes the form without an answer. */
  fillForm(sessionId: string, callId: string, values: Readonly<Record<string, string>> | null): Promise<void>;
}

/** A 404 from the routes of the rooms means an agentd that is older than they are. */
export const isMissing = (error: unknown) => typeof error === "object" && error !== null && "kind" in error && error.kind === "missing";

function desktopClient(): TeamClient {
  const call = <T>(action: TeamAction) => shell.multiAgent<T>(action);
  const room = async (action: TeamAction) => (await call<{ room: RoomView }>(action)).room;
  return {
    rooms: async () => {
      const { rooms, pendingBots, pendingSettings } = await call<{ rooms: RoomSummary[]; pendingBots?: boolean; pendingSettings?: boolean }>({ kind: "listRooms" });
      if (pendingBots) refreshCreatedBots();
      if (pendingSettings) refreshSettings();
      return rooms;
    },
    room: (id) => room({ kind: "readRoom", room: id }),
    createRoom: (title, members) => room({ kind: "createRoom", title, members }),
    updateRoom: (id, change) => room({ kind: "updateRoom", room: id, ...change }),
    setSpeaker: (id, speaker) => room({ kind: "setSpeaker", room: id, speaker }),
    deleteRoom: async (id) => void (await call({ kind: "deleteRoom", room: id })),
    post: async (id, text, messageId) => void (await call({ kind: "postToRoom", room: id, text, id: messageId })),
    stopTurn: (sessionId, turnId) => shell.stopRun({ sessionId, turnId }),
    stopRoom: async (id) => void (await call({ kind: "stopRoom", room: id })),
    subagents: async (agent) => (await call<{ subagents: Subagent[] }>({ kind: "listSubagents", agent })).subagents,
    stopSubagent: async (id) => void (await call({ kind: "stopSubagent", id })),
    decide: (sessionId, callId, allow) => shell.decideRun({ sessionId, callId, allow }),
    settle: (id, callId, settlement) => shell.settleQuestionCard({ id, isRun: true, callId, settlement }),
    fillForm: (conversation, callId, values) => shell.answerVaultForm({ conversation, isRun: true, callId, values }),
  };
}

/** Calls the page's own origin. The proxy that serves the page adds the Bearer token, so the page never holds it. */
export function httpClient(send: typeof fetch = (...request) => fetch(...request)): TeamClient {
  async function call<T>(method: string, path: string, body?: unknown): Promise<T> {
    const response = await send(path, {
      method,
      ...(body !== undefined && { headers: { "content-type": "application/json" }, body: JSON.stringify(body) }),
    });
    const answer = await response.json().catch(() => null);
    if (!response.ok || answer === null) {
      const message = answer?.error ?? `agentd gave no usable answer (HTTP ${response.status}). Check that it is running.`;
      throw Object.assign(new Error(message), response.status === 404 && { kind: "missing" });
    }
    return answer;
  }
  const at = encodeURIComponent;
  const room = async (method: string, path: string, body?: unknown) => (await call<{ room: RoomView }>(method, path, body)).room;
  return {
    rooms: async () => (await call<{ rooms: RoomSummary[] }>("GET", "/v1/rooms")).rooms,
    room: (id) => room("GET", `/v1/rooms/${at(id)}`),
    createRoom: (title, members) => room("POST", "/v1/rooms", { title, members }),
    updateRoom: (id, change) => room("PATCH", `/v1/rooms/${at(id)}`, change),
    setSpeaker: (id, speaker) => room("PATCH", `/v1/rooms/${at(id)}`, { speaker }),
    deleteRoom: async (id) => void (await call("DELETE", `/v1/rooms/${at(id)}`)),
    post: async (id, text, messageId) => void (await call("POST", `/v1/rooms/${at(id)}/messages`, { text, id: messageId })),
    stopTurn: async (sessionId, turnId) => void (await call("POST", `/v1/sessions/${at(sessionId)}/stop`, { turnId })),
    stopRoom: async (id) => void (await call("POST", `/v1/rooms/${at(id)}/stop`, {})),
    subagents: async (agent) => (await call<{ subagents: Subagent[] }>("GET", `/v1/subagents?agent=${at(agent)}`)).subagents,
    stopSubagent: async (id) => void (await call("POST", `/v1/subagents/${at(id)}/stop`, {})),
    decide: async (sessionId, callId, allow) =>
      void (await call("POST", `/v1/sessions/${at(sessionId)}/approvals/${at(callId)}`, { decision: allow ? "approve" : "deny" })),
    settle: async (sessionId, callId, settlement) =>
      void (await call("POST", `/v1/sessions/${at(sessionId)}/question-cards/${at(callId)}`, settlement)),
    fillForm: async (sessionId, callId, values) => {
      const form = `/v1/sessions/${at(sessionId)}/vault-forms/${at(callId)}`;
      await (values ? call("POST", form, { values }) : call("POST", `${form}/dismiss`));
    },
  };
}

/** The simulated browser page has no agentd, so nothing of this feature shows there. */
export const client: TeamClient | null = isNative ? desktopClient() : new URLSearchParams(location.search).has("agentd") ? httpClient() : null;
