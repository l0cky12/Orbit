import type { HistorySlot } from "./home-history";
import type { LocalSpeech, VoicePack } from "../core/voice/local-speech";
import { Channel, invoke as send, isTauri, type InvokeArgs } from "@tauri-apps/api/core";
import { listen } from "@tauri-apps/api/event";
import { getCurrentWindow } from "@tauri-apps/api/window";
import type { BoxConnection, BoxHost, BoxNetwork, Detection, NewHost, Placement, ReviewedTarget } from "../core/boxes/types";
import type { BrowserRequest, BrowserSetup, BrowserView, SiteLogin, SiteLogins } from "../core/browser/types";
import type { BugReport, Progress, ReportDetails, Submission } from "../core/bug-report";
import type { BoxSpec, Cloud, CloudBoxConnection } from "../core/byo-boxes";
import type { CloudAction, CloudView } from "../core/cloud/types";
import type { CliLogin, CliProgram, Connector, ConnectorChange, NewConnector, Overview as ConnectorOverview } from "../core/connectors/types";
import type { Changes, Draft, DraftCard, GmailAction } from "../core/cards/draft-send";
import type { GoogleOverview, GoogleServiceId } from "../core/google/types";
import type { NewSlackWorkspace, SlackOverview, SlackTriggerChange, SlackTriggerDraft } from "../core/slack/types";
import type { FilePreview, LibraryFiles } from "../core/library/types";
import type { PreviewAnswer } from "../core/links";
import type { ReminderAction, Reminder, ReadSource, Choices } from "../core/reminders";
import type { RecordingAction, WantedRecording } from "../core/recordings";
import type { Memory, NewMemory, Trace } from "../core/memories/types";
import type { PageFile, PageFormat, PageShare, PageView } from "../core/pages";
import type { LocalAi, LocalAiRun } from "../core/local-ai";
import type { AccountAction, AccountAnswer, ApiProvider, Cli, Install, KeyStatus, Login, LoginMethod, NewAgent, OverviewAnswer, Selection } from "../core/providers/types";
import type { Settlement } from "../core/question-card";
import type { Market, MarketService, PackChange } from "../core/skills/packs";
import type { AccessChange, PulledSkills, Skill, SkillList, SkillReview, SkillText } from "../core/skills/types";
import type { EventLog, EventSchedule, TestResult } from "../core/triggers/types";
import type { RoutineHealth, RoutineRun } from "../core/types";
import type { UsageCall } from "../core/usage";
import type { LimitChange, UsageLimits } from "../core/usage-limits";
import type { ImportPreview, KeyTest, LoginCode, Saved, VaultCategory, VaultFields, VaultOverview } from "../core/vault";
import type { CleanupSetup, SpokenText } from "../core/voice/cleanup";
import type { CloudProvider, SpeechEngine } from "../core/voice/config";
import type { Microphone } from "../core/voice/microphones";
import type { CallInput, CallMode, CallReport, CallTurn, CallUpdate } from "../core/voice/call";
import type { HostedSpeech } from "../core/voice/read-aloud";
import type { Hardware } from "../core/voice/recommend";
import type { Listed } from "../core/voice/voices";
import { params } from "../ui/params";
import { forAccount, logged } from "./log";
import type { AgentEvent } from "./events";
import type { Enrollment, Snapshot } from "./preference-sync";
import type { HomeStatus, LoginDetails, Profile, ProfileBot } from "./home";
import type { TeamAction } from "./roster";
import type { OfferRef, RoutineReadAccess, Suggested, SuggestionDraft, SuggestionSettings, SuggestionTurn } from "./routine-offer";

const invoke = <T>(command: string, input?: InvokeArgs, headers?: Record<string, string>): Promise<T> =>
  logged(command, send<T>(command, input, forAccount(headers)));

/** The offline demo is the browser preview inside the desktop window, so it never reaches agentd or the saved conversations. */
export const isDemo = isTauri() && params.demo;
export const isNative = isTauri() && !isDemo;
export const isSimulated = !isNative && !params.agentd;
export const isWindows = () => /Windows NT/.test(navigator.userAgent);

export function selectClient<T>(desktop: T, sample: () => T, agentd: () => T): T {
  if (isNative) return desktop;
  return isSimulated ? sample() : agentd();
}

export type ChatFollowUps = { sessionId: string; paused: boolean; messages: { id: string; text: string; revision: string }[] };
export type MoveFollowUp = { sessionId: string; id: string; position: string; revision: string; text: string };
export type FollowUpAction =
  | { kind: "read" }
  | { kind: "enqueue"; id: string; text: string; selection?: Selection }
  | { kind: "edit"; id: string; text: string; revision: string }
  | { kind: "cancel"; id: string }
  | { kind: "setPaused"; paused: boolean };

export const QUICK_LAYOUTS = ["palette", "panel", "card", "strip"] as const;
export type QuickLayout = (typeof QUICK_LAYOUTS)[number];

/** Where the pointer is, in CSS pixels. */
interface Point {
  readonly x: number;
  readonly y: number;
}

export interface DroppedFile {
  readonly name: string;
  readonly size: number;
  readonly data: Blob | null;
}

export interface PickerUpload {
  readonly pickedIndex: number;
  readonly pickedBatch: { readonly id: string; readonly count: number } | undefined;
}

/** In `snippet`, every second part is a match. */
export type FoundMessages = {
  readonly hits: readonly { readonly botId: string; readonly seq: number; readonly snippet: readonly string[] }[];
  readonly total: number;
};

export type FollowUpdate =
  | { readonly kind: "opening"; readonly lastSeq: number }
  | { readonly kind: "events"; readonly events: readonly AgentEvent[]; readonly live?: LiveEvents }
  | { readonly kind: "disconnected" }
  | { readonly kind: "cleared" };

export interface LiveEvents {
  readonly sessionId: string;
  readonly after: number;
}

export type TimedSchedule =
  | { readonly kind: "cron"; readonly expression: string; readonly timezone?: string }
  | { readonly kind: "interval"; readonly everySeconds: number };
export type Schedule = TimedSchedule | EventSchedule;

export interface RoutineChange {
  readonly baseUpdatedAt?: string;
  readonly title?: string;
  readonly prompt?: string;
  readonly schedule?: Schedule;
  readonly paused?: boolean;
  readonly changeAlerts?: boolean;
}

export interface AgentRoutine {
  readonly health?: RoutineHealth;
  readonly id: string;
  readonly updatedAt?: string;
  readonly restrictedRead?: boolean;
  /** Null for a routine that was made outside Skydocked. */
  readonly botId: string | null;
  readonly title: string;
  readonly prompt: string;
  readonly schedule: Schedule;
  readonly paused: boolean;
  readonly changeAlerts?: boolean;
  readonly comparisonValue?: string;
  readonly nextRunAt?: string;
}

export interface AgentRun {
  /** The id of the turn. */
  readonly id: string;
  readonly routineId: string;
  readonly sessionId: string;
  readonly startedAt: string;
  readonly outcome: RoutineRun["outcome"];
  readonly trigger: NonNullable<RoutineRun["trigger"]>;
  readonly reason: string;
  readonly reply: string;
  readonly alertGeneration?: string;
}

export interface Listing {
  readonly routines: readonly AgentRoutine[];
  readonly runs: readonly AgentRun[];
}

export interface BotLine {
  readonly id: string;
  readonly name: string;
  readonly status: string;
  readonly waiting: boolean;
  readonly unread: boolean;
}

export interface Desktop {
  readonly layout: QuickLayout;
  readonly tray: boolean;
  readonly shortcut: boolean;
  readonly bots: readonly BotLine[];
}

/** The part of a picture that one monitor fills, in fractions of the picture. */
export interface Region {
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
}

export interface Notice {
  readonly threadId: string;
  readonly title: string;
  readonly body: string;
  readonly sound: boolean;
}

export type ShortcutState =
  | { readonly state: "off" | "asking" }
  | { readonly state: "bound"; readonly trigger: string }
  | { readonly state: "unavailable"; readonly reason: string };

export type AgentdState =
  | { readonly state: "connecting" }
  | { readonly state: "connected"; readonly url: string }
  | { readonly state: "unavailable"; readonly reason: string };

export interface DesktopStatus {
  readonly agentd: AgentdState;
  readonly shortcut: ShortcutState;
  readonly trayShown: boolean;
  readonly notifications: string | null;
  readonly hyprland: {
    readonly version: string | null;
    readonly scales: readonly number[];
    readonly shortcut: string | null;
    readonly example: string;
  } | null;
  /** Null when the login entry cannot be read. */
  readonly openAtLogin: boolean | null;
}

export type ReleaseChannel = "stable" | "nightly";

export interface UpdateOffer {
  readonly version: string;
  /** Plain text or Markdown, written by whoever published the release. */
  readonly notes: string;
  readonly date: string | null;
}

export interface UpdateProgress {
  readonly done: number;
  readonly total: number | null;
}

export type UpdateTrouble = "unconfigured" | "unpublished" | "offline" | "signature" | "busy" | "changed" | "failed";

export interface UpdateProblem {
  readonly kind: UpdateTrouble;
  readonly message: string;
}

export interface VoiceStatus {
  readonly engine: { readonly state: "ready" | "missing"; readonly detail: string };
  /** The ids of the downloaded models. */
  readonly installed: readonly string[];
}

export interface DownloadProgress {
  readonly done: number;
  readonly total: number;
}

/** A model of the catalog, or a whisper.cpp file that stays where it is. */
export type AdoptedModel = { readonly model: string } | { readonly file: string };

export interface SpeechProvider {
  readonly id: CloudProvider;
  readonly model: string;
  readonly key: KeyStatus | null;
}

export type ToolRuleChoice = "allow" | "ask" | "deny";
export type PermissionChoice = ToolRuleChoice | "auto";
export interface PermissionSettings {
  readonly botBlocks?: Record<string, string[]>;
  mode: "auto" | "run";
  askFirst: string[];
  neverAsk: string[];
  neverAllow: string[];
  reviewer?: { provider: string; model: string } | null | undefined;
  readonly inheritedReviewer?: { provider: string; model: string };
  computer: PermissionChoice;
  groups: Record<string, PermissionChoice>;
  routeThroughComputer: boolean;
  certs: string[];
  routeActive: boolean;
  cloud: boolean;
}
export interface AppToolChange {
  actions: { name: string; readOnly: boolean; previous: ToolRuleChoice | null }[];
  rule: "allow" | "deny" | null;
}
export interface ToolRule {
  readonly readOnly?: boolean;
  readonly name: string;
  readonly description: string;
  readonly available: boolean;
  readonly default: "allow" | "ask";
  readonly reason: string;
  readonly rule: ToolRuleChoice | null;
  readonly allowRefused: string | null;
}
export type CalendarSlot = { start: string; end: string };
export type CalendarPreview = CalendarSlot & {
  token: string; expires: number; calendars: string[]; zone: string; guests: string[]; previousGuests: string[];
  title?: string; description?: string; location?: string;
  previous?: CalendarSlot; overlaps: CalendarSlot[]; alternative?: CalendarSlot;
};
export type HistoryFormat = "csv" | "json";

export const troubleOf = (error: unknown): string =>
  typeof error === "object" && error !== null && "message" in error ? String(error.message) : String(error);

export const isUnreachable = (error: unknown): boolean =>
  typeof error === "object" && error !== null && "kind" in error && error.kind === "unreachable";

/** When the custom protocol of Tauri is blocked, bytes arrive as a JSON array. */
const bytesOf = (raw: ArrayBuffer | number[]) => (raw instanceof ArrayBuffer ? raw : new Uint8Array(raw).buffer);

function channelTo<T>(run: (message: T) => void) {
  const channel = new Channel<T>();
  channel.onmessage = run;
  return channel;
}

async function subscribe(command: "follow" | "follow_run", target: { botId: string } | { sessionId: string }, onUpdate: (update: FollowUpdate) => void) {
  const subscription = await invoke<string>(command, { ...target, updates: channelTo(onUpdate) });
  return () => invoke<void>("unfollow", { subscription });
}

interface Arrival {
  readonly resolve: (file: DroppedFile) => void;
  chunks: Blob[] | null;
}

const arriving = new Map<number, Arrival>();
let arrivals: Promise<unknown> | undefined;

function waitForFile(id: number): Promise<DroppedFile> {
  return new Promise((resolve) => arriving.set(id, { resolve, chunks: [] }));
}

export function decodeChunk(data: string, type = "") {
  const binary = atob(data);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
  return new Blob([bytes], { type });
}

/** It keeps listening when the chat changes, because a file can arrive after that. Quick Chat stays out, because Tauri runs an event in each window that listens for its name. */
const listenForArrivals = (target: string) =>
  arrivals ??= params.quick !== null ? Promise.resolve() : Promise.all([
    listen<{ id: number; data: string }>("file-chunk", ({ payload: { id, data } }) => {
      const file = arriving.get(id);
      if (!file?.chunks) return;
      try {
        file.chunks.push(decodeChunk(data));
      } catch {
        file.chunks = null;
      }
    }, { target }),
    listen<{ id: number; name: string; size: number; ok: boolean }>("file-read", ({ payload: { id, name, size, ok } }) => {
      const file = arriving.get(id);
      if (!file) return;
      arriving.delete(id);
      const data = ok && file.chunks ? new Blob(file.chunks) : null;
      file.resolve({ name, size, data: data?.size === size ? data : null });
    }, { target }),
  ]);

export function listenForFiles(isTarget: (at: Point) => boolean, mark: (over: boolean) => void, drop: (files: Promise<DroppedFile>[]) => void) {
  const target = getCurrentWindow().label;
  let hasFiles = false;
  const move = (event: string) =>
    listen<{ position: Point; paths?: string[] }>(event, ({ payload: { position, paths } }) => {
      if (paths) hasFiles = paths.some((path) => path.startsWith("/"));
      mark(hasFiles && isTarget(position));
    }, { target });
  const listening = listenForArrivals(target).then(() => Promise.all([
    move("tauri://drag-enter"),
    move("tauri://drag-over"),
    listen("tauri://drag-leave", () => mark(false), { target }),
    listen<Point & { readonly ids: readonly number[] }>("files-dropped", ({ payload: { x, y, ids } }) => {
      mark(false);
      if (ids.length && isTarget({ x, y })) drop(params.quick !== null ? [] : ids.map(waitForFile));
    }, { target }),
  ]));
  return () => void listening.then((stops) => stops.forEach((stop) => stop()));
}

export const shell = {
  history: (session: string, change?: HistorySlot) => invoke<HistorySlot>("home_history", { session, change }),
  syncStatus: () => invoke<Enrollment | null>("home_sync_status", {}),
  sync: (session: string, snapshot?: Snapshot) => invoke<unknown>("home_sync", { session, snapshot }),
  repairSync: () => invoke<void>("home_repair_sync", {}),
  disconnectSync: (session: string) => invoke<void>("home_disconnect", { session }),
  homeStatus: () => invoke<HomeStatus>("home_status", {}),
  homeMoveFollowUps: () => invoke<{ messages: MoveFollowUp[] }>("home_move_follow_ups", {}),
  cancelMoveFollowUp: ({ position, revision }: Pick<MoveFollowUp, "position" | "revision">) =>
    invoke<{ messages: MoveFollowUp[] }>("home_move_follow_ups", { cancel: { position, revision } }),
  homeLogin: (details: LoginDetails) => invoke<void>("home_login", { ...details }),
  homeLogout: () => invoke<void>("home_logout", {}),
  homeSwitch: () => invoke<void>("home_switch", {}),
  generateAvatar: (prompt: string) => invoke<{ image: string }>("generate_avatar", { prompt }),
  homeProfile: () => invoke<Profile>("home_profile", {}),
  homeRevision: () => invoke<number>("home_revision", {}),
  saveHomeProfile: (revision: number, bots: readonly ProfileBot[]) => invoke<Profile>("save_home_profile", { revision, bots }),

  downloadBotTemplate: (id: string) => invoke<unknown>("download_bot_template", { id }),
  loadDocuments: () => invoke<Record<string, string | { error: string }>>("load_documents"),
  saveDocument: (key: string, text: string) => invoke<void>("save_document", { key, text }),
  removeDocument: (key: string) => invoke<void>("remove_document", { key }),

  follow: (botId: string, onUpdate: (update: FollowUpdate) => void) => subscribe("follow", { botId }, onUpdate),
  /** Gives a Bot its conversation in agentd, under the name it has now. A Bot that has one keeps it. */
  openSession: (botId: string, botName: string) => invoke<void>("open_session", { botId, botName }),
  sendMessage: (message: { botId: string; botName: string; turnId: string; text: string; instructions: string; selection?: Selection; voiceCall?: CallMode; skill?: string; replyTo?: string }) =>
    invoke<void>("send_message", message),
  /** Null comes from a shell that does not know the command. */
  reminders: (botId: string, action: ReminderAction) => invoke<{ items: Reminder[] } | null>("chat_reminders", { botId, action }),
  reminderChoices: (botId: string, source: ReadSource) => invoke<Choices>("chat_reminders", { botId, action: { kind: "choices", source } }),
  claimReminders: () => invoke<{ bots: string[]; delay?: number }>("claim_reminders"),
  chatFollowUps: (botId: string, action: FollowUpAction, sessionId?: string) =>
    invoke<ChatFollowUps | null>("chat_follow_ups", { botId, action, sessionId }),
  stopTurn: (turn: { botId: string; turnId: string }) => invoke<void>("stop_turn", turn),
  decide: (decision: { botId: string; callId: string; allow: boolean }) => invoke<void>("decide", decision),
  followBrowser: (botId: string | null, onView: (view: BrowserView) => void) =>
    invoke<void>("follow_browser", { botId, views: channelTo(onView) }),
  actInBrowser: (request: BrowserRequest) => invoke<void>("act_in_browser", { ...request }),
  browserSetup: (install: boolean) => invoke<BrowserSetup>("browser_setup", { install }),
  listSiteLogins: () => invoke<SiteLogins>("list_site_logins"),
  saveSiteLogin: (login: SiteLogin & { password: string }) => invoke<void>("save_site_login", { ...login }),
  deleteSiteLogin: (site: string) => invoke<void>("delete_site_login", { site }),

  settleQuestionCard: (card: { id: string; isRun: boolean; callId: string; settlement: Settlement }) => invoke<void>("settle_question_card", card),
  forgetBot: (botId: string) => invoke<void>("forget_bot", { botId }),
  resetConversations: (botIds: string[]) => invoke<void>("reset_conversations", { botIds }),
  /** `isRun` says that `conversation` is a routine run. Without it, that is a Bot. */
  calendarReview: (request: { conversation: string; isRun: boolean; callId: string; action: { calendars: string[]; slot?: CalendarSlot } | { token: string } }) =>
    invoke<CalendarPreview | { result: "decided" }>("calendar_review", request),
  answerVaultForm: (answer: { conversation: string; isRun: boolean; callId: string; values: Readonly<Record<string, string>> | null }) =>
    invoke<void>("answer_vault_form", answer),

  followRoutines: (onListing: (listing: Listing) => void) => invoke<void>("follow_routines", { updates: channelTo(onListing) }),
  followRun: (sessionId: string, onUpdate: (update: FollowUpdate) => void) =>
    subscribe("follow_run", { sessionId }, onUpdate),
  createRoutine: (botId: string, routine: RoutineChange) => invoke<string>("create_routine", { botId, routine }),
  routineSuggestionSettings: () => invoke<SuggestionSettings | null>("routine_suggestion_settings"),
  setRoutineSuggestionSettings: (enabled: boolean, resetDismissals?: boolean) =>
    invoke<SuggestionSettings>("set_routine_suggestion_settings", { enabled, resetDismissals }),
  suggestRoutine: (turn: SuggestionTurn) => invoke<Suggested | null>("suggest_routine", { ...turn }),
  dismissRoutineSuggestion: (offer: OfferRef) => invoke<void>("dismiss_routine_suggestion", { ...offer }),
  createSuggestedRoutine: (offer: OfferRef, draft: SuggestionDraft) =>
    invoke<string>("create_suggested_routine", { ...offer, draft }),
  routineReadAccess: (routineId: string, review?: string) =>
    invoke<RoutineReadAccess>("routine_read_access", { routineId, ...(review !== undefined && { review }) }),
  updateRoutine: (routineId: string, change: RoutineChange) => invoke<void>("update_routine", { routineId, change }),
  deleteRoutine: (routineId: string, baseUpdatedAt?: string) => invoke<void>("delete_routine", { routineId, baseUpdatedAt }),
  runRoutine: (routineId: string) => invoke<AgentRun>("run_routine", { routineId }),
  stopRun: (run: { sessionId: string; turnId: string }) => invoke<void>("stop_run", run),
  decideRun: (decision: { sessionId: string; callId: string; allow: boolean }) => invoke<void>("decide_run", decision),
  reviewSkipped: (routineId: string, through: number) => invoke<void>("review_skipped", { routineId, through }),
  triggerEvents: (routineId: string) => invoke<EventLog>("trigger_events", { routineId }),
  rotateHookSecret: (routineId: string) => invoke<string>("rotate_hook_secret", { routineId }),
  testTrigger: (schedule: EventSchedule, routineId?: string) => invoke<TestResult[]>("test_trigger", { schedule, routineId }),

  weeklyUsage: (start: string, end: string) => invoke<{ calls: UsageCall[] }>("weekly_usage", { start, end }),
  usageLimits: () => invoke<UsageLimits>("usage_limits"),
  changeUsageLimits: (change: LimitChange) => invoke<UsageLimits>("change_usage_limits", { change }),
  providerAccount: (provider: string, action: AccountAction) => invoke<AccountAnswer>("provider_account", { provider, action }),
  providerOverview: (configuredOnly = false) => invoke<OverviewAnswer>("provider_overview", { configuredOnly }),
  loginStatus: (provider: Cli) => invoke<Login | null>("login_status", { provider }),
  startLogin: (provider: Cli, method: LoginMethod) => invoke<Login | null>("start_login", { provider, method }),
  submitLoginCode: (provider: Cli, code: string) => invoke<Login | null>("submit_login_code", { provider, code }),
  cancelLogin: (provider: Cli) => invoke<Login | null>("cancel_login", { provider }),
  localAi: () => invoke<LocalAi>("local_ai"),
  setUpLocalAi: (cloud: boolean) => invoke<LocalAiRun>("set_up_local_ai", { cloud }),
  cancelLocalAi: () => invoke<LocalAiRun>("cancel_local_ai"),
  startInstall: (provider: Cli) => invoke<Install | null>("start_install", { provider }),
  installStatus: (provider: Cli) => invoke<Install | null>("install_status", { provider }),
  cancelInstall: (provider: Cli) => invoke<Install | null>("cancel_install", { provider }),
  addAgent: (agent: NewAgent) => invoke<{ provider: string }>("add_agent", { agent }),
  manageAgent: (provider: string, action: import("../core/providers/types").AgentAction) =>
    invoke<import("../core/providers/types").AgentResult>("manage_agent", { provider, action }),
  removeAgent: (provider: string) => invoke<void>("remove_agent", { provider }),
  saveProviderKey: (provider: string, value: string) => invoke<ApiProvider>("save_provider_key", { provider, value }),
  deleteProviderKey: (provider: string) => invoke<ApiProvider>("delete_provider_key", { provider }),

  getPermissions: () => invoke<PermissionSettings>("get_permissions"),
  setPermissions: (permissions: PermissionSettings | AppToolChange | { botId: string; blocked: Record<string, boolean> }) => invoke<PermissionSettings>("set_permissions", { permissions }),
  listToolRules: () => invoke<ToolRule[]>("list_tool_rules"),
  setToolRule: (name: string, rule: ToolRuleChoice | null) => invoke<void>("set_tool_rule", { name, rule }),
  exportApprovals: (format: HistoryFormat) => invoke<string>("export_approvals", { format }),

  bugReportingEnabled: () => invoke<boolean>("bug_reporting_enabled"),
  submitBugReport: (report: BugReport) => invoke<Submission>("submit_bug_report", { report }),
  bugReportStatus: (id: string) => invoke<Progress>("bug_report_status", { id }),
  reportFacts: () => invoke<ReportDetails>("report_facts"),
  checkSandbox: () => invoke<boolean>("check_sandbox"),
  collectDiagnostics: () => invoke<string>("collect_diagnostics"),
  problemReport: () => invoke<string>("problem_report"),
  debugLogging: () => invoke<boolean>("debug_logging"),
  setDebugLogging: (on: boolean) => invoke<void>("set_debug_logging", { on }),

  installedVersion: () => invoke<string>("installed_version"),
  checkForUpdate: (channel: ReleaseChannel) => invoke<UpdateOffer | null>("check_for_update", { channel }),
  cachedUpdate: (channel: ReleaseChannel) => invoke<UpdateOffer | null>("cached_update", { channel }),
  downloadUpdate: (version: string, onProgress: (progress: UpdateProgress) => void, channel: ReleaseChannel) =>
    invoke<UpdateOffer>("download_update", { channel, version, progress: channelTo(onProgress) }),
  installUpdate: (channel: ReleaseChannel, version: string, onProgress: (progress: UpdateProgress) => void) =>
    invoke<void>("install_update", { channel, version, progress: channelTo(onProgress) }),

  listMemories: (query: string) => invoke<Memory[]>("list_memories", { query }),
  addMemory: (memory: NewMemory, isImport = false) => invoke<Memory>("add_memory", { memory, isImport }),
  traceMemories: () => invoke<Trace | null>("trace_memories"),
  makeMemoryPrivate: (memoryId: number) => invoke<void>("make_memory_private", { memoryId }),
  undoShare: (botId: string, callId: string) => invoke<Memory>("undo_share", { botId, callId }),
  deleteMemory: (memoryId: number) => invoke<void>("delete_memory", { memoryId }),

  listDictionary: () => invoke<string[]>("list_dictionary"),
  addDictionaryWords: (words: readonly string[]) => invoke<string[]>("add_dictionary_words", { words }),
  removeDictionaryWord: (word: string) => invoke<void>("remove_dictionary_word", { word }),
  prepareCleanup: (cleanup: CleanupSetup) => invoke<void>("prepare_cleanup", { cleanup }),
  cleanTranscript: (spoken: SpokenText) => invoke<string>("clean_transcript", { spoken }),
  prepareKokoro: (pack: VoicePack) => invoke<void>("prepare_kokoro", { pack }),
  kokoroInstalled: (pack: VoicePack) => invoke<boolean>("kokoro_installed", { pack }),
  installKokoro: (pack: VoicePack, progress: (update: DownloadProgress) => void) => invoke<void>("install_kokoro", { pack, progress: channelTo(progress) }),
  cancelKokoro: (pack: VoicePack) => invoke<void>("cancel_kokoro", { pack }),
  removeKokoro: (pack: VoicePack) => invoke<void>("remove_kokoro", { pack }),
  cancelKokoroSpeech: (request: string) => invoke<void>("cancel_kokoro_speech", { request }),
  speakKokoro: (text: string, local: LocalSpeech, speed: number, request: string) => invoke<ArrayBuffer | number[]>("speak_kokoro", { text, ...local, speed, request }).then(bytesOf),
  voicePreflight: (voiceCall: CallMode, selection?: Selection) => invoke<void>("voice_preflight", { voiceCall, selection }),
  prepareVoiceCall: (engine: SpeechEngine, microphones: readonly string[]) => invoke<void>("prepare_voice_call", { engine, microphones }),
  releaseVoiceCall: () => invoke<void>("release_voice_call"),
  startVoiceCall: (id: number, engine: SpeechEngine, microphones: readonly string[], input: (event: CallInput) => void, onLevel: (rms: number) => void) =>
    invoke<boolean>("start_voice_call", { id, engine, microphones, events: channelTo(input), levels: channelTo(onLevel) }),
  stopVoiceCall: (id: number) => invoke<void>("stop_voice_call", { id }),
  muteVoiceCall: (id: number, muted: boolean) => invoke<void>("mute_voice_call", { id, muted }),
  openVoiceCall: (call: { botId: string; botName: string; instructions: string; voiceCall: CallMode; selection?: Selection }) => invoke<string>("open_voice_call", { call }),
  takeCallTurn: (callId: string, turn: CallTurn) => invoke<void>("take_call_turn", { callId, turn }),
  endVoiceCall: (callId: string) => invoke<void>("end_voice_call", { callId }),
  followVoiceCall: (callId: string, onUpdate: (update: CallUpdate) => void) => invoke<void>("follow_voice_call", { callId, updates: channelTo(onUpdate) }),
  callReport: (callId: string) => invoke<CallReport>("call_report", { callId }),
  streamSpeech: (provider: HostedSpeech, voice: string, text: string, onPart: (pcm: ArrayBuffer) => void) =>
    invoke<void>("stream_speech", { provider, voice, text, parts: channelTo((raw: ArrayBuffer | number[]) => onPart(bytesOf(raw))) }),
  synthesizeSpeech: (provider: HostedSpeech, voice: string, text: string) => invoke<ArrayBuffer | number[]>("synthesize_speech", { provider, voice, text }).then(bytesOf),
  voiceSample: (provider: HostedSpeech, voice: string) => invoke<ArrayBuffer | number[]>("voice_sample", { provider, voice }).then(bytesOf),
  hostedVoices: () => invoke<Listed>("hosted_voices"),

  searchMessages: (query: string, botIds: readonly string[]) => invoke<FoundMessages>("search_messages", { query, botIds }),

  draftCard: (id: string) => invoke<DraftCard>("draft_card", { id }),
  followUpDraftCard: (id: string, action: GmailAction) => invoke<DraftCard>("follow_up_draft_card", { id, action }),
  saveDraftCard: (id: string, changes: Changes, revision: number) => invoke<DraftCard>("save_draft_card", { id, changes, revision }),
  reviewDraftCard: (id: string, draft: Draft, revision: number) => invoke<DraftCard>("review_draft_card", { id, draft, revision }),
  sendDraftCard: (id: string, draft: Draft, revision: number) => invoke<DraftCard>("send_draft_card", { id, draft, revision }),
  discardDraftCard: (id: string, revision: number) => invoke<DraftCard>("discard_draft_card", { id, revision }),

  listLibraryFiles: () => invoke<LibraryFiles>("list_library_files"),
  libraryDocument: (path: string) => invoke<ArrayBuffer>("library_document", { path }),
  libraryVideoThumbnail: (path: string) => invoke<{ data: string | null; duration: number | null }>("library_video_thumbnail", { path }),
  previewLibraryFile: (path: string) => invoke<FilePreview>("preview_library_file", { path }),
  saveLibraryFile: (path: string) => invoke<string>("save_library_file", { path }),
  saveAttachment: (name: string, data: Uint8Array, picker?: PickerUpload) =>
    invoke<string>("save_attachment", data, {
      "x-attachment-name": encodeURIComponent(name),
      ...(picker && { "x-picker": JSON.stringify({ index: picker.pickedIndex, batch: picker.pickedBatch }) }),
    }),
  deleteLibraryFile: (path: string) => invoke<void>("delete_library_file", { path }),

  previewLink: (url: string) => invoke<PreviewAnswer>("preview_link", { url }),

  openPage: (pageId: string, version: number | null, theme: "light" | "dark") => invoke<PageView>("open_page", { pageId, version, theme }),
  exportPage: (pageId: string, version: number, format: PageFormat) => invoke<PageFile>("export_page", { pageId, version, format }),
  sharePage: (pageId: string, isShared: boolean) => invoke<PageShare | null>("share_page", { pageId, isShared }),

  listSkillPacks: () => invoke<Market>("act_on_skill_packs", { action: { kind: "list" } }),
  refreshSkillPacks: () => invoke<Market>("act_on_skill_packs", { action: { kind: "refresh" } }),
  previewSkill: (request: Parameters<MarketService["previewSkill"]>[0]) =>
    invoke<{ source: string }>("act_on_skill_packs", { action: { kind: "preview", ...request } }),
  changeSkillPack: (action: PackChange) => invoke<Market>("act_on_skill_packs", { action }),
  setObsidianSkills: (installed: boolean) => invoke<void>("set_obsidian_skills", { installed }),
  listSkills: () => invoke<SkillList>("list_skills"),
  loadSkill: (slug: string) => invoke<Skill>("load_skill", { slug }),
  createSkill: (slug: string, text: SkillText) => invoke<Skill>("create_skill", { slug, text }),
  saveSkill: (slug: string, text: SkillText) => invoke<Skill>("save_skill", { slug, text }),
  deleteSkill: (slug: string) => invoke<void>("delete_skill", { slug }),
  listPulledSkills: () => invoke<PulledSkills>("list_pulled_skills"),
  refreshPulledSkills: () => invoke<PulledSkills>("refresh_pulled_skills"),
  loadPulledSkill: (id: string) => invoke<SkillReview>("load_pulled_skill", { id }),
  changeSkillAccess: (change: AccessChange) => invoke<PulledSkills>("change_skill_access", { change }),

  cloudView: () => invoke<CloudView>("cloud_view"),
  actOnCloud: (action: CloudAction) => invoke<CloudView>("act_on_cloud", { action }),

  connectorOverview: () => invoke<ConnectorOverview>("connector_overview"),
  connectorCliLogin: (program: CliProgram) => invoke<CliLogin>("connector_cli_login", { program }),
  addConnector: (connector: NewConnector) => invoke<Connector>("add_connector", { connector }),
  updateConnector: (name: string, change: ConnectorChange) => invoke<Connector>("update_connector", { name, change }),
  reconnectConnector: (name: string) => invoke<Connector>("reconnect_connector", { name }),
  checkConnector: (name: string) => invoke<Connector>("check_connector", { name }),
  removeConnector: (name: string) => invoke<void>("remove_connector", { name }),
  startConnectorLogin: (name: string, attempt?: string, account?: string) => invoke<Connector>("start_connector_login", { name, attempt, account }),
  finishConnectorLogin: (name: string, callbackUrl: string) => invoke<Connector>("finish_connector_login", { name, callbackUrl }),
  cancelConnectorLogin: (name: string, attempt?: string) => invoke<Connector>("cancel_connector_login", { name, attempt }),
  removeConnectorAccount: (name: string, account: string) => invoke<Connector>("remove_connector_account", { name, account }),

  byoClouds: () => invoke<readonly Cloud[]>("byo_clouds"),
  saveCloudToken: (cloud: string, value: string) => invoke<void>("save_cloud_token", { cloud, value }),
  deleteCloudToken: (cloud: string) => invoke<void>("delete_cloud_token", { cloud }),
  createCloudBox: (cloud: string, spec: BoxSpec) => invoke<void>("create_cloud_box", { cloud, spec }),
  startCloudBox: (cloud: string, name: string) => invoke<void>("start_cloud_box", { cloud, name }),
  stopCloudBox: (cloud: string, name: string) => invoke<void>("stop_cloud_box", { cloud, name }),
  destroyCloudBox: (cloud: string, name: string) => invoke<void>("destroy_cloud_box", { cloud, name }),
  connectCloudBox: (cloud: string, name: string) => invoke<CloudBoxConnection>("connect_cloud_box", { cloud, name }),

  recordings: <T>(action: RecordingAction) => invoke<T>("recordings", { action }),
  /** agentd holds the answer back until somebody asks for a recording, or for about 25 seconds. */
  claimRecording: () => invoke<{ readonly start: WantedRecording | null }>("claim_recording"),
  beginRecording: (recording: WantedRecording & { engine: SpeechEngine | null; microphones: readonly string[] }) => invoke<null>("begin_recording", { ...recording }),
  multiAgent: <T>(action: TeamAction) => invoke<T>("multi_agent", { action }),

  googleOverview: () => invoke<GoogleOverview>("google_overview"),
  startGoogleLogin: (service: GoogleServiceId, attempt: string, account?: string) => invoke<GoogleOverview>("start_google_login", { service, attempt, account }),
  finishGoogleLogin: (callbackUrl: string) => invoke<GoogleOverview>("finish_google_login", { callbackUrl }),
  cancelGoogleLogin: (attempt?: string) => invoke<GoogleOverview>("cancel_google_login", { attempt }),
  renameGoogleAccount: (account: string, nickname: string) => invoke<GoogleOverview>("rename_google_account", { account, nickname }),
  setGoogleDefault: (service: GoogleServiceId, account: string) => invoke<GoogleOverview>("set_google_default", { service, account }),
  uninstallGoogleApp: (service: GoogleServiceId) => invoke<GoogleOverview>("uninstall_google_app", { service }),
  removeGoogleAccount: (service: GoogleServiceId, account: string) => invoke<void>("remove_google_account", { service, account }),

  slackOverview: () => invoke<SlackOverview>("slack_overview"),
  connectSlack: (workspace: NewSlackWorkspace) => invoke<void>("connect_slack", { workspace }),
  removeSlackWorkspace: (workspace: string) => invoke<void>("remove_slack_workspace", { workspace }),
  setSlackDelivery: (workspace: string, channels: readonly string[]) => invoke<void>("set_slack_delivery", { workspace, channels }),
  addSlackTrigger: (trigger: SlackTriggerDraft) => invoke<void>("add_slack_trigger", { trigger }),
  updateSlackTrigger: (id: string, change: SlackTriggerChange) => invoke<void>("update_slack_trigger", { id, change }),
  removeSlackTrigger: (id: string) => invoke<void>("remove_slack_trigger", { id }),

  homeCapabilities: () => invoke<{ deployment: "private" | "managed"; boxes: boolean; byoBoxes: boolean; vault: boolean; editPermissions: boolean }>("home_capabilities"),
  homeVault: <T>(input: unknown) => invoke<T>("home_vault", { input }),
  vaultOverview: () => invoke<VaultOverview>("vault_overview"),
  setVaultLock: (locked: boolean) => invoke<void>("set_vault_lock", { locked }),
  addVaultEntry: (entry: VaultFields & { readonly category: VaultCategory }) => invoke<void>("add_vault_entry", { entry }),
  updateVaultEntry: (id: string, change: VaultFields) => invoke<void>("update_vault_entry", { id, change }),
  deleteVaultEntry: (id: string) => invoke<void>("delete_vault_entry", { id }),
  testVaultKey: (id: string) => invoke<KeyTest>("test_vault_key", { id }),
  vaultCode: (id: string) => invoke<LoginCode>("vault_code", { id }),
  previewVaultImport: (text: string) => invoke<ImportPreview>("preview_vault_import", { text }),
  importToVault: (text: string, rows: readonly number[], replace: readonly number[]) => invoke<Saved>("import_to_vault", { text, rows, replace }),
  backUpVault: (passphrase: string) => invoke<string>("back_up_vault", { passphrase }),
  restoreVault: (bundle: string, passphrase: string) => invoke<Saved>("restore_vault", { bundle, passphrase }),

  boxOverview: () => invoke<readonly BoxHost[]>("box_overview"),
  attachBoxHost: (host: NewHost) => invoke<void>("attach_box_host", { host }),
  detachBoxHost: (name: string) => invoke<void>("detach_box_host", { name }),
  boxNetwork: () => invoke<BoxNetwork | null>("box_network"),
  discoverBoxHosts: () => invoke<readonly Detection[]>("discover_box_hosts"),
  checkBoxHost: (host: NewHost) => invoke<string | null>("check_box_host", { host }),
  boxPlacement: () => invoke<Placement>("box_placement"),
  setDefaultBox: (target: ReviewedTarget | null) => invoke<void>("set_default_box", { target }),
  assignBox: (bot: string, target: ReviewedTarget | null) => invoke<void>("assign_box", { bot, target }),
  connectBotScreen: (bot: string) => invoke<BoxConnection>("connect_bot_screen", { bot }),
  provisionBox: (host: string, name: string, bot: string | null, isPrivate: boolean) => invoke<void>("provision_box", { host, name, bot, isPrivate }),
  startBox: (host: string, name: string) => invoke<void>("start_box", { host, name }),
  stopBox: (host: string, name: string) => invoke<void>("stop_box", { host, name }),
  destroyBox: (host: string, name: string, instanceId: string) => invoke<void>("destroy_box", { host, name, instanceId }),
  connectBox: (host: string, name: string) => invoke<BoxConnection>("connect_box", { host, name }),

  detectHardware: () => invoke<Hardware>("detect_hardware"),
  voiceStatus: (engine: SpeechEngine) => invoke<VoiceStatus>("voice_status", { engine }),
  downloadModel: (id: string, onProgress: (progress: DownloadProgress) => void) =>
    invoke<void>("download_model", { id, progress: channelTo(onProgress) }),
  cancelDownload: () => invoke<void>("cancel_download"),
  adoptModel: (path: string) => invoke<AdoptedModel>("adopt_model", { path }),
  speechProviders: () => invoke<readonly SpeechProvider[]>("speech_providers"),
  saveSpeechKey: (provider: CloudProvider, value: string) => invoke<SpeechProvider>("save_speech_key", { provider, value }),
  deleteSpeechKey: (provider: CloudProvider) => invoke<SpeechProvider>("delete_speech_key", { provider }),
  listMicrophones: () => invoke<readonly Microphone[]>("list_microphones"),
  startMicrophoneTest: (id: number, microphones: readonly string[]) => invoke<void>("start_microphone_test", { id, microphones }),
  finishMicrophoneTest: (id: number) => invoke<ArrayBuffer>("finish_microphone_test", { id }),
  startDictation: (id: number, engine: SpeechEngine, microphones: readonly string[], onLevel: (rms: number) => void) =>
    invoke<void>("start_dictation", { id, engine, microphones, levels: channelTo(onLevel) }),
  finishDictation: (id: number) => invoke<string>("finish_dictation", { id }),
  cancelDictation: (id: number) => invoke<void>("cancel_dictation", { id }),

  syncDesktop: (desktop: Desktop) => invoke<void>("sync_desktop", { desktop }),
  desktopStatus: () => invoke<DesktopStatus>("desktop_status"),
  setOpenAtLogin: (on: boolean) => invoke<void>("set_open_at_login", { on }),
  notify: (notice: Notice) => invoke<void>("notify", { notice }),
  showQuickChat: (botId: string) => invoke<void>("show_quick_chat", { botId }),
  hideQuickChat: () => invoke<void>("hide_quick_chat"),
  lookingAt: (botId: string | null) => invoke<void>("looking_at", { botId }),
  openMain: (botId: string) => invoke<void>("open_main", { botId }),
  openProviderSettings: () => invoke<void>("open_provider_settings"),

  capturedRegion: () => invoke<Region | null>("captured_region"),
  capturedPicture: () => invoke<ArrayBuffer>("captured_picture"),
  startComputerUse: (draft: string, selection: Selection, directDesktop: boolean, color: string,
    chat?: { botId: string; sessionId: string; requestId: string; resume?: string; target?: string; browser?: { name?: string; url?: string } },
    onStep: (step: string) => void = () => {}) =>
    invoke<string>("start_computer_use", { draft, selection, directDesktop, color, ...(chat && { chat: { ...chat, steps: channelTo(onStep) } }) }),
  stopComputerUse: () => invoke<void>("stop_computer_use"),
  /** Answers with the name of the browser that got the new tab. */
  openUserBrowser: (page: { name?: string; url: string }) => invoke<string>("open_user_browser", { page }),
  showPointAndChat: () => invoke<void>("show_point_and_chat"),
  askAboutScreen: (question: { question: string; image: { mediaType: string; data: string }; selection?: Selection }) =>
    invoke<unknown>("ask_about_screen", { question }),
  captureAgain: () => invoke<void>("capture_again"),
  dismissPointAndChat: () => invoke<void>("dismiss_point_and_chat"),

  onDesktopChanged: (run: () => void) => listen("desktop-changed", run),
  onQuickChatOpened: (run: (botId: string | null) => void) => listen<string | null>("quick-chat-opened", ({ payload }) => run(payload)),
  onBotOpened: (run: (threadId: string) => void) => listen<string>("bot-opened", ({ payload }) => run(payload)),
  onProviderSettingsOpened: (run: () => void) => listen("provider-settings-opened", run),
  onMainHidden: (run: () => void) => listen("main-hidden", run),
};
export type Shell = typeof shell;
