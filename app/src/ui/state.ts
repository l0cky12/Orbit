import type { Settlement } from "../core/question-card";
import { KITTEN_SPEAKERS, PACKS, SPEAKERS, type KittenSpeaker, type Speaker, type VoicePack } from "../core/voice/local-speech";
import { flag, list, number, object, oneOf, record, text, type Parse } from "../lib/parse";
import { QUICK_LAYOUTS, type QuickLayout } from "../native/bridge";
import { parseModelChoice } from "../core/providers/catalog";
import type { Plans } from "../core/providers/defaults";
import type { SetUp } from "../core/providers/readiness";
import type { ModelChoice } from "../core/providers/types";
import type { RoomPlace, SidebarLayout } from "../core/arrangement";
import type { Color } from "../core/types";
import { parseCleanup, type Cleanup } from "../core/voice/cleanup";
import type { CallMode, CallStatus } from "../core/voice/call";
import { parseVoice, type VoiceConfig } from "../core/voice/config";
import { SPEECH_PROVIDERS, type SpeechProvider } from "../core/voice/read-aloud";
import { VOICE_SOURCES, type VoiceSource } from "../core/voice/voices";
import type { DictationPhase } from "../native/dictation";

export const THEMES = ["system", "light", "dark"] as const;
export type Theme = (typeof THEMES)[number];

/** The three looks of the composer's model selector. One of them stays, so remove this list with the other two. */
export const SELECTORS = ["a", "b", "c"] as const;

export const ACCENTS = ["Bot color", "Red", "Orange", "Amber", "Green", "Teal", "Blue", "Purple", "Pink"] as const satisfies readonly ("Bot color" | Capitalize<Color>)[];
export type Accent = (typeof ACCENTS)[number];

/** Paints the border, the pointer and the pill of Computer Use. */
export const COMPUTER_USE_COLOR = "#8a42ff";

export const DENSITIES = ["cozy", "compact"] as const;
export type Density = (typeof DENSITIES)[number];

export const LANGUAGES = ["Follow system", "English", "Español", "Français", "Deutsch"] as const;

export const SORT = {
  by: ["Date", "Name"],
  order: ["Descending", "Ascending"],
  group: ["Time", "Type", "None"],
} as const;

/** The pages of the details panel. "activity" is the overview that the others open from. */
export const TABS = ["activity", "library", "browser", "routines", "skills"] as const;
export type Tab = (typeof TABS)[number];

export type Filter = "all" | "files" | "pages" | "media";

export interface Sort {
  readonly by: (typeof SORT.by)[number];
  readonly order: (typeof SORT.order)[number];
  readonly group: (typeof SORT.group)[number];
}

export interface Prefs {
  readonly accent: Accent;
  readonly density: Density;
  readonly language: (typeof LANGUAGES)[number];
  readonly sidebarWidth?: number;
  readonly detailsWidth?: number;
  readonly spelling: boolean;
  readonly wordWrap: boolean;
  readonly modifierSend: boolean;
  readonly chatShortcut: boolean;
  readonly login: boolean;
  readonly voiceOnPoint: boolean;
  readonly tray: boolean;
  readonly notify: boolean;
  readonly sound: boolean;
  readonly autoUpdate: boolean;
  readonly reads: boolean;
  readonly writes: boolean;
  readonly quickLayout?: QuickLayout;
  /** A hex color, such as #8a42ff. */
  readonly computerUseColor?: string;
  readonly model?: ModelChoice;
  /** A new Skydocked picks the model from the providers it finds, until the user picks one. A Skydocked from before this has no such note, and follows agentd. */
  readonly picksModel?: boolean;
  /** The automatic pick follows the plan. A Skydocked from before this keeps the pick it had. */
  readonly fitsPlan?: boolean;
  readonly setUp?: SetUp;
  readonly plans?: Plans;
  readonly favorites?: readonly string[];
  readonly voice?: VoiceConfig;
  readonly dictionary?: readonly string[];
  readonly cleanup?: Cleanup;
  readonly voicePack?: VoicePack;
  readonly speaker?: Speaker;
  readonly kittenSpeaker?: KittenSpeaker;
  readonly speech?: SpeechProvider;
  readonly voiceModel?: VoiceSource;
  /** Whether replies have a Play button. */
  readonly readAloud?: boolean;
  readonly offlineCalls?: boolean;
  /** Keeps speech recognition, a voice and the microphone ready between calls. The first call turns it on, unless the user turned it off. */
  readonly readyCalls?: boolean;
  /** The keys of the models that the picker leaves out. */
  readonly disabledModels?: readonly string[];
  readonly selector?: (typeof SELECTORS)[number];
  /** The random id for crash and health reports. It exists only while the user agrees to send them. */
  readonly telemetryId?: string;
}

export type Toggle = { [K in keyof Prefs]-?: Prefs[K] extends boolean ? K : never }[keyof Prefs];

export interface RoomPick {
  readonly start: number;
  readonly token: string;
  readonly id: string;
}

/** What a routine left in the chat of its Bot. It is shown there only, so it is no part of what the model reads. */
export interface ChatNote {
  readonly id: string;
  /** The message it follows, or "" at the start of the chat. */
  readonly after: string;
  readonly routineId: string;
  readonly title: string;
  readonly lead: string;
  readonly text: string;
  readonly runId?: string;
  /** What the user typed to change the routine. */
  readonly ask?: string;
}

/** A run that the user started with Run now, until its result is in the chat. */
export interface StartedRun {
  readonly botId: string;
  readonly routineId: string;
  readonly runId: string;
  readonly title: string;
}

export interface SavedView {
  readonly chatNotes?: Readonly<Record<string, readonly ChatNote[]>>;
  readonly startedRuns?: readonly StartedRun[];
  /** The Bots that send no notifications on this computer. */
  readonly mutedBots?: readonly string[];
  /** Local transcript only. No frames, in-flight requests or permissions survive a reload. */
  readonly desktopReports?: Readonly<Record<string, readonly { id: string; after: string; task: string; answer: string }[]>>;
  readonly theme: Theme;
  readonly compact: boolean;
  readonly details: boolean;
  readonly selected: string;
  readonly tab: Tab;
  readonly sort: Sort;
  readonly drafts: Readonly<Record<string, string>>;
  readonly replyTargets?: Readonly<Record<string, string>>;
  readonly roomPicks?: Readonly<Record<string, readonly RoomPick[]>>;
  readonly roomDrafts?: Readonly<Record<string, string>>;
  readonly roomOutbox?: readonly { roomId: string; id: string; text: string }[];
  readonly followUpAttempts?: Readonly<Record<string, { id: string; sessionId: string; text: string }>>;
  readonly hiddenSuggestions: readonly string[];
  readonly sidebar?: SidebarLayout;
  /** The changes of Bots that this file already holds, newest last, so a repeated one changes nothing. */
  readonly appliedChanges?: readonly string[];
  readonly prefs: Prefs;
}

export interface Find {
  readonly query: string;
  readonly index: number;
  readonly moved?: boolean;
}

export interface RoutineSetupState {
  readonly id: string;
  readonly request?: string;
  readonly saving?: boolean;
  readonly saved?: { title: string; when: string; settlement: Settlement };
}

export interface View extends SavedView {
  readonly routineSetups?: Readonly<Record<string, RoutineSetupState | undefined>>;
  readonly drawer: "sidebar" | "details" | null;
  readonly query: string;
  readonly filter: Filter;
  readonly expandedGroups: Readonly<Record<string, boolean>>;
  readonly find: Find | null;
  readonly replyTargets: Readonly<Record<string, string>>;
  readonly recording: "simulated" | DictationPhase | "cleaning" | null;
  readonly voiceChat: { readonly botId: string; readonly mode: CallMode; readonly speech: SpeechProvider } | null;
  readonly callStatus: CallStatus | "";
  readonly voiceMuted: boolean;
  /** The call fills the chat of its Bot. Otherwise it is a pill. */
  readonly callOpen: boolean;
  /** When the Bot began to listen, in milliseconds since 1970. */
  readonly callSince: number | null;
  readonly reading: { readonly id: string; readonly paused: boolean; readonly started: boolean } | null;
}

export const NO_CALL = { voiceChat: null, callStatus: "", voiceMuted: false, callOpen: false, callSince: null } as const;

export const firstView: SavedView = {
  theme: "dark",
  compact: false,
  details: true,
  selected: "marlow",
  tab: "activity",
  sort: { by: "Date", order: "Descending", group: "Time" },
  drafts: {},
  hiddenSuggestions: [],
  prefs: {
    accent: "Bot color", density: "cozy", language: "Follow system", spelling: true,
    wordWrap: true, modifierSend: false, chatShortcut: true, login: true,
    voiceOnPoint: false, tray: true, notify: true, sound: false, autoUpdate: true, reads: true, writes: false,
  },
};

/** Follows the opt-in model in infra/telemetry-worker/README.md: off deletes the id, and on again makes a new one. */
export const withTelemetry = ({ telemetryId: _, ...rest }: Prefs, on: boolean): Prefs =>
  on ? { ...rest, telemetryId: crypto.randomUUID() } : rest;

export const freshChat = {
  drawer: null,
  query: "",
  filter: "all",
  expandedGroups: {},
  find: null,
  recording: null,
  reading: null,
} satisfies Partial<View>;

export const savedPart = ({
  theme, compact, details, selected, tab, sort, drafts, replyTargets, roomPicks, roomDrafts, roomOutbox, followUpAttempts, hiddenSuggestions, sidebar, appliedChanges, prefs, desktopReports, chatNotes, startedRuns, mutedBots,
}: View): SavedView => ({
  // An older Skydocked refuses the whole file when it does not know the page.
  theme, compact, details, selected, tab: tab === "routines" || tab === "skills" ? "activity" : tab, sort, drafts, hiddenSuggestions, prefs,
  ...(desktopReports && { desktopReports }),
  ...(chatNotes && Object.keys(chatNotes).length && { chatNotes }),
  ...(startedRuns?.length && { startedRuns }),
  ...(mutedBots?.length && { mutedBots }),
  ...(sidebar && { sidebar }), ...(appliedChanges && { appliedChanges }), ...(followUpAttempts && { followUpAttempts }),
  ...(Object.keys(replyTargets).length && { replyTargets }),
  ...(roomPicks && Object.keys(roomPicks).length && { roomPicks }),
  ...(roomDrafts && Object.keys(roomDrafts).length && { roomDrafts }),
  ...(roomOutbox?.length && { roomOutbox }),
});

const parseColor: Parse<string> = (input) => (typeof input === "string" && /^#[0-9a-f]{6}$/.test(input) ? input : COMPUTER_USE_COLOR);
const parseDensity: Parse<Density> = (input, path) => (input === undefined ? firstView.prefs.density : oneOf(DENSITIES)(input, path));

export const parseView: Parse<SavedView> = object<SavedView>({
  theme: oneOf(THEMES),
  compact: flag,
  details: flag,
  selected: text,
  tab: oneOf(TABS),
  sort: object<Sort>({ by: oneOf(SORT.by), order: oneOf(SORT.order), group: oneOf(SORT.group) }, {}),
  drafts: record(text),
  hiddenSuggestions: list(text),
  prefs: object<Prefs>({
    accent: oneOf(ACCENTS), density: parseDensity, language: oneOf(LANGUAGES), spelling: flag,
    wordWrap: (input = firstView.prefs.wordWrap, path) => flag(input, path), modifierSend: flag, chatShortcut: flag, login: flag,
    voiceOnPoint: flag, tray: flag, notify: flag, sound: flag, autoUpdate: flag, reads: flag, writes: flag,
  }, {
    sidebarWidth: number,
    detailsWidth: number,
    quickLayout: oneOf(QUICK_LAYOUTS),
    computerUseColor: parseColor,
    model: parseModelChoice,
    picksModel: flag,
    fitsPlan: flag,
    setUp: object<SetUp>({ provider: text }, { model: text }),
    plans: record(text),
    favorites: list(text),
    voice: parseVoice,
    dictionary: list(text),
    cleanup: parseCleanup,
    voicePack: oneOf(PACKS),
    speaker: oneOf(SPEAKERS),
    kittenSpeaker: oneOf(KITTEN_SPEAKERS),
    speech: oneOf(SPEECH_PROVIDERS),
    voiceModel: oneOf(VOICE_SOURCES),
    readAloud: flag,
    offlineCalls: flag,
    readyCalls: flag,
    disabledModels: list(text),
    selector: oneOf(SELECTORS),
    telemetryId: text,
  }),
}, {
  sidebar: object<SidebarLayout>({
    sections: list(text), collapsed: list(text),
    rooms: list(object<RoomPlace>({ id: text, section: text, after: (input, path) => (input === null ? null : text(input, path)) }, {})),
  }, {}),
  appliedChanges: list(text),
  desktopReports: record(list(object({ id: text, after: text, task: text, answer: text }, {}))),
  chatNotes: record(list(object<ChatNote>({ id: text, after: text, routineId: text, title: text, lead: text, text }, { runId: text, ask: text }))),
  startedRuns: list(object<StartedRun>({ botId: text, routineId: text, runId: text, title: text }, {})),
  mutedBots: list(text),
  replyTargets: record(text),
  roomPicks: record(list(object<RoomPick>({ start: number, token: text, id: text }, {}))),
  roomDrafts: record(text),
  roomOutbox: list(object({ roomId: text, id: text, text }, {})),
  followUpAttempts: record(object({ id: text, sessionId: text, text }, {})),
});
