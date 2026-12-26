import { describePageTool, endedPageCall } from "../core/pages";
import type { Settlement } from "../core/question-card";
import type { ApprovalItem, Item, Status, TextItem, ToolItem } from "../core/types";
import { vaultFormFields } from "../core/cards/vault-form";
import { oneLine, visible } from "../core/text";
import { draftCardIn } from "../core/cards/draft-send";
import { placeQuestionCard } from "./question-card";

interface EventBase {
  readonly seq: number;
  readonly at: string;
}
interface CallEvent extends EventBase {
  readonly callId: string;
}

/** Who wrote the text of a turn, when it was not the user. */
type TurnSource =
  | { readonly kind: "teammate"; readonly id: string; readonly name: string }
  | { readonly kind: "subagent"; readonly id: string; readonly title: string; readonly status: "completed" | "failed" | "stopped" };

type ShownEvent =
  | (EventBase & { readonly kind: "turn_started"; readonly turnId: string; readonly text: string; readonly from?: TurnSource; readonly card?: Settlement & { readonly callId: string } })
  | (EventBase & { readonly kind: "assistant_message"; readonly content: readonly { readonly type: string; readonly text?: string }[] })
  | (CallEvent & {
      readonly kind: "tool_call";
      readonly tool: string;
      readonly input: unknown;
      readonly access: "safe" | "needs_approval" | "rejected";
    })
  | (CallEvent & { readonly kind: "waiting_approval"; readonly reason: string })
  | (CallEvent & { readonly kind: "approval_decided"; readonly decision: "approve" | "deny" })
  | (CallEvent & { readonly kind: "tool_started" })
  | (CallEvent & {
      readonly kind: "tool_result";
      readonly status: "ok" | "error" | "denied" | "interrupted" | "cancelled";
      readonly output: string;
    })
  | (EventBase & { readonly kind: "turn_ended"; readonly status: "completed" | "failed" | "cancelled"; readonly reason: string });

type HiddenEvent = EventBase & { readonly kind: "session_created" | "segment_started" | "request_rejected" };

export type AgentEvent = ShownEvent | HiddenEvent;

export interface Chat {
  readonly items: readonly Item[];
  readonly turnId: string | null;
  readonly status: Status | null;
  readonly waiting: boolean;
  readonly lastAt: number;
}

export const emptyChat: Chat = { items: [], turnId: null, status: null, waiting: false, lastAt: 0 };

const THINKING: Status = { state: "thinking", label: "Thinking" };
const WORKING: Status = { state: "working", label: "Working" };
const GAP_MS = 30 * 60_000;
const SHOWN_OUTPUT = 600;

const fieldOf = (input: unknown, name: string): string => {
  const value = typeof input === "object" && input !== null ? Reflect.get(input, name) : undefined;
  return Array.isArray(value) ? value.join(" ") : typeof value === "string" ? value : "";
};

function describe(tool: string, input: unknown): Pick<ToolItem, "title" | "app" | "pageCall" | "teammateMessage"> {
  const pageTool = describePageTool(tool, oneLine(fieldOf(input, "title")));
  if (pageTool) return pageTool;
  const path = oneLine(fieldOf(input, "path"));
  switch (tool) {
    case "read_file":
      return { title: `Read ${path}`, app: "page" };
    case "list_files":
      return { title: path ? `List the files in ${path}` : "List files", app: "page" };
    case "write_file":
      return { title: `Write ${path}`, app: "edit" };
    case "run_command":
      return { title: `Run ${oneLine([fieldOf(input, "program"), fieldOf(input, "args")].join(" ").trim())}`, app: "terminal" };
    case "remember":
    case "memory_write":
      return { title: "Remember this", app: "star" };
    case "draft_external_message":
      return { title: "Draft a message", app: "mail" };
    case "memory_forget":
      return { title: "Forget a saved fact", app: "star" };
    case "memory_recall":
      return { title: "Search memory", app: "star" };
    case "skill_list":
      return { title: "List skills", app: "page" };
    case "skill_load":
      return { title: `Read the skill ${oneLine(fieldOf(input, "slug"))}`, app: "page" };
    case "skill_save":
      return { title: `Save the skill ${oneLine(fieldOf(input, "slug"))}`, app: "edit" };
    case "skill_delete":
      return { title: `Delete the skill ${oneLine(fieldOf(input, "slug"))}`, app: "page" };
    case "browser_open":
      return { title: `Open ${oneLine(fieldOf(input, "url"))}`, app: "globe" };
    case "browser_read":
      return { title: "Read the open web page", app: "globe" };
    case "browser_click":
      return { title: `Click “${oneLine(fieldOf(input, "label"))}” on ${oneLine(fieldOf(input, "site"))}`, app: "globe" };
    case "browser_type":
      return { title: `Type in “${oneLine(fieldOf(input, "label"))}” on ${oneLine(fieldOf(input, "site"))}`, app: "globe" };
    case "browser_sign_in":
      return { title: `Sign in to ${oneLine(fieldOf(input, "site"))} with your saved login`, app: "globe" };
    case "browser_screenshot":
      return { title: "Take a picture of the open web page", app: "globe" };
    case "list_teammates":
      return { title: "List teammates", app: "people" };
    case "send_to_agent": {
      const to = oneLine(fieldOf(input, "to"));
      const priority = typeof input === "object" && input !== null && Reflect.get(input, "priority") === true;
      return { title: `Message ${to}`, app: "people", teammateMessage: { to, priority } };
    }
    case "read_transcript":
      return { title: `Read the chat of ${oneLine(fieldOf(input, "agent"))}`, app: "people" };
    case "spawn_subagent":
      return { title: `Start a worker: ${oneLine(fieldOf(input, "title"))}`, app: "bot" };
    case "check_subagent":
      return { title: "Check a worker", app: "bot" };
    case "message_subagent":
      return { title: "Message a worker", app: "bot" };
    case "stop_subagent":
      return { title: "Stop a worker", app: "bot" };
    default:
      return { title: `Use ${oneLine(tool)}`, app: "apps" };
  }
}

const shortened = (output: string) => (output.length > SHOWN_OUTPUT ? `${output.slice(0, SHOWN_OUTPUT)}…` : output);

const OUTCOME = {
  ok: "Done",
  error: "Failed",
  denied: "Denied",
  interrupted: "Interrupted",
  cancelled: "Stopped",
} as const;

const QUOTE = /^> (.+)\n\n([\s\S]+)$/;

const ENDED = { completed: "Worker finished", failed: "Worker failed", stopped: "Worker stopped" } as const;

function turnText({ seq, text, from }: Extract<AgentEvent, { kind: "turn_started" }>): Item {
  if (from?.kind === "teammate") return { id: `t${seq}`, kind: "text", from: "bot", author: from.id, md: text };
  if (from?.kind === "subagent") return { id: `ev${seq}`, kind: "event", icon: "bot", lead: `${ENDED[from.status]}:`, detail: from.title };
  return userMessage(seq, text);
}

function userMessage(seq: number, text: string): TextItem {
  const [, replyTo, md] = QUOTE.exec(text) ?? [];
  const message = { id: `t${seq}`, kind: "text", from: "user" } as const;
  return replyTo && md ? { ...message, md, replyTo } : { ...message, md: text };
}

const RUNNING = [{ label: "Running", active: true }];

const runOf = (callId: string) => `${callId}:run`;

type CallKind = "approval" | "tool";

function callLookup(items: readonly Item[], events: readonly AgentEvent[]) {
  // A live update usually touches just the tail. Avoid indexing for a single event.
  if (events.length < 2 || !events.some(({ kind }) => kind === "tool_started" || kind === "tool_result")) {
    return (id: string, kind: CallKind) => items.findLastIndex((item) => item.id === id && item.kind === kind);
  }

  // Only retain positions for IDs queried in this batch. A literal call ID can
  // also be another call's run ID, and approvals and tools match independently.
  const positions = new Map<string, Partial<Record<CallKind, number>>>();
  for (const event of events) {
    if (!("callId" in event) || event.kind === "tool_call") continue;
    positions.set(event.callId, {});
    if (event.kind === "tool_result") positions.set(runOf(event.callId), {});
  }

  // Edits preserve kind and ID. Catch up with appends before each lookup.
  let scanned = 0;
  return (id: string, kind: CallKind) => {
    while (scanned < items.length) {
      const item = items[scanned];
      if (item?.kind === "tool" || item?.kind === "approval") {
        const position = positions.get(item.id);
        if (position) position[item.kind] = scanned;
      }
      scanned++;
    }
    return positions.get(id)?.[kind] ?? -1;
  };
}

export function addEvents(chat: Chat, events: readonly AgentEvent[]): Chat {
  const items = [...chat.items];
  let { turnId, status, lastAt } = chat;

  const lookup = callLookup(items, events);
  const edit = <K extends CallKind>(id: string, kind: K, change: (item: Extract<Item, { kind: K }>) => Item) => {
    const at = lookup(id, kind);
    const item = items[at];
    if (item) items[at] = change(item as Extract<Item, { kind: K }>);
  };
  const approvalOf = (callId: string) =>
    items[lookup(callId, "approval")] as ApprovalItem | undefined;

  for (const event of events) {
    const at = Date.parse(event.at);
    switch (event.kind) {
      case "turn_started":
        if (at - lastAt > GAP_MS) {
          const label = new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
          items.push({ id: `time${event.seq}`, kind: "time", label, at });
        }
        items.push(turnText(event));
        turnId = event.turnId;
        status = THINKING;
        break;
      case "assistant_message": {
        const md = event.content.flatMap(({ type, text }) => (type === "text" && text?.trim() ? [text] : [])).join("\n\n");
        if (md) items.push({ id: `t${event.seq}`, kind: "text", from: "bot", md });
        break;
      }
      case "tool_call": {
        const about = describe(event.tool, event.input);
        if (event.access === "needs_approval") {
          items.push({
            id: event.callId, kind: "approval", at, app: "This computer", icon: about.app, state: "open", title: about.title,
            detail: visible(JSON.stringify(event.input, null, 2)), rule: about.title, expanded: true, ...(about.pageCall && { pageCall: about.pageCall }),
            ...(about.teammateMessage && { teammateMessage: about.teammateMessage }),
            ...vaultFormFields(event.tool, event.input),
          });
        } else if (event.access === "rejected") {
          items.push({ id: event.callId, kind: "tool", at, ...about, state: "done", took: "Blocked", steps: [] });
        } else {
          items.push({ id: event.callId, kind: "tool", at, ...about, state: "running", steps: [{ label: "Waiting" }] });
        }
        break;
      }
      case "waiting_approval":
        edit(event.callId, "approval", (item) => ({ ...item, body: event.reason }));
        break;
      case "approval_decided":
        edit(event.callId, "approval", (item) => ({ ...item, state: event.decision === "approve" ? "allowed" : "denied" }));
        status = THINKING;
        break;
      case "tool_started": {
        const approval = approvalOf(event.callId);
        if (approval && !approval.vaultForm) {
          items.push({
            id: runOf(event.callId), kind: "tool", at, title: approval.title, app: approval.icon, state: "running", steps: RUNNING,
            ...(approval.pageCall && { pageCall: approval.pageCall }),
            ...(approval.teammateMessage && { teammateMessage: approval.teammateMessage }),
          });
          status = WORKING;
        }
        edit(event.callId, "tool", (item) => {
          status = WORKING;
          return { ...item, steps: RUNNING };
        });
        break;
      }
      case "tool_result": {
        const finish = (item: ToolItem): ToolItem => ({
          ...item,
          ...draftCardIn(event),
          state: "done",
          took: item.took ?? OUTCOME[event.status],
          steps: [{ label: shortened(event.output.trim()) || OUTCOME[event.status], done: event.status === "ok" }],
          ...endedPageCall(item.pageCall, event.status === "ok", event.output),
        });
        edit(event.callId, "tool", finish);
        edit(runOf(event.callId), "tool", finish);
        const undecided = event.status === "cancelled" ? "stopped" : "denied";
        edit(event.callId, "approval", (item) => (item.state === "open" ? { ...item, state: undecided } : item));
        status = THINKING;
        break;
      }
      case "turn_ended":
        if (event.status !== "completed") {
          const label = event.status === "cancelled" ? "Stopped" : `This turn failed. ${event.reason}`;
          items.push({ id: `end${event.seq}`, kind: "note", label });
        }
        turnId = null;
        status = null;
        break;
    }
    placeQuestionCard(items, event);
    lastAt = at;
  }

  const waiting = turnId !== null && items.some((item) => item.kind === "approval" && item.state === "open");
  return { items, turnId, status: waiting ? { state: "idle", label: "Waiting for your approval" } : status, waiting, lastAt };
}

export { describe as describeTool };
