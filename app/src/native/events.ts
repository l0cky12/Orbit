import { chatStatus, phraseFor, type ChatActivity } from "../lib/chat-status";
import { isNote, type HeldNote } from "../lib/chat-status/notes";
import { describePageTool, endedPageCall } from "../core/pages";
import type { AgentEvent } from "../core/agent-event";
import type { ApprovalItem, Item, Status, TextItem, ToolItem } from "../core/types";
import { appFormFields, vaultFormFields } from "../core/cards/vault-form";
import { oneLine, visible } from "../core/text";
import { draftCardIn } from "../core/cards/draft-send";
import { placeQuestionCard } from "./question-card";

export type { AgentEvent } from "../core/agent-event";

interface RequestStatus extends ChatActivity {
  messageId: string;
}

export interface Chat {
  /** Indexed messages shown in an existing row or as an event instead of a bubble. */
  readonly searchTargets: ReadonlyMap<string, string>;
  /** Progress notes by turn. A note shows only if its turn needs it. */
  readonly notes?: ReadonlyMap<string, HeldNote<TextItem>>;
  readonly active?: readonly RequestStatus[];
  readonly approvalOwners?: ReadonlyMap<string, string>;
  readonly items: readonly Item[];
  readonly turnId: string | null;
  readonly status: Status | null;
  readonly waiting: boolean;
  readonly lastAt: number;
}

export const emptyChat: Chat = { items: [], turnId: null, status: null, waiting: false, lastAt: 0, searchTargets: new Map() };

/** A live draft can still become a note. The longest of 222 recorded notes had 239 characters. */
const NOTE_LENGTH = 240;

const THINKING: Status = { state: "thinking", label: "Thinking" };
const WORKING: Status = { state: "working", label: "Working" };
const GAP_MS = 30 * 60_000;
const SHOWN_OUTPUT = 600;

const fieldOf = (input: unknown, name: string): string => {
  const value = typeof input === "object" && input !== null ? Reflect.get(input, name) : undefined;
  return Array.isArray(value) ? value.join(" ") : typeof value === "string" ? value : "";
};

function describe(tool: string, input: unknown): Pick<ToolItem, "title" | "app" | "pageCall" | "teammateMessage" | "savesFact"> {
  const pageTool = describePageTool(tool, oneLine(fieldOf(input, "title")));
  if (pageTool) return pageTool;
  const path = oneLine(fieldOf(input, "path"));
  switch (tool) {
    case "read_file":
      return { title: `Read ${path}`, app: "page" };
    case "list_files":
      return { title: path ? `List the files in ${path}` : "List files", app: "page" };
    case "write_file":
      return { title: fieldOf(input, "find") ? `Edit ${path}` : `Write ${path}`, app: "edit" };
    case "run_command":
      return { title: `Run ${oneLine([fieldOf(input, "program"), fieldOf(input, "args")].join(" ").trim())}`, app: "terminal" };
    case "remember":
    case "memory_write":
      if (typeof input === "object" && input !== null && Reflect.get(input, "share") === true) return { title: "Share a fact with all your Bots", app: "star", savesFact: true };
      return { title: "Remember this", app: "star" };
    case "draft_external_message":
      return { title: "Draft a message", app: "mail" };
    case "memory_forget":
      return { title: "Forget a saved fact", app: "star" };
    case "memory_recall":
      return { title: "Search memory", app: "star" };
    case "memory_look_up":
      return { title: "Look up where a saved fact came from", app: "star" };
    case "skill_list":
      return { title: "List skills", app: "page" };
    case "skill_load":
      return { title: `Read the skill ${oneLine(fieldOf(input, "slug"))}`, app: "page" };
    case "skill_save":
      return { title: `Save the skill ${oneLine(fieldOf(input, "slug"))}`, app: "edit" };
    case "skill_delete":
      return { title: `Delete the skill ${oneLine(fieldOf(input, "slug"))}`, app: "page" };
    case "weather_forecast":
      return { title: `Check the weather in ${oneLine(fieldOf(input, "city"))}`, app: "globe" };
    case "web_search":
      return { title: "Search the public web", app: "globe" };
    case "open_in_browser":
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
    case "join_meeting":
      return { title: `Join ${oneLine(fieldOf(input, "link"))}`, app: "calendar" };
    case "control_meeting": {
      const action = fieldOf(input, "action");
      return { title: action === "leave" ? "Leave the meeting" : action === "mute" ? "Stop answering in the meeting" : "Answer in the meeting again", app: "calendar" };
    }
    case "read_meeting_notes":
      return { title: "Read meeting notes", app: "calendar" };
    case "create_bot":
      return { title: `Create bot ${oneLine(fieldOf(input, "name"))}`, app: "bot" };
    case "read_settings":
      return { title: "Read the app settings", app: "gear" };
    case "change_setting":
    case "request_setting_change":
      return { title: "Change an app setting", app: "gear" };
    case "list_computers":
      return { title: "List cloud computers", app: "terminal" };
    case "connect_cloud":
      return { title: "Connect a cloud account", app: "shield" };
    case "use_cloud_computer":
      return { title: `Move a Bot to ${oneLine(fieldOf(input, "computer"))}`, app: "terminal" };
    case "create_cloud_computer":
      return { title: `Create the computer ${oneLine(fieldOf(input, "name"))}`, app: "terminal" };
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

function turnText({ seq, text, from, turnId }: Extract<AgentEvent, { kind: "turn_started" }>): Item {
  if (from?.kind === "teammate") return { id: `t${seq}`, kind: "text", from: "bot", author: from.id, md: text };
  if (from?.kind === "subagent") return { id: `ev${seq}`, kind: "event", icon: "bot", lead: `${ENDED[from.status]}:`, detail: from.title };
  if (from?.kind === "meeting") {
    const { meeting, catchUp } = from;
    if (!meeting) return { id: `t${seq}`, kind: "text", from: "bot", md: text };
    return { id: `t${seq}`, kind: "meeting", meeting, text, ...(catchUp !== undefined && { catchUp }) };
  }
  return userMessage(seq, text, turnId);
}

function userMessage(seq: number, text: string, turnId: string): TextItem {
  const [, replyTo, md] = QUOTE.exec(text) ?? [];
  const message = { id: `t${seq}`, kind: "text", from: "user", turnId } as const;
  return replyTo && md ? { ...message, md, replyTo } : { ...message, md: text };
}

const SHARED = /^Shared with all your Bots: (.+)(?:\nIt replaces: (.+))?/;

/** agentd starts the result of a shared fact with this line. */
function sharedFact(callId: string, output: string): Pick<ToolItem, "shared"> {
  const [, text, replaced] = SHARED.exec(output) ?? [];
  return text === undefined ? {} : { shared: { callId, text, ...(replaced !== undefined && { replaced }) } };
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

const endLabel = ({ status, reason }: { status: string; reason: string }) => (status === "cancelled" ? "Stopped" : `This turn failed. ${reason}`);

export function addEvents(chat: Chat, events: readonly AgentEvent[]): Chat {
  const drafts = new Map<string, TextItem>();
  const items = chat.items.filter(item => {
    if (item.kind !== "text" || !item.id.startsWith("draft:")) return true;
    drafts.set(item.id, item);
    return false;
  });
  const approvalOwners = new Map(chat.approvalOwners);
  let newTargets: Map<string, string> | undefined;
  const setTarget = (id: string, row: string) => (newTargets ??= new Map(chat.searchTargets)).set(id, row);
  const notes = new Map(chat.notes);
  const showNote = (owner: string) => {
    const note = notes.get(owner);
    if (!note) return;
    notes.delete(owner);
    items.push(note.row);
    setTarget(note.row.id, note.row.id);
  };
  const active = new Map(chat.active?.map(request => [request.turnId, request]));
  function track(id: string, text: string, seq: number, queued: boolean) {
    // A queued turn keeps its original bubble when execution starts.
    const messageId = active.get(id)?.messageId ?? `t${seq}`;
    active.set(id, { turnId: id, messageId, label: phraseFor(text), queued });
  }
  let { turnId, status, lastAt } = chat;

  let lookup = callLookup(items, events);
  const edit = <K extends CallKind>(id: string, kind: K, change: (item: Extract<Item, { kind: K }>) => Item) => {
    const at = lookup(id, kind);
    const item = items[at];
    if (item) items[at] = change(item as Extract<Item, { kind: K }>);
  };
  const approvalOf = (callId: string) =>
    items[lookup(callId, "approval")] as ApprovalItem | undefined;

  for (const event of events) {
    if (event.kind === "assistant_draft") {
      if (!active.has(event.turnId)) continue;
      const id = `draft:${event.turnId}`;
      if (event.text.length <= NOTE_LENGTH) drafts.delete(id);
      else drafts.set(id, { id, kind: "text", from: "bot", md: event.text });
      continue;
    }
    if (event.kind === "assistant_message" || event.kind === "turn_ended" || event.kind === "model_deferred" || event.kind === "request_rejected") {
      drafts.delete(`draft:${event.turnId ?? turnId}`);
    }
    const at = Date.parse(event.at);
    const before = status;
    let target: string | undefined;
    switch (event.kind) {
      case "chat_pending": {
        const message = userMessage(event.seq, event.text, event.turnId);
        if (event.notice !== undefined) {
          const { prompt, labels } = event.clarify ?? {};
          items.push({ ...message, replyable: false }, {
            kind: "text", id: `notice${event.seq}`, from: "bot", md: event.notice, replyable: false,
            ...(prompt && labels?.length && { clarification: { prompt, labels } }),
          });
        } else {
          items.push(message);
          track(event.turnId, event.text, event.seq, true);
        }
        break;
      }
      case "chat_cancel":
        active.delete(event.turnId);
        if (!active.size) status = null;
        items.push({ id: `end${event.seq}`, kind: "note", label: "Stopped" });
        break;
      case "turn_started": {
        if (at - lastAt > GAP_MS) {
          const label = new Date(at).toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" });
          items.push({ id: `time${event.seq}`, kind: "time", label, at });
        }
        const request = active.get(event.turnId);
        if (request?.queued) target = request.messageId;
        else {
          const item = turnText(event);
          items.push(item);
          target = item.id;
        }
        track(event.turnId, event.text, event.seq, false);
        turnId = event.turnId;
        status = THINKING;
        break;
      }
      case "limit_reached": {
        const who = event.limit.kind === "bot" ? "This Bot" : "This routine";
        items.push({ id: `limit${event.seq}`, kind: "note", label: `${who} reached its weekly limit. ${event.model} on this computer goes on.` });
        break;
      }
      case "review_started": {
        const request = active.get(event.turnId);
        if (request) active.set(event.turnId, { ...request, label: "Checking…" });
        break;
      }
      case "assistant_message": {
        const md = event.content.flatMap(({ type, text }) => (type === "text" && text?.trim() ? [text] : [])).join("\n\n");
        const owner = event.turnId ?? turnId ?? "";
        if (!md) {
          const note = notes.get(owner);
          if (note) notes.set(owner, { ...note, isLatest: false });
          break;
        }
        const item: TextItem = { id: `t${event.seq}`, kind: "text", from: "bot", md, ...(event.turnId && { turnId: event.turnId }) };
        if (isNote(event.content)) {
          notes.set(owner, { row: item, isLatest: true });
          const question = active.get(owner)?.messageId;
          target = question && ((newTargets ?? chat.searchTargets).get(question) ?? question);
        } else {
          notes.delete(owner);
          items.push(item);
        }
        break;
      }
      case "tool_call": {
        const request = event.turnId ? active.get(event.turnId) : undefined;
        if (request?.label === "Checking…") active.set(request.turnId, { ...request, label: "Working" });
        const about = describe(event.tool, event.input);
        if (event.access === "needs_approval" && event.policyReason === undefined) {
          const owner = event.turnId ?? turnId;
          const field = (name: string) => visible(fieldOf(event.input, name));
          const start = field("start");
          const end = field("end");
          const edit = event.tool === "mcp__orbit-calendar__update_event";
          const calendar = event.tool === "mcp__orbit-calendar__create_event" || (edit && (start || end));
          if (owner) approvalOwners.set(event.callId, owner);
          if (notes.get(owner ?? "")?.isLatest) showNote(owner ?? "");
          items.push({
            id: event.callId, kind: "approval", at, app: "This computer", icon: about.app, state: "open", title: about.title,
            detail: visible(JSON.stringify(event.input, null, 2)), rule: about.title, expanded: true, ...(event.task?.call && event.turnId && { callTurn: event.turnId }), ...(about.pageCall && { pageCall: about.pageCall }),
            ...(about.teammateMessage && { teammateMessage: about.teammateMessage }),
            ...(about.savesFact && { savesFact: true }),
            ...(calendar && { calendar: { account: field("account"), target: field("calendarId") || "primary", start, end, edit } }),
            ...vaultFormFields(event.tool, event.input),
          });
        } else if (event.access === "rejected") {
          items.push({ id: event.callId, kind: "tool", at, ...about, state: "done", took: "Blocked", steps: [] });
        } else {
          const policyReason = event.policyReason ?? (event.tool === "web_search" ? "Allowed as a public web search" : undefined);
          items.push({
            id: event.callId, kind: "tool", at, ...about, state: "running", steps: [{ label: "Waiting" }],
            ...(policyReason !== undefined && { policyReason }),
          });
        }
        break;
      }
      case "waiting_approval": {
        edit(event.callId, "approval", (item) => ({ ...item, body: event.reason, ...appFormFields(event.form) }));
        break;
      }
      case "approval_decided": {
        approvalOwners.delete(event.callId);
        edit(event.callId, "approval", (item) => ({ ...item, state: event.decision === "approve" ? "allowed" : "denied" }));
        status = THINKING;
        break;
      }
      case "tool_started": {
        const approval = approvalOf(event.callId);
        if (approval && !approval.vaultForm) {
          items.push({
            id: runOf(event.callId), kind: "tool", at, title: approval.title, app: approval.icon, state: "running", steps: RUNNING,
            ...(approval.pageCall && { pageCall: approval.pageCall }),
            ...(approval.teammateMessage && { teammateMessage: approval.teammateMessage }),
            ...(approval.savesFact && { savesFact: true }),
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
        approvalOwners.delete(event.callId);
        const finish = (item: ToolItem): ToolItem => ({
          ...item,
          ...draftCardIn(event),
          ...(item.savesFact && event.status === "ok" && sharedFact(event.callId, event.output)),
          state: "done",
          took: item.took ?? OUTCOME[event.status],
          ...(event.status === "denied" && item.took === "Blocked"
            ? { blocked: true, title: event.output.startsWith("Not run: the user set a rule") ? "Your rule blocks this action." : "This action is blocked.", steps: [] }
            : { steps: [{ label: shortened(event.output.trim()) || OUTCOME[event.status], done: event.status === "ok" }] }),
          ...endedPageCall(item.pageCall, event.status === "ok", event.output),
        });
        edit(event.callId, "tool", finish);
        edit(runOf(event.callId), "tool", finish);
        const approval = approvalOf(event.callId);
        if (approval?.calendar && approval.state === "allowed" && event.status !== "ok") {
          const label = event.status === "denied" ? "Calendar change blocked. Check availability again before saving." : "Calendar change unconfirmed. Check Google Calendar before trying again.";
          items.push({ id: `calendar-${event.seq}`, kind: "note", label });
        }
        const undecided = event.status === "cancelled" ? "stopped" : "denied";
        edit(event.callId, "approval", (item) => (item.state === "open" ? { ...item, state: undecided } : item));
        status = THINKING;
        break;
      }
      case "call_ended": {
        const minutes = Math.max(1, Math.round((Date.parse(event.endedAt) - Date.parse(event.startedAt)) / 60_000));
        items.push({ id: `call${event.seq}`, kind: "event", icon: "voice", lead: "Call", detail: `${minutes} min`, callId: event.callId });
        break;
      }
      case "call_task": {
        const at = items.findLastIndex((item) => item.kind === "event" && item.callId === event.callId);
        const row = items[at];
        if (row?.kind !== "event") break;
        items[at] = { ...row, working: true };
        active.set(event.turnId, { turnId: event.turnId, messageId: row.id, label: "Working on your call", queued: false });
        for (const item of items) if (item.kind === "approval" && item.state === "open" && item.callTurn === event.turnId) approvalOwners.set(item.id, event.turnId);
        turnId = event.turnId;
        break;
      }
      case "call_result": {
        const request = active.get(event.turnId);
        active.delete(event.turnId);
        notes.delete(event.turnId);
        const at = items.findIndex(({ id }) => id === request?.messageId);
        const row = items[at];
        if (row?.kind === "event" && ![...active.values()].some(({ messageId }) => messageId === row.id)) items[at] = { ...row, working: false };
        if (event.status !== "completed") items.push({ id: `end${event.seq}`, kind: "note", label: endLabel(event) });
        else if (event.text) items.push({ id: `t${event.seq}`, kind: "text", from: "bot", md: event.text });
        if (!active.size) status = null;
        break;
      }
      case "turn_ended":
        showNote(event.turnId ?? turnId ?? "");
        if (event.status !== "completed") {
          const failed = event.turnId ?? turnId;
          items.push({ id: `end${event.seq}`, kind: "note", label: endLabel(event), ...(event.access && { failure: { access: event.access, turnId: failed, at } }) });
        }
        active.delete(event.turnId ?? turnId ?? "");
        turnId = null;
        status = null;
        break;
    }
    const length = items.length;
    const row = placeQuestionCard(items, event) ?? target;
    if (row && row !== `t${event.seq}`) setTarget(`t${event.seq}`, row);
    // Removing a failed question shifts existing positions and frees a slot for the next tool.
    if (event.kind === "tool_result" && items.length < length) lookup = callLookup(items, events);
    // The bar of a voice call shows its own status, and no event here would end one.
    if (event.task?.call) status = before;
    lastAt = at;
  }

  items.push(...drafts.values());
  const searchTargets = newTargets ?? chat.searchTargets;
  const requests = [...active.values()];
  turnId = requests.at(-1)?.turnId ?? null;
  if (!turnId) return { items, turnId, status, waiting: false, lastAt, searchTargets };
  for (const [callId, owner] of approvalOwners) if (!active.has(owner)) approvalOwners.delete(callId);
  return {
    items, turnId, active: requests, lastAt, searchTargets, waiting: approvalOwners.size > 0,
    ...(notes.size && { notes }),
    ...(approvalOwners.size && { approvalOwners }),
    status: chatStatus(requests, new Set(approvalOwners.values())),
  };
}

export { describe as describeTool };
