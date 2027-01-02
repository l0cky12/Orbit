import type { AccessNeeded } from "./providers/types";
import type { VoiceSource } from "./voice/voices";
import type { IconName } from "../lib/icon-paths";
import type { VaultForm } from "./cards/vault-form";
import type { PageCall } from "./pages";
import type { Selection } from "./providers/types";
import type { QuestionCard } from "./question-card";
import type { EventSchedule } from "./triggers/types";

export const SHAPES = [
  "pebble", "clover", "trefoil", "petal", "ripple", "tile", "gem", "drop", "bean", "crest", "nova", "drift", "kite",
] as const;
export type Shape = (typeof SHAPES)[number];

export const COLORS = [
  "white", "brown", "red", "orange", "amber", "green", "teal", "blue", "purple", "pink", "grey",
] as const;
export type Color = (typeof COLORS)[number];

export type Scene = "coast" | "berth" | "dawn" | "chart" | "plan";

export interface RoutineHealth {
  readonly incident: "failing" | "reconnect" | "recovering" | null;
  readonly checkedAt: string | null;
  readonly blockedBy: string | null;
  readonly skipped: number;
  readonly through: number;
}

export interface Routine {
  readonly health?: RoutineHealth;
  readonly id: string;
  readonly updatedAt?: string;
  readonly title: string;
  readonly restrictedRead?: boolean;
  /** Saved separately for reviewed reads and whenever the instructions differ from the title. */
  readonly prompt?: string;
  /** Readable text. For a routine that events start it describes the event, and `event` holds the schedule. */
  readonly when: string;
  readonly on: boolean;
  readonly event?: EventSchedule;
  readonly changeAlerts?: boolean;
  readonly comparisonValue?: string;
  readonly nextRunAt?: string;
}

export const OUTCOMES = ["running", "waiting_approval", "completed", "stopped", "failed"] as const;

/** One pass of a routine. Its messages are the conversation stored under the run's own id, apart from the Bot's chat. */
export interface RoutineRun {
  readonly id: string;
  readonly routineId: string;
  /** Milliseconds since 1970. */
  readonly startedAt: number;
  readonly outcome: (typeof OUTCOMES)[number];
  /** Only agentd tells these; a run of the offline demo has none. */
  readonly trigger?: "schedule" | "manual" | "event";
  /** Why a stopped or failed run ended. */
  readonly reason?: string;
  /** The first line of the run's last reply. */
  readonly reply?: string;
}

export interface Task {
  readonly title: string;
  readonly step: string;
  readonly progress: number;
}

export interface Suggestion {
  readonly icon: IconName;
  readonly label: string;
}

export type Computer = { readonly state: "asleep" } | { readonly state: "awake"; readonly label: string };

export interface Voice {
  readonly name: string;
  readonly speed: number;
  /** Where the voice comes from and its id there. A Bot from before it had its own voice has neither. */
  readonly source?: VoiceSource;
  readonly id?: string;
}

export interface Look {
  readonly name: string;
  readonly shape: Shape;
  readonly photo?: string;
  readonly color: Color;
}

export const BOT_NAME_LIMIT = 40;
export const ABOUT_LIMIT = 400;
/** The limit that `agentd` sets. */
export const INSTRUCTIONS_LIMIT = 4000;

export interface Bot extends Look {
  readonly templateId?: string;
  readonly id: string;
  readonly preview: string;
  readonly about: string;
  readonly routines: readonly Routine[];
  readonly tasks: readonly Task[];
  readonly suggestions: readonly Suggestion[];
  readonly computer: Computer;
  readonly voice: Voice;
  readonly language: string;
  /** The apps this Bot was given or refused. Every other app follows `World.apps`. */
  readonly apps?: Readonly<Record<string, boolean>>;
  readonly instructions?: string;
  /** The model for the Bot's messages when the chat bar has no choice. Without it agentd uses its configured model. */
  readonly selection?: Selection | undefined;
  readonly section?: string;
  readonly shared?: boolean;
  readonly resting?: boolean;
  readonly unread?: boolean;
  readonly pinned?: boolean;
  readonly hidden?: boolean;
}

export type BotDraft = Look & Partial<Pick<Bot, "instructions" | "about" | "templateId" | "suggestions" | "voice">>;

export type BotPatch = Partial<
  Pick<Bot, "name" | "photo" | "shape" | "color" | "about" | "instructions" | "selection" | "voice" | "language" | "apps" | "pinned" | "hidden" | "unread">
>;

export type Sender = "bot" | "user";

export interface Step {
  readonly label: string;
  readonly detail?: string;
  readonly active?: boolean;
  readonly done?: boolean;
}

export interface FileRef {
  readonly name: string;
  readonly type: string;
  readonly size?: string;
  readonly tone?: Color;
}

export interface Picture {
  readonly name: string;
  readonly scene: Scene;
  readonly pending?: boolean;
}

interface ItemBase<Kind extends string> {
  readonly id: string;
  readonly kind: Kind;
}

export interface TimeItem extends ItemBase<"time"> {
  readonly label: string;
  /** Milliseconds since 1970. When present, `label` is only the time and the day is worked out on display. */
  readonly at?: number;
}

export interface NoteItem extends ItemBase<"note"> {
  readonly label: string;
  /** The turn failed until the user signs in or changes the key. */
  readonly failure?: { readonly access: AccessNeeded; readonly turnId: string | null; readonly at: number };
}

export interface EventItem extends ItemBase<"event"> {
  readonly icon: IconName;
  readonly lead: string;
  readonly detail?: string;
  /** A voice call. Its report opens on request. */
  readonly callId?: string;
  /** The Bot still works on something from this call. */
  readonly working?: boolean;
  /** The routine, and the run of it, that the line opens. */
  readonly routine?: { readonly id: string; readonly runId?: string };
}

export interface TextItem extends ItemBase<"text"> {
  readonly turnId?: string;
  readonly replyable?: boolean;
  readonly clarification?: { readonly prompt: string; readonly labels: readonly string[] };
  readonly from: Sender;
  readonly md: string;
  readonly reaction?: string;
  readonly replyTo?: string;
  readonly author?: string;
}

export interface QuestionItem extends ItemBase<"question"> {
  readonly title: string;
  readonly subtitle?: string;
  readonly options: readonly string[];
  readonly multi?: boolean;
  readonly other?: boolean;
  readonly state: "open" | "answered" | "skipped";
  readonly answer?: readonly number[];
  readonly otherText?: string;
  /** Only for a card of `ask_question` in agentd. The other fields then hold its first question. */
  readonly card?: QuestionCard;
}

export interface TeammateMessage {
  readonly to: string;
  readonly priority: boolean;
}

export interface ToolItem extends ItemBase<"tool"> {
  readonly policyReason?: string;
  readonly blocked?: boolean;
  readonly title: string;
  readonly app: IconName;
  readonly state: "running" | "done";
  readonly took?: string;
  readonly steps: readonly Step[];
  readonly draftCardId?: string;
  readonly expanded?: boolean;
  /** When the call was made, or when it started if it needed approval, in milliseconds since 1970. Data saved by an older version has none. */
  readonly at?: number;
  readonly pageCall?: PageCall;
  readonly teammateMessage?: TeammateMessage;
  /** This call can share a fact with every Bot. */
  readonly savesFact?: boolean;
  readonly shared?: SharedFact;
}

/** A fact that a Bot shared with all the others. `callId` is what Undo takes back. */
export interface SharedFact {
  readonly callId: string;
  readonly text: string;
  readonly replaced?: string;
}

export interface ApprovalItem extends ItemBase<"approval"> {
  readonly app: string;
  readonly icon: IconName;
  readonly state: "open" | "processing" | "allowed" | "denied" | "stopped";
  readonly title: string;
  readonly body?: string;
  readonly detail?: string;
  readonly rule: string;
  readonly calendar?: { account: string; target: string; start: string; end: string; edit: boolean };
  readonly vaultForm?: VaultForm;
  readonly always?: boolean;
  readonly expanded?: boolean;
  /** When the Bot asked, in milliseconds since 1970. Data saved by an older version has none. */
  readonly at?: number;
  readonly pageCall?: PageCall;
  readonly teammateMessage?: TeammateMessage;
  readonly savesFact?: boolean;
  /** The request on a voice call that asked. It becomes a request of the chat when the call is over. */
  readonly callTurn?: string;
}

export interface DraftItem extends ItemBase<"draft"> {
  readonly app: string;
  readonly icon: IconName;
  readonly state: "open" | "editing" | "sent" | "discarded";
  readonly title: string;
  readonly lead?: string;
  readonly leadValue?: string;
  readonly body: string;
  readonly action: string;
}

export interface FilesItem extends ItemBase<"files"> {
  readonly from: Sender;
  readonly items: readonly FileRef[];
}

export interface ImagesItem extends ItemBase<"images"> {
  readonly from: Sender;
  readonly items: readonly Picture[];
}

/** A card about a recorded call. The words of the call stay with the meeting, so that deleting it deletes them all. */
export interface MeetingItem extends ItemBase<"meeting"> {
  readonly meeting: string;
  /** What the chat says where no card can be drawn. It holds nothing from the call. */
  readonly text: string;
  /** The catch-up that the card shows. Without it the card shows the report. */
  readonly catchUp?: number;
}

export type Item =
  | TimeItem
  | NoteItem
  | EventItem
  | TextItem
  | QuestionItem
  | ToolItem
  | ApprovalItem
  | DraftItem
  | FilesItem
  | ImagesItem
  | MeetingItem;

type WithoutId<T> = T extends Item ? Omit<T, "id"> : never;
export type NewItem = WithoutId<Item>;

export interface LibraryItem {
  readonly name: string;
  readonly type: string;
  readonly group: string;
  readonly filter: "files" | "pages" | "media";
  readonly size?: string;
  readonly tone?: Color;
  readonly scene?: Scene;
}

export interface App {
  readonly name: string;
  readonly icon: IconName;
  readonly note: string;
  readonly on: boolean;
}

export type Mood = "idle" | "thinking" | "working" | "speaking" | "sleeping";

export interface Status {
  readonly state: Mood;
  readonly label: string;
  /** A request of this Bot waits for the approval of the user, also while another one runs. */
  readonly waiting?: true;
}

export type Conversation =
  | { readonly phase: "loading" }
  | { readonly phase: "ready"; readonly items: readonly Item[]; readonly searchTargets?: ReadonlyMap<string, string> };

/** Everything the agent side owns. A new object on every change, so a view can compare by identity. */
export interface World {
  readonly phase: "loading" | "ready";
  readonly bots: readonly Bot[];
  /** Every routine's runs, oldest first. */
  readonly runs: readonly RoutineRun[];
  readonly conversations: Readonly<Record<string, Conversation>>;
  readonly library: Readonly<Record<string, readonly LibraryItem[]>>;
  readonly apps: readonly App[];
  readonly status: Readonly<Record<string, Status>>;
}

/** `botId` names the conversation that holds the item: a Bot's own, or a routine run's. */
export interface ItemRef {
  readonly botId: string;
  readonly itemId: string;
}

export interface Send {
  readonly botId: string;
  readonly text: string;
  readonly replyTo?: string;
  readonly selection?: Selection;
  /** The skill the user picked in a menu for this message. */
  readonly skill?: string;
}

/**
 * The line between the interface and whatever runs the Bots. Milestone 2 has one implementation, the simulation in
 * mock.ts. Commands return at once and their effects arrive later through `subscribe`, the way a daemon would send them.
 */
export interface Core {
  snapshot(): World;
  subscribe(listener: () => void): () => void;

  load(): Promise<void>;
  open(botId: string): void;
  reset(): void | Promise<void>;

  send(message: Send): void;
  /** Takes a Bot's id, or a routine run's to end that run. */
  stop(id: string): void;
  chooseOption(choice: ItemRef & { option: number }): void;
  writeOther(entry: ItemRef & { text: string }): void;
  answer(ref: ItemRef): void;
  resolveApproval(decision: ItemRef & { allow: boolean }): void;
  /** `null` dismisses the form. A failure comes back to the card, so that the values are kept nowhere else. */
  answerVaultForm(answer: ItemRef & { values: Readonly<Record<string, string>> | null }): Promise<void>;
  setAlways(rule: ItemRef & { always: boolean }): void;
  setDraft(change: ItemRef & { state: DraftItem["state"] }): void;
  writeDraft(change: ItemRef & { body: string }): void;
  setExpanded(fold: ItemRef & { expanded: boolean }): void;
  react(reaction: ItemRef & { emoji: string | null }): void;
  endVoiceChat(botId: string): void;

  createBot(look: BotDraft): string;
  updateBot(change: { botId: string; patch: BotPatch }): void;
  /** Gives these Bots their sections and this order. The other Bots stay where they are, and a pinned Bot stays pinned. */
  arrangeBots(order: readonly { readonly id: string; readonly section: string }[]): void;
  deleteBot(botId: string): void | Promise<void>;
  saveRoutine(change: { botId: string; routine: Omit<Routine, "id"> & { id?: string } }): string | Promise<string>;
  deleteRoutine(routine: { botId: string; routineId: string; baseUpdatedAt?: string | undefined }): void | Promise<void>;
  /** Starts a run now. Does nothing while the routine's last run is still active. */
  runRoutine(routine: { botId: string; routineId: string }): void;
  removeLibraryItem(change: { botId: string; name: string }): void;
}
