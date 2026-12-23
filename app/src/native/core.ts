import { createMock, freshBot, withNewBot, type Mock, type SavedCopy } from "../core/mock";
import { sample } from "../core/sample";
import type { SavedWorld } from "../core/saved";
import { firstLine } from "../core/text";
import type { Bot, Conversation, Item, World } from "../core/types";
import type { AgentdState, FollowUpdate, Shell } from "./bridge";
import { addEvents, emptyChat, withQuote, type AgentEvent, type Chat } from "./events";

export interface News {
  readonly kind: "reply" | "approval" | "failure";
  readonly bot: Bot;
  readonly text: string;
}

export interface NativeOptions {
  readonly shell: Pick<Shell, "follow" | "sendMessage" | "stopTurn" | "decide" | "forgetBot" | "resetConversations">;
  readonly saved: SavedCopy;
  /** The daemon did not take a message. It was not added to the conversation. */
  onRefused(message: { botId: string; text: string; replyTo?: string }, error: unknown): void;
  onTrouble(error: unknown): void;
  onNews(news: News): void;
}

export interface NativeCore extends Mock {
  isWaiting(botId: string): boolean;
  setAgentd(state: AgentdState): void;
  /** Takes over the Bots that another window saved. */
  adopt(saved: Pick<SavedWorld, "bots" | "apps">): void;
}

interface Outgoing {
  readonly text: string;
  readonly turnId: string;
  started: boolean;
}

interface Link {
  chat: Chat;
  /** The last event of the history that is still arriving. Null while the daemon has not said, or after it is all here. */
  history: { readonly lastSeq: number | null } | null;
  readonly deciding: Set<string>;
}

const LOADING = { phase: "loading" } as const;

/** The sample's Bots without the sample's invented activity. */
export function roster(): SavedWorld {
  const { bots, apps } = sample();
  return {
    bots: bots.map(({ unread: _unread, resting: _resting, shared: _shared, ...bot }) => ({
      ...bot, preview: "", routines: [], tasks: [], computer: { state: "asleep" },
    })),
    conversations: {},
    library: {},
    apps: apps.map((app) => ({ ...app, on: false })),
  };
}

const reactions = (conversations: SavedWorld["conversations"]): SavedWorld["conversations"] =>
  Object.fromEntries(Object.entries(conversations).flatMap(([id, items]) => {
    const kept = items.filter((item) => item.kind === "text" && item.reaction);
    return kept.length > 0 ? [[id, kept]] : [];
  }));

/** Copies onto an item what only this app knows about it. */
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
    if (event.kind !== "turn_ended" || event.status === "cancelled") continue;
    if (event.status === "failed") return { kind: "failure", text: event.reason };
    const said = chat.items.findLast((item) => item.kind === "text" && item.from === "bot");
    return said ? { kind: "reply", text: firstLine(said) } : null;
  }
  return null;
}

/** The Bots, settings and apps of the mock, with conversations that come from agentd. */
export function createNative({ shell, saved, onRefused, onTrouble, onNews }: NativeOptions): NativeCore {
  const links = new Map<string, Link>();
  const unsent = new Map<string, Outgoing>();
  const listeners = new Set<() => void>();
  let viewing = "";
  let offline: Conversation | null = null;

  const mock = createMock({
    saved: {
      read: () => saved.read() ?? roster(),
      write: (world) => saved.write({ ...world, conversations: reactions(world.conversations) }),
    },
    delay: 0,
  });

  const compose = (): World => {
    const world = mock.snapshot();
    const conversations = Object.entries(world.conversations).map(([id, conversation]) => {
      const link = links.get(id);
      return [id, link && !link.history ? conversation : (offline ?? LOADING)] as const;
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

  /** A message whose turn began has arrived, even when the daemon's answer to it was lost. */
  function noteStarts(botId: string, events: readonly AgentEvent[]) {
    const message = unsent.get(botId);
    if (!message || !events.some((event) => event.kind === "turn_started" && event.turnId === message.turnId)) return;
    message.started = true;
    unsent.delete(botId);
  }

  function show(botId: string, { chat, deciding }: Link, unread: boolean) {
    const world = mock.inspect();
    const before = new Map((world.conversations[botId] ?? []).map((item) => [item.id, item]));
    const items = chat.items.map((item) => marked(item, before.get(item.id), deciding.has(item.id)));
    const last = items.findLast((item) => item.kind === "text");
    const preview = last ? firstLine(last) : "";
    const { [botId]: _, ...status } = world.status;
    mock.replace({
      conversations: { ...world.conversations, [botId]: items },
      status: chat.status ? { ...status, [botId]: chat.status } : status,
      bots: world.bots.map((bot) => (bot.id === botId ? { ...bot, preview, ...(unread && { unread }) } : bot)),
    });
  }

  function onUpdate(botId: string, link: Link, update: FollowUpdate) {
    if (links.get(botId) !== link) return;
    switch (update.kind) {
      case "opening":
        link.history = update.lastSeq > 0 ? { lastSeq: update.lastSeq } : null;
        offline = null;
        if (link.history) publish();
        break;
      case "cleared":
        link.chat = emptyChat;
        link.history = null;
        link.deciding.clear();
        break;
      case "events": {
        noteStarts(botId, update.events);
        link.chat = addEvents(link.chat, update.events);
        const { history } = link;
        if (history) {
          if (history.lastSeq !== null && (update.events.at(-1)?.seq ?? 0) >= history.lastSeq) link.history = null;
          break;
        }
        const news = newsIn(update.events, link.chat);
        show(botId, link, news !== null && viewing !== botId);
        const bot = botOf(botId);
        if (news && bot) onNews({ ...news, bot });
        return;
      }
    }
    if (!link.history) show(botId, link, false);
  }

  function followAll() {
    const { bots } = mock.inspect();
    for (const id of links.keys()) if (!bots.some((bot) => bot.id === id)) links.delete(id);
    for (const { id } of bots) {
      if (links.has(id)) continue;
      const link: Link = { chat: emptyChat, history: { lastSeq: null }, deciding: new Set() };
      links.set(id, link);
      shell.follow(id, (update) => onUpdate(id, link, update)).catch(onTrouble);
    }
    publish();
  }

  return {
    ...mock,
    snapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },

    async load() {
      await mock.load();
      followAll();
    },
    open(botId) {
      viewing = botId;
      mock.open(botId);
    },
    reset() {
      shell.resetConversations().then(() => {
        unsent.clear();
        links.clear();
        mock.replace(roster());
        followAll();
      }).catch(onTrouble);
    },

    send({ botId, text, replyTo }) {
      const bot = botOf(botId);
      const md = text.trim();
      if (!bot || !md) return;
      const quoted = mock.inspect().conversations[botId]?.find((item) => item.id === replyTo);
      const line = quoted && firstLine(quoted);
      const full = line ? withQuote(md, line) : md;
      /* The daemon starts a turn once per id, so a second try with the same id cannot send the message twice. */
      const before = unsent.get(botId);
      const message = before?.text === full ? before : { text: full, turnId: crypto.randomUUID(), started: false };
      unsent.set(botId, message);
      shell.sendMessage({ botId, botName: bot.name, text: full, turnId: message.turnId }).then(
        () => {
          if (unsent.get(botId) === message) unsent.delete(botId);
        },
        (error: unknown) => {
          if (!message.started) onRefused({ botId, text: md, ...(replyTo && { replyTo }) }, error);
        },
      );
    },
    stop(botId) {
      const turnId = links.get(botId)?.chat.turnId;
      if (turnId) shell.stopTurn({ botId, turnId }).catch(onTrouble);
    },
    resolveApproval({ botId, itemId, allow }) {
      const link = links.get(botId);
      if (!link || link.deciding.has(itemId)) return;
      link.deciding.add(itemId);
      show(botId, link, false);
      shell.decide({ botId, callId: itemId, allow }).catch((error: unknown) => {
        link.deciding.delete(itemId);
        if (links.get(botId) === link) show(botId, link, false);
        onTrouble(error);
      });
    },
    endVoiceChat() {},

    createBot(look) {
      const id = `bot-${crypto.randomUUID()}`;
      const { bots, conversations } = mock.inspect();
      mock.replace({ bots: withNewBot(bots, freshBot(id, look)), conversations: { ...conversations, [id]: [] } });
      followAll();
      return id;
    },
    deleteBot(botId) {
      links.delete(botId);
      unsent.delete(botId);
      mock.deleteBot(botId);
      shell.forgetBot(botId).catch(onTrouble);
    },

    isWaiting: (botId) => links.get(botId)?.chat.waiting ?? false,
    setAgentd(state) {
      const label = state.state === "unavailable" ? `Orbit is not connected. ${state.reason}` : null;
      const shown = offline?.phase === "ready" ? offline.items[0] : undefined;
      if (label === (shown?.kind === "note" ? shown.label : null)) return;
      offline = label === null ? null : { phase: "ready", items: [{ id: "offline", kind: "note", label }] };
      publish();
    },
    adopt({ bots, apps }) {
      const { conversations, bots: known } = mock.inspect();
      const previews = new Map(known.map(({ id, preview }) => [id, preview]));
      mock.replace({
        bots: bots.map((bot) => ({ ...bot, preview: previews.get(bot.id) ?? bot.preview })),
        conversations: Object.fromEntries(bots.map(({ id }) => [id, conversations[id] ?? []])),
        apps,
      });
      followAll();
    },
  };
}
