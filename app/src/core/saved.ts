import { byKind, flag, list, number, object, oneOf, record, text, type Parse } from "../lib/parse";
import { paths, type IconName } from "../lib/icon-paths";
import { vaultForm } from "./cards/vault-form";
import { pageCall } from "./pages";
import { EFFORTS, type Selection } from "./providers/types";
import { eventSchedule } from "./triggers/parse";
import { VOICE_SOURCES } from "./voice/voices";
import {
  COLORS, OUTCOMES, SHAPES,
  type App, type Bot, type Computer, type EventItem, type FileRef, type Item, type LibraryItem, type Picture, type NoteItem, QuestionItem, type Routine,
  type RoutineRun, type Step, type Suggestion, type Task, type TeammateMessage, type Voice,
} from "./types";

export interface SavedWorld {
  readonly bots: readonly Bot[];
  readonly conversations: Readonly<Record<string, readonly Item[]>>;
  readonly library: Readonly<Record<string, readonly LibraryItem[]>>;
  readonly apps: readonly App[];
  readonly runs?: readonly RoutineRun[];
}

const isIcon = (name: string): name is IconName => Object.hasOwn(paths, name);
const icon: Parse<IconName> = (input, path = "value") => {
  const name = text(input, path);
  if (!isIcon(name)) throw new Error(`${path} is not a known icon`);
  return name;
};
export const suggestions = list(object<Suggestion>({ icon, label: text }, {}));
/** Older sample Bots saved this one. It opened a form that is gone, and a click would now send it as a message. */
const savedSuggestions: Parse<readonly Suggestion[]> = (input, path) => suggestions(input, path).filter(({ label }) => label !== "Add to meeting");
const color = oneOf(COLORS);
const scene = oneOf(["coast", "berth", "dawn", "chart", "plan"]);
const sender = oneOf(["bot", "user"]);

const computer: Parse<Computer> = (input, path) => {
  const { state, label } = object<{ state: Computer["state"]; label?: string }>(
    { state: oneOf(["asleep", "awake"]) }, { label: text },
  )(input, path);
  return state === "awake" ? { state, label: label ?? "" } : { state };
};

const parseVoice = object<Voice>({ name: text, speed: number }, { source: (input) => VOICE_SOURCES.find((source) => source === input)!, id: text });
/** A source that this Skydocked does not know, from a newer one, must not make the Bots unreadable. */
const savedVoice: Parse<Voice> = (input, path) => {
  const { source, id, ...voice } = parseVoice(input, path);
  return source && id ? { ...voice, source, id } : voice;
};

/** Older versions, also on another device of the same account, mark one Bot as `primary`. It was always at the top. */
interface SavedBot extends Bot {
  readonly primary?: boolean;
}
const savedBot = object<SavedBot>(
  {
    id: text, name: text, shape: oneOf(SHAPES), color, preview: text, about: text, language: text, computer,
    routines: list(object<Omit<Routine, "health">>({ id: text, title: text, when: text, on: flag }, {
      event: eventSchedule, prompt: text, updatedAt: text, restrictedRead: flag, changeAlerts: flag, comparisonValue: text, nextRunAt: text,
    })),
    tasks: list(object<Task>({ title: text, step: text, progress: number }, {})),
    suggestions: savedSuggestions,
    voice: savedVoice,
  },
  {
    photo: (value) => typeof value === "string" && value.length <= 24000 && /^data:image\/jpeg;base64,\/9j\/[A-Za-z0-9+/]+=*$/.test(value) ? value : "",
    apps: record(flag), section: text, primary: flag, shared: flag, resting: flag, unread: flag, pinned: flag, hidden: flag,
    templateId: text, instructions: text, selection: object<Selection>({ provider: text, model: text }, { effort: oneOf(EFFORTS), account: text }),
  },
);
export const parseBot: Parse<Bot> = (input, path) => {
  const { primary, ...bot } = savedBot(input, path);
  if (bot.hidden) return { ...bot, pinned: false };
  return primary ? { ...bot, pinned: true } : bot;
};

const id = text;
const teammateMessage = object<TeammateMessage>({ to: text, priority: flag }, {});

export const item = byKind<Item>({
  time: object({ id, kind: oneOf(["time"]), label: text }, { at: number }),
  note: object<Omit<NoteItem, "failure">>({ id, kind: oneOf(["note"]), label: text }, {}),
  event: object<Omit<EventItem, "routine">>({ id, kind: oneOf(["event"]), icon, lead: text }, { detail: text, callId: text, working: flag }),
  text: object({ id, kind: oneOf(["text"]), from: sender, md: text }, { reaction: text, replyTo: text, author: text, turnId: text, replyable: flag, clarification: object({ prompt: text, labels: list(text) }, {}) }),
  question: object<Omit<QuestionItem, "card">>(
    { id, kind: oneOf(["question"]), title: text, options: list(text), state: oneOf(["open", "answered", "skipped"]) },
    { subtitle: text, multi: flag, other: flag, answer: list(number), otherText: text },
  ),
  tool: object(
    {
      id, kind: oneOf(["tool"]), title: text, app: icon, state: oneOf(["running", "done"]),
      steps: list(object<Step>({ label: text }, { detail: text, active: flag, done: flag })),
    },
    { took: text, blocked: flag, expanded: flag, at: number, teammateMessage, pageCall, draftCardId: text, policyReason: text, savesFact: flag, shared: object({ callId: text, text }, { replaced: text }) },
  ),
  approval: object(
    {
      id, kind: oneOf(["approval"]), app: text, icon, title: text, rule: text,
      state: oneOf(["open", "processing", "allowed", "denied", "stopped"]),
    },
    { calendar: object({ account: text, target: text, start: text, end: text, edit: flag }, {}), body: text, detail: text, vaultForm, always: flag, expanded: flag, at: number, teammateMessage, pageCall, callTurn: text, savesFact: flag },
  ),
  draft: object(
    { id, kind: oneOf(["draft"]), app: text, icon, title: text, body: text, action: text, state: oneOf(["open", "editing", "sent", "discarded"]) },
    { lead: text, leadValue: text },
  ),
  files: object(
    { id, kind: oneOf(["files"]), from: sender, items: list(object<FileRef>({ name: text, type: text }, { size: text, tone: color })) },
    {},
  ),
  images: object(
    { id, kind: oneOf(["images"]), from: sender, items: list(object<Picture>({ name: text, scene }, { pending: flag })) },
    {},
  ),
  meeting: object({ id, kind: oneOf(["meeting"]), meeting: text, text }, { catchUp: number }),
});

const libraryItem = object<LibraryItem>(
  { name: text, type: text, group: text, filter: oneOf(["files", "pages", "media"]) },
  { size: text, tone: color, scene },
);

export const parseCachedWorld = object<SavedWorld>(
  {
    bots: list(parseBot),
    conversations: record(list(item)),
    library: record(list(libraryItem)),
    apps: list(object<App>({ name: text, icon, note: text, on: flag }, {})),
  },
  {
    runs: list(object<RoutineRun>(
      { id: text, routineId: text, startedAt: number, outcome: oneOf(OUTCOMES) },
      { trigger: oneOf(["schedule", "manual", "event"]), reason: text, reply: text },
    )),
  },
);

export const parseWorld: Parse<SavedWorld> = (input, path = "world") => {
  const saved = parseCachedWorld(input, path);
  if (saved.bots.length === 0) throw new Error(`${path}.bots is empty`);
  return saved;
};
