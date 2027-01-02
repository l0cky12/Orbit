import { OFFLINE_NOTE } from "../core/activity";
import type { BotDesign } from "../core/bot-design";
import { appsOff, freshWorld } from "../core/fresh";
import { createMock, freshBot, withNewBot, type Mock, type SavedCopy } from "../core/mock";
import type { Settlement } from "../core/question-card";
import { isActive } from "../core/routines";
import { sample } from "../core/sample";
import type { SavedWorld } from "../core/saved";
import { firstLine, withQuote } from "../core/text";
import { INSTRUCTIONS_LIMIT, type Bot, type Conversation, type Item, type Routine, type World } from "../core/types";
import type { AgentdState, AgentRun, FollowUpdate, Listing, Shell } from "./bridge";
import { addEvents, emptyChat, type AgentEvent, type Chat } from "./events";
import type { RoutineSuggestions } from "./routine-suggestions";
import { changedRuns, changeOf, newRoutine, placeListing, placeOfRun, withRoutines } from "./routines";

export interface News {
  readonly kind: "reply" | "finished" | "approval" | "failure";
  readonly bot: Bot;
  readonly text: string;
  readonly run?: { readonly id: string; readonly routine: Routine; readonly alertGeneration?: string };
}

export interface Outgoing {
  readonly botId: string;
  readonly text: string;
  readonly replyTo?: string;
}

/** The name goes with the instructions, because an older `agentd` refuses a message with a field that it does not know. */
export function instructionsOf({ name, instructions = "" }: Bot) {
  const named = `The user calls you ${JSON.stringify(name)}.${instructions && `\n\n${instructions}`}`;
  return named.length > INSTRUCTIONS_LIMIT ? instructions : named;
}

export interface NativeOptions {
  readonly shell: Pick<
    Shell,
    | "answerVaultForm"
    | "follow" | "sendMessage" | "stopTurn" | "decide" | "forgetBot" | "resetConversations"
    | "followRoutines" | "followRun" | "createRoutine" | "updateRoutine" | "deleteRoutine" | "runRoutine" | "stopRun" | "decideRun" | "settleQuestionCard"
  >;
  readonly saved: SavedCopy;
  /** The Bot whose chat the window shows at the start. */
  opensFirst?(bots: readonly Bot[]): string | undefined;
  readonly hasSession?: (id: string) => boolean;
  readonly routineSuggestions?: RoutineSuggestions;
  onRefused(message: Outgoing, error: unknown): void;
  onArrived(message: Outgoing): void;
  onTrouble(error: unknown): void;
  onNews(news: News): void;
  onBotCreated?(): void;
  /** A Bot's change to a setting may run now. */
  onSettingRequested?(): void;
  /** Includes stopped turns and routines. During replay, report the first batch with endings and coalesce the rest. */
  onTurnEnded(): void;
}

export interface NativeCore extends Mock {
  addCreatedBots(bots: readonly CreatedBot[]): boolean;
  stopForMessage(botId: string, messageId: string): (() => void) | undefined;
  isWaiting(botId: string): boolean;
  settleQuestionCard(card: { botId: string; callId: string; settlement: Settlement }): Promise<void>;
  setAgentd(state: AgentdState): void;
  adopt(saved: Pick<SavedWorld, "bots" | "apps">, replaced?: readonly string[]): void;
  followAll(): void;
  followRoutines(): void;
  /** A finished run is read from agentd only when somebody looks at it. */
  openRun(runId: string): void;
  /** How often Start over has run, because it gives each Bot a new conversation in agentd. */
  resets(): number;
}

export interface CreatedBot extends BotDesign {
  readonly id: string;
  readonly sessionId: string;
}

interface Link {
  cancel?: () => Promise<void>;
  chat: Chat;
  history: { readonly lastSeq: number | null; turns?: "reported" | "pending" } | null;
  skipped?: boolean;
  /** Events of the history that are newer than the launch. The user has not been told about them. */
  readonly unseen: AgentEvent[];
  readonly deciding: Set<string>;
  readonly creating: Set<string>;
  readonly changing: Set<string>;
  readonly moving: Set<string>;
}

const LOADING = { phase: "loading" } as const;
const RUN_NEWS: { readonly [outcome in AgentRun["outcome"]]?: News["kind"] } = {
  waiting_approval: "approval",
  completed: "finished",
  failed: "failure",
};

export function roster(): SavedWorld {
  return {
    bots: sample().bots.map(({ unread: _unread, resting: _resting, shared: _shared, ...bot }) => ({
      ...bot, preview: "", routines: [], tasks: [], computer: { state: "asleep" },
    })),
    conversations: {},
    library: {},
    apps: appsOff(),
  };
}

const reactions = (conversations: SavedWorld["conversations"]): SavedWorld["conversations"] =>
  Object.fromEntries(Object.entries(conversations).flatMap(([id, items]) => {
    const kept = items.filter((item) => item.kind === "text" && item.reaction);
    return kept.length > 0 ? [[id, kept]] : [];
  }));

function marked(item: Item, before: Item | undefined, deciding: boolean): Item {
  switch (item.kind) {
    case "text":
      return before?.kind === "text" && before.reaction && before.md === item.md ? { ...item, reaction: before.reaction } : item;
    case "tool":
      return before?.kind === "tool" && before.expanded !== undefined ? { ...item, expanded: before.expanded } : item;
    case "approval": {
      const shown = before?.kind === "approval" && before.expanded !== undefined ? { ...item, expanded: before.expanded } : item;
      return deciding && item.state === "open" ? { ...shown, state: "processing" } : shown;
    }
    default:
      return item;
  }
}

function newsIn(events: readonly AgentEvent[], chat: Chat): Pick<News, "kind" | "text"> | null {
  for (const event of events.toReversed()) {
    if (event.kind === "waiting_approval") {
      const asked = chat.items.find((item) => item.id === event.callId && item.kind === "approval" && item.state === "open");
      if (asked) return { kind: "approval", text: firstLine(asked) };
    }
    if ((event.kind !== "turn_ended" && event.kind !== "call_result") || event.status === "cancelled") continue;
    if (event.status === "failed") return { kind: "failure", text: event.reason };
    if (event.kind === "call_result" && !event.text) continue;
    const said = chat.items.findLast((item) => (item.kind === "text" && item.from === "bot" && !item.id.startsWith("draft:")) || item.kind === "question" || item.kind === "meeting");
    return said ? { kind: "reply", text: firstLine(said) } : null;
  }
  return null;
}

/* A returned message sits on lines of its own in the draft, next to whatever else was typed. */
export const withoutMessage = (draft: string, text: string): string =>
  draft.trim() === text ? "" : `\n${draft}\n`.replace(`\n${text}\n`, "\n").slice(1, -1);

const HISTORY_STALLS_AFTER_MS = 3_000;

export function createNative({ shell, saved, opensFirst, hasSession, routineSuggestions, onRefused, onArrived, onTrouble, onNews, onTurnEnded, onBotCreated, onSettingRequested }: NativeOptions): NativeCore {
  const links = new Map<string, Link>();
  const undelivered = new Set<string>();
  const refused = new Map<string, { readonly message: Outgoing; readonly full: string }>();
  const listeners = new Set<() => void>();
  const deleted = new Set<string>();
  let listing: Listing | null = null;
  let listingFollower: ((next: Listing) => void) | null = null;
  let viewing = "";
  /** At the start the page reads one history at a time, and the open chat first. Then neither that chat nor a message waits for every Bot. */
  let oneByOne = opensFirst !== undefined;
  /** When the first chat opened. Whatever happens later is news, also in a history that loads later. */
  let openedAt: string | undefined;
  let resets = 0;
  let offline: Conversation | null = null;

  const mock = createMock({
    saved: {
      read: () => saved.read() ?? roster(),
      write: (world) => saved.write({ ...world, runs: [], conversations: reactions(world.conversations) }),
    },
    delay: 0,
  });

  const compose = (): World => {
    const world = mock.snapshot();
    const conversations = Object.entries(world.conversations).map(([id, conversation]) => {
      const link = links.get(id);
      const shown = link && !link.history ? conversation : LOADING;
      if (offline && !(shown.phase === "ready" && shown.items.length > 0)) return [id, offline] as const;
      const targets = link?.chat.searchTargets;
      return [id, shown.phase === "ready" && targets?.size ? { ...shown, searchTargets: targets } : shown] as const;
    });
    return { ...world, conversations: Object.fromEntries(conversations) };
  };
  let view = compose();
  const publish = () => {
    view = compose();
    for (const listener of [...listeners]) listener();
  };
  mock.subscribe(publish);

  const botOf = (id: string) => mock.inspect().bots.find((bot) => bot.id === id);

  function show(botId: string, { chat, deciding }: Link, unread: boolean) {
    const world = mock.inspect();
    const before = new Map((world.conversations[botId] ?? []).map((item) => [item.id, item]));
    const items = chat.items.map((item) => marked(item, before.get(item.id), deciding.has(item.id)));
    const last = items.findLast((item) => item.kind === "text" || item.kind === "question" || item.kind === "meeting");
    const preview = last ? firstLine(last) : "";
    const { [botId]: _, ...status } = world.status;
    mock.replace({
      conversations: { ...world.conversations, [botId]: items },
      status: chat.status ? { ...status, [botId]: { ...chat.status, ...(chat.waiting && { waiting: true as const }) } } : status,
      bots: world.bots.map((bot) => (bot.id === botId ? { ...bot, preview, ...(unread && { unread }) } : bot)),
    });
  }

  function arrived(turnId: string) {
    undelivered.delete(turnId);
    const given = refused.get(turnId);
    if (!given) return;
    refused.delete(turnId);
    onArrived(given.message);
  }

  function finishHistory(link: Link) {
    const pending = link.history?.turns === "pending";
    link.history = null;
    if (pending) onTurnEnded();
  }

  /** Shows the chat, and tells the user what these events bring. */
  function tell(botId: string, link: Link, events: readonly AgentEvent[]) {
    const news = newsIn(events, link.chat);
    show(botId, link, news !== null && viewing !== botId);
    const bot = botOf(botId);
    if (news && bot) onNews({ ...news, bot });
  }

  function onUpdate(botId: string, link: Link, update: FollowUpdate) {
    if (links.get(botId) !== link) return;
    switch (update.kind) {
      case "opening":
        finishHistory(link);
        link.history = update.lastSeq > 0 ? { lastSeq: update.lastSeq } : null;
        if (link.history) publish();
        if (!openedAt) {
          openedAt = new Date().toISOString();
          for (const each of links.values()) limitWait(each);
        }
        if (!link.history) followNext();
        break;
      case "disconnected":
        skip(link);
        routineSuggestions?.update(botId, update);
        return;
      case "cleared":
        routineSuggestions?.update(botId, update);
        link.chat = emptyChat;
        finishHistory(link);
        link.deciding.clear();
        link.creating.clear();
        link.changing.clear();
        link.moving.clear();
        break;
      case "events": {
        for (const event of update.events) {
          if (event.kind === "turn_started" || event.kind === "chat_pending") arrived(event.turnId);
          if (event.kind === "tool_call" && event.tool === "create_bot") link.creating.add(event.callId);
          if (event.kind === "tool_result" && link.creating.delete(event.callId) && event.status === "ok") onBotCreated?.();
          if (event.kind === "tool_call" && (event.tool === "change_setting" || event.tool === "request_setting_change")) link.changing.add(event.callId);
          // The Bot is on its new computer only when the call is over.
          if (event.kind === "tool_call" && event.tool === "use_cloud_computer") link.moving.add(event.callId);
          if (event.kind === "tool_result" && link.moving.delete(event.callId)) onSettingRequested?.();
          if (event.kind === "tool_started" && link.changing.delete(event.callId)) onSettingRequested?.();
        }
        link.chat = addEvents(link.chat, update.events);
        const { history } = link;
        if (update.events.some(({ kind }) => kind === "turn_ended" || kind === "call_result")) {
          // Show files promptly even if replay stalls. Later chunks share one final workspace scan.
          if (history?.turns) history.turns = "pending";
          else {
            if (history && history.lastSeq !== null) history.turns = "reported";
            onTurnEnded();
          }
        }
        if (history) {
          for (const event of update.events) if (openedAt && event.at > openedAt) link.unseen.push(event);
          if (history.lastSeq !== null && (update.events.at(-1)?.seq ?? 0) >= history.lastSeq) {
            finishHistory(link);
            tell(botId, link, link.unseen.splice(0));
            // This chat is painted first, and anything the user does comes before the next history.
            setTimeout(followNext, botId === viewing ? 50 : 0);
          }
          routineSuggestions?.update(botId, update);
          return;
        }
        tell(botId, link, update.events);
        routineSuggestions?.update(botId, update);
        return;
      }
    }
    if (!link.history) show(botId, link, false);
  }

  function follow(id: string, start: Shell["follow"]) {
    if (links.has(id)) return;
    const link: Link = { chat: emptyChat, history: { lastSeq: null }, unseen: [], deciding: new Set(), creating: new Set(), changing: new Set(), moving: new Set() };
    links.set(id, link);
    // Before the first chat opens, agentd can still be starting.
    if (openedAt) limitWait(link);
    start(id, (update) => onUpdate(id, link, update)).then((cancel) => {
      if (links.get(id) !== link) return cancel?.();
      link.cancel = cancel;
    }).catch((error: unknown) => {
      onTrouble(error);
      skip(link);
    });
  }

  const followedBots = () => mock.inspect().bots.filter(({ id }) => !hasSession || hasSession(id));

  function followNext() {
    if (!oneByOne) return;
    const left = followedBots().filter(({ id }) => !links.has(id));
    oneByOne = left.length > 0;
    const next = left.find(({ id }) => id === viewing) ?? left[0];
    if (!next || (next.id !== viewing && [...links.values()].some(({ history, skipped }) => history && !skipped))) return;
    follow(next.id, shell.follow);
  }

  function limitWait(link: Link) {
    if (oneByOne) setTimeout(() => skip(link), HISTORY_STALLS_AFTER_MS);
  }

  /** The other histories do not wait for one that stalls. */
  function skip(link: Link) {
    link.skipped = true;
    followNext();
  }

  function unfollow(id: string) {
    routineSuggestions?.invalidate(id);
    links.get(id)?.cancel?.().catch(onTrouble);
    links.delete(id);
  }

  function followAll() {
    const { bots, runs } = mock.inspect();
    const known = new Set([...bots, ...runs].map(({ id }) => id));
    for (const id of links.keys()) if (!known.has(id)) unfollow(id);
    if (oneByOne) followNext();
    else for (const { id } of followedBots()) follow(id, shell.follow);
    for (const run of runs) if (isActive(run)) follow(run.id, shell.followRun);
    publish();
  }

  function showListing() {
    if (!listing || mock.snapshot().phase !== "ready") return;
    const present = withRoutines(listing, ({ botId }) => botId === null || !deleted.has(botId));
    mock.replace(placeListing(mock.inspect(), present));
    followAll();
  }

  function tellRun({ sessionId, outcome, alertGeneration }: AgentRun) {
    const kind = RUN_NEWS[outcome];
    const place = placeOfRun(mock.inspect(), sessionId);
    if (kind && place) onNews({ kind, bot: place.bot, text: `A routine of ${place.bot.name}`, run: { id: sessionId, routine: place.routine, ...(alertGeneration && { alertGeneration }) } });
  }

  function followRoutines() {
    const onListing = (next: Listing) => {
      if (listingFollower !== onListing) return;
      const news = listing ? changedRuns(listing, next) : [];
      listing = next;
      showListing();
      news.toReversed().forEach(tellRun);
    };
    listingFollower = onListing;
    shell.followRoutines(onListing).catch(onTrouble);
  }

  const runOf = (id: string) => listing?.runs.find(({ sessionId }) => sessionId === id);

  return {
    ...mock,
    snapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async load() {
      await mock.load();
      viewing = opensFirst?.(mock.inspect().bots) ?? "";
      followAll();
      showListing();
    },
    open(botId) {
      viewing = botId;
      mock.open(botId);
      if (links.size) followNext();
    },
    reset() {
      if (hasSession) return;
      return shell.resetConversations(view.bots.map(({ id }) => id)).then(() => {
        routineSuggestions?.invalidate();
        undelivered.clear();
        refused.clear();
        for (const id of links.keys()) unfollow(id);
        resets++;
        deleted.clear();
        listing = listing && withRoutines(listing, ({ botId }) => botId === null);
        mock.replace({ ...freshWorld(), runs: [] });
        followAll();
        showListing();
        if (listingFollower) followRoutines();
      });
    },

    send({ botId, text, replyTo, selection, skill }) {
      const bot = botOf(botId);
      const md = text.trim();
      if (!bot || !md) return;
      const quoted = mock.inspect().conversations[botId]?.find((item) => item.id === replyTo);
      const line = quoted && firstLine(quoted);
      const full = line ? withQuote(md, line) : md;
      const again = [...refused].find(([, given]) => given.message.botId === botId && given.full === full);
      const turnId = again?.[0] ?? crypto.randomUUID();
      refused.delete(turnId);
      undelivered.add(turnId);
      const model = selection ?? bot.selection;
      routineSuggestions?.sent(botId, turnId);
      shell.sendMessage({ botId, botName: bot.name, text: full, turnId, ...(replyTo && /^t[0-9]+$/.test(replyTo) && { replyTo }), instructions: instructionsOf(bot), ...(model && { selection: model }), ...(skill && { skill }) }).then(
        () => void undelivered.delete(turnId),
        (error: unknown) => {
          if (!undelivered.delete(turnId)) return;
          routineSuggestions?.refused(turnId);
          const message = { botId, text: md, ...(replyTo && { replyTo }) };
          refused.set(turnId, { message, full });
          onRefused(message, error);
        },
      );
    },
    stopForMessage(botId, messageId) {
      // A call can leave a request and a question on its side.
      const requests = () => links.get(botId)?.chat.active?.filter(item => item.messageId === messageId).map(({ turnId }) => turnId) ?? [];
      const asked = requests();
      if (!asked.length) return undefined;
      return () => {
        // A menu can outlive its turn, or even the conversation.
        for (const turnId of requests()) if (asked.includes(turnId)) shell.stopTurn({ botId, turnId }).catch(onTrouble);
      };
    },
    stop(id) {
      const run = runOf(id);
      const turnId = links.get(id)?.chat.turnId;
      if (run) shell.stopRun({ sessionId: id, turnId: run.id }).catch(onTrouble);
      else if (turnId && (links.get(id)?.chat.active?.length ?? 0) <= 1) shell.stopTurn({ botId: id, turnId }).catch(onTrouble);
    },
    resolveApproval({ botId, itemId, allow }) {
      const link = links.get(botId);
      if (!link || link.deciding.has(itemId)) return;
      link.deciding.add(itemId);
      show(botId, link, false);
      const decision = { callId: itemId, allow };
      const sent = runOf(botId) ? shell.decideRun({ sessionId: botId, ...decision }) : shell.decide({ botId, ...decision });
      sent.catch((error: unknown) => {
        link.deciding.delete(itemId);
        if (links.get(botId) === link) show(botId, link, false);
        onTrouble(error);
      });
    },
    answerVaultForm: ({ botId, itemId, values }) => shell.answerVaultForm({ conversation: botId, isRun: runOf(botId) !== undefined, callId: itemId, values }),
    endVoiceChat() {},

    async saveRoutine({ botId, routine: { id, ...wanted } }) {
      if (id === undefined) return shell.createRoutine(botId, newRoutine(wanted));
      const known = listing?.routines.find((routine) => routine.id === id);
      if (!known) throw new Error("Skydocked could not find this routine. Check your connection and reopen the list.");
      await shell.updateRoutine(id, changeOf(known, wanted));
      return id;
    },
    deleteRoutine: ({ routineId, baseUpdatedAt }) => shell.deleteRoutine(routineId, baseUpdatedAt),
    runRoutine: ({ routineId }) => void shell.runRoutine(routineId).catch(onTrouble),
    followRoutines,
    followAll,
    openRun(runId) {
      if (runOf(runId)) follow(runId, shell.followRun);
    },
    resets: () => resets,

    addCreatedBots(created) {
      const world = mock.inspect();
      let bots = world.bots;
      const conversations = { ...world.conversations };
      for (const { id, name, about, instructions } of created) {
        if (deleted.has(id) || bots.some((bot) => bot.id === id)) continue;
        bots = withNewBot(bots, freshBot(id, { name, about, instructions, color: "blue", shape: "pebble" }));
        conversations[id] = [];
      }
      if (bots === world.bots) return false;
      mock.replace({ bots, conversations });
      followAll();
      return true;
    },
    createBot(look) {
      const bot = freshBot(`bot-${crypto.randomUUID()}`, look);
      const { bots, conversations } = mock.inspect();
      mock.replace({ bots: withNewBot(bots, bot), conversations: { ...conversations, [bot.id]: [] } });
      followAll();
      return bot.id;
    },
    deleteBot(botId) {
      const remove = () => {
        unfollow(botId);
        deleted.add(botId);
        mock.deleteBot(botId);
        showListing();
      };
      return hasSession ? remove() : shell.forgetBot(botId).then(remove);
    },

    settleQuestionCard: ({ botId, callId, settlement }) => shell.settleQuestionCard({ id: botId, isRun: runOf(botId) !== undefined, callId, settlement }),
    isWaiting: (botId) => links.get(botId)?.chat.waiting ?? false,
    setAgentd(state) {
      const label = state.state === "unavailable" ? `Skydocked is not connected. ${state.reason}` : null;
      const shown = offline?.phase === "ready" ? offline.items[0] : undefined;
      if (label === (shown?.kind === "note" ? shown.label : null)) return;
      offline = label === null ? null : { phase: "ready", items: [{ id: OFFLINE_NOTE, kind: "note", label }] };
      publish();
    },
    adopt({ bots, apps }, replaced = []) {
      for (const id of replaced) unfollow(id);
      for (const { id } of bots) deleted.delete(id);
      const { conversations, bots: known } = mock.inspect();
      const previews = new Map(known.filter(({ id }) => !replaced.includes(id)).map(({ id, preview }) => [id, preview]));
      mock.replace({
        bots: bots.map((bot) => ({ ...bot, preview: previews.get(bot.id) ?? bot.preview })),
        conversations: Object.fromEntries(bots.map(({ id }) => [id, replaced.includes(id) ? [] : conversations[id] ?? []])),
        apps,
      });
      if (listing) showListing();
      else followAll();
    },
  };
}
