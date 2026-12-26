import { forgetFiles } from "./attachments/store";
import { forkName } from "./fork";
import { sampleWithRuns, voices } from "./sample";
import { activeRun, isActive, isWaiting, runScript } from "./routines";
import type { SavedWorld } from "./saved";
import { greet, replyTo, replyToAnswer, type Script, type Turn } from "./script";
import { clock, firstLine } from "./text";
import type {
  Bot, Conversation, Core, Item, ItemRef, LibraryItem, Look, NewItem, RoutineRun, Status, World,
} from "./types";

type Of<K extends Item["kind"]> = Extract<Item, { kind: K }>;

export interface MockWorld {
  readonly bots: readonly Bot[];
  readonly runs: World["runs"];
  readonly conversations: Readonly<Record<string, readonly Item[]>>;
  readonly library: Readonly<Record<string, readonly LibraryItem[]>>;
  readonly apps: World["apps"];
  readonly status: World["status"];
}

export interface Mock extends Core {
  inspect(): MockWorld;
  replace(patch: Partial<MockWorld>): void;
  /** Gives the id of a new Bot that has the conversation up to and including this message. */
  forkBot(ref: ItemRef): Promise<string>;
}

const EMPTY: MockWorld = { bots: [], runs: [], conversations: {}, library: {}, apps: [], status: {} };
const LOADING = { phase: "loading" } as const;

const isKind = <K extends Item["kind"]>(item: Item, kind: K): item is Of<K> => item.kind === kind;

const without = <T>(entries: Readonly<Record<string, T>>, key: string): Record<string, T> =>
  Object.fromEntries(Object.entries(entries).filter(([name]) => name !== key));

function settle(item: Item): Item | null {
  switch (item.kind) {
    case "tool":
      return item.state === "running"
        ? { ...item, state: "done", took: "Stopped", steps: item.steps.map((step) => ({ ...step, active: false })) }
        : item;
    case "approval":
      return item.state === "processing" ? { ...item, state: "open" } : item;
    case "images": {
      const items = item.items.filter((picture) => !picture.pending);
      return items.length === item.items.length ? item : items.length > 0 ? { ...item, items } : null;
    }
    default:
      return item;
  }
}

const settled = (items: readonly Item[]): readonly Item[] => items.map(settle).filter((item) => item !== null);

const pause = (ms: number, signal: AbortSignal) =>
  new Promise<void>((resolve, reject) => {
    const timer = setTimeout(resolve, ms);
    signal.addEventListener("abort", () => {
      clearTimeout(timer);
      reject(signal.reason);
    }, { once: true });
  });

export interface SavedCopy {
  read(): SavedWorld | undefined;
  write(world: SavedWorld): void;
}

export const freshBot = (id: string, { name, shape, color }: Look): Bot => ({
  id, name, shape, color, preview: "", about: "", routines: [], tasks: [],
  suggestions: [{ icon: "clock", label: "Create a routine" }], computer: { state: "asleep" },
  voice: { name: voices[0].name, speed: 1 }, language: "Auto-detect",
});

/** Routines, tasks and the place in the sidebar stay with the Bot that they were made for. */
export const forkedBot = (id: string, source: Bot, bots: readonly Bot[]): Bot => {
  const { about, instructions, selection, voice, language, apps } = source;
  const look = { ...source, name: forkName(source.name, bots.map(({ name }) => name)) };
  return { ...freshBot(id, look), about, voice, language, ...(instructions && { instructions }), ...(selection && { selection }), ...(apps && { apps }) };
};

export const withNewBot = ([first, ...rest]: readonly Bot[], bot: Bot): readonly Bot[] => (first ? [first, bot, ...rest] : [bot]);

export function createMock({ saved, delay, resetWorld = sampleWithRuns }: {
  saved: SavedCopy;
  delay: number;
  resetWorld?: () => SavedWorld;
}): Mock {
  let world = EMPTY;
  let loaded = false;
  let viewing = "";
  let view: World = { ...EMPTY, conversations: {}, phase: "loading" };
  let opened: ReadonlySet<string> = new Set();
  const ready = new Map<readonly Item[], Conversation>();
  const listeners = new Set<() => void>();
  const turns = new Map<string, AbortController>();
  const stamped = new Set<string>();

  const conversation = (id: string, items: readonly Item[]): Conversation => {
    if (delay > 0 && botOf(id) && !opened.has(id)) return LOADING;
    const known = ready.get(items) ?? { phase: "ready", items };
    ready.set(items, known);
    return known;
  };

  const publish = () => {
    const entries = Object.entries(world.conversations);
    for (const items of ready.keys()) if (!entries.some(([, current]) => current === items)) ready.delete(items);
    view = {
      ...world,
      phase: loaded ? "ready" : "loading",
      conversations: Object.fromEntries(entries.map(([id, items]) => [id, conversation(id, items)])),
    };
    for (const listener of [...listeners]) listener();
  };

  const save = () => {
    const { bots, runs, conversations, library, apps } = world;
    saved.write({ bots, runs, conversations, library, apps });
  };

  const update = (patch: Partial<MockWorld>) => {
    world = { ...world, ...patch };
    publish();
    if (loaded) save();
  };

  const nextId = () => `m${crypto.getRandomValues(new Uint32Array(4)).join("-")}`;
  const botOf = (id: string) => world.bots.find((bot) => bot.id === id);
  const runOf = (id: string) => world.runs.find((run) => run.id === id);
  const itemsOf = (id: string) => world.conversations[id] ?? [];

  const editBot = (id: string, change: (bot: Bot) => Bot) =>
    update({ bots: world.bots.map((bot) => (bot.id === id ? change(bot) : bot)) });

  const setOutcome = (id: string, outcome: RoutineRun["outcome"]) => {
    if (runOf(id)) update({ runs: world.runs.map((run) => (run.id === id ? { ...run, outcome } : run)) });
  };

  const editItems = (id: string, change: (items: readonly Item[]) => readonly Item[]) => {
    if (botOf(id) || runOf(id)) update({ conversations: { ...world.conversations, [id]: change(itemsOf(id)) } });
  };

  const editItem = <K extends Item["kind"]>({ botId, itemId }: ItemRef, kind: K, change: (item: Of<K>) => Item) =>
    editItems(botId, (items) => items.map((item) => (item.id === itemId && isKind(item, kind) ? change(item) : item)));

  const findItem = <K extends Item["kind"]>({ botId, itemId }: ItemRef, kind: K): Of<K> | undefined =>
    itemsOf(botId).filter((item) => isKind(item, kind)).find((item) => item.id === itemId);

  const setStatus = (id: string, status: Status | null) =>
    update({ status: status ? { ...world.status, [id]: status } : without(world.status, id) });

  function push(id: string, item: NewItem): string {
    const logged = item.kind === "tool" || item.kind === "approval";
    const full = { ...item, id: nextId(), ...(logged && { at: Date.now() }) };
    editItems(id, (items) => [...items, full]);
    const fromUser = "from" in item && item.from === "user";
    const unread = !fromUser && viewing !== id;
    if (item.kind === "text" || unread) {
      editBot(id, (bot) => ({
        ...bot,
        ...(item.kind === "text" && { preview: firstLine(full) }),
        ...(unread && { unread: true }),
      }));
    }
    return full.id;
  }

  function interrupt(id: string) {
    const run = turns.get(id);
    if (!run) return;
    turns.delete(id);
    run.abort();
    editItems(id, settled);
    setStatus(id, null);
  }

  async function run(id: string, script: Script) {
    interrupt(id);
    const control = new AbortController();
    const { signal } = control;
    turns.set(id, control);
    setOutcome(id, "running");
    if (botOf(id)?.resting) editBot(id, (bot) => ({ ...bot, resting: false }));
    const turn: Turn = {
      wait: (ms) => pause(ms, signal),
      status: (state, label) => setStatus(id, { state, label }),
      push: (item) => push(id, item),
      say: (md) => {
        push(id, { kind: "text", from: "bot", md });
      },
      async think(ms = 1500, label = "Thinking") {
        turn.status("thinking", label);
        await turn.wait(ms);
      },
      async work({ title, app, steps, took }) {
        const itemId = push(id, { kind: "tool", title, app, state: "running", took, steps: steps.map((label) => ({ label })) });
        const mark = (at: number, state: { active: boolean; done: boolean }) =>
          editItem({ botId: id, itemId }, "tool", (item) => ({
            ...item,
            steps: item.steps.map((step, i) => (i === at ? { ...step, ...state } : step)),
          }));
        turn.status("working", title);
        for (const at of steps.keys()) {
          mark(at, { active: true, done: false });
          await turn.wait(1100);
          mark(at, { active: false, done: true });
        }
        editItem({ botId: id, itemId }, "tool", (item) => ({ ...item, state: "done" }));
      },
      showPictures: (itemId) =>
        editItem({ botId: id, itemId }, "images", (item) => ({
          ...item,
          items: item.items.map(({ name, scene }) => ({ name, scene })),
        })),
    };
    try {
      await script(turn);
      setOutcome(id, isWaiting(itemsOf(id)) ? "waiting_approval" : "completed");
    } catch (error) {
      if (error === signal.reason) return;
      setOutcome(id, "failed");
      throw error;
    } finally {
      if (turns.get(id) === control) {
        turns.delete(id);
        setStatus(id, null);
      }
    }
  }

  function stop(id: string) {
    const run = runOf(id);
    if (!turns.has(id) && !isWaiting(itemsOf(id))) return;
    const inTool = itemsOf(id).some((item) => item.kind === "tool" && item.state === "running");
    const isPending = ({ state }: Of<"approval">) => state === "processing" || state === "open";
    editItems(id, (items) =>
      items.map((item) => (item.kind === "approval" && isPending(item) ? { ...item, state: "stopped" } : item)));
    interrupt(id);
    if (run || !inTool) push(id, { kind: "note", label: "Stopped" });
    setOutcome(id, "stopped");
  }

  function dropRuns(routineIds: readonly string[]) {
    const gone = world.runs.filter(({ routineId }) => routineIds.includes(routineId)).map(({ id }) => id);
    for (const id of gone) interrupt(id);
    update({
      runs: world.runs.filter(({ id }) => !gone.includes(id)),
      conversations: gone.reduce(without, world.conversations),
    });
  }

  const stamp = (id: string) => {
    if (stamped.has(id)) return;
    stamped.add(id);
    const at = Date.now();
    push(id, { kind: "time", label: clock(at), at });
  };

  function answer(ref: ItemRef) {
    const item = findItem(ref, "question");
    if (item?.state !== "open") return;
    const words = [...(item.answer ?? []).map((at) => item.options[at]), item.otherText?.trim()].filter((word) => !!word);
    if (words.length === 0) return;
    editItem(ref, "question", (question) => ({ ...question, state: "answered" }));
    void run(ref.botId, replyToAnswer(words.map(String)));
  }

  const startWith = ({ bots, conversations, library, apps, runs = [] }: SavedWorld) => {
    for (const id of turns.keys()) interrupt(id);
    stamped.clear();
    loaded = true;
    const kept = Object.fromEntries([...bots, ...runs].map(({ id }) => [id, settled(conversations[id] ?? [])]));
    world = {
      bots, library, apps, status: {}, conversations: kept,
      runs: runs.map((run) => (isActive(run) ? { ...run, outcome: isWaiting(kept[run.id] ?? []) ? "waiting_approval" : "stopped" } : run)),
    };
    publish();
  };

  return {
    snapshot: () => view,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    inspect: () => world,
    replace: update,

    /* Loading saves nothing. A browser can fail to show what it holds, and the sample must not replace that. */
    async load() {
      if (delay > 0) await new Promise((resolve) => setTimeout(resolve, delay));
      startWith(saved.read() ?? sampleWithRuns());
    },
    open(botId) {
      viewing = botId;
      if (delay === 0 || opened.has(botId)) return;
      setTimeout(() => {
        opened = new Set([...opened, botId]);
        publish();
      }, delay);
    },
    reset() {
      startWith(resetWorld());
      save();
      forgetFiles().catch((error) => console.warn("Orbit could not delete the attached files.", error));
    },

    send({ botId, text, replyTo: quotedId }) {
      const md = text.trim();
      if (!md || !botOf(botId)) return;
      editItems(botId, (items) =>
        items.map((item) => (item.kind === "question" && item.state === "open" ? { ...item, state: "skipped" } : item)));
      stamp(botId);
      const quoted = itemsOf(botId).find((item) => item.id === quotedId);
      push(botId, { kind: "text", from: "user", md, ...(quoted && { replyTo: firstLine(quoted) }) });
      void run(botId, replyTo(md));
    },
    stop,
    chooseOption({ option, ...ref }) {
      const item = findItem(ref, "question");
      if (item?.state !== "open") return;
      if (!item.multi) {
        editItem(ref, "question", (question) => ({ ...question, answer: [option], otherText: "" }));
        answer(ref);
        return;
      }
      const chosen = new Set(item.answer);
      if (!chosen.delete(option)) chosen.add(option);
      editItem(ref, "question", (question) => ({ ...question, answer: [...chosen].sort((a, b) => a - b) }));
    },
    writeOther: ({ text, ...ref }) => editItem(ref, "question", (item) => ({ ...item, otherText: text })),
    answer,
    resolveApproval({ allow, ...ref }) {
      if (findItem(ref, "approval")?.state !== "open") return;
      const decide = (state: Of<"approval">["state"]) => editItem(ref, "approval", (item) => ({ ...item, state }));
      if (!allow) {
        decide("denied");
        void run(ref.botId, async (turn) => {
          await turn.think(1100);
          turn.say(runOf(ref.botId)
            ? "Understood. I left that step out, and the run is finished."
            : "Understood, I won't do that. Tell me what you'd like instead.");
        });
        return;
      }
      void run(ref.botId, async (turn) => {
        decide("processing");
        turn.status("working", "Working");
        await turn.wait(1300);
        decide("allowed");
        await turn.wait(900);
        turn.say("Done. This was a simulation, so nothing left this window.");
      });
    },
    async answerVaultForm({ values, ...ref }) {
      editItem(ref, "approval", (item) => (item.state === "open" ? { ...item, state: values ? "allowed" : "denied" } : item));
    },
    setAlways: ({ always, ...ref }) => editItem(ref, "approval", (item) => ({ ...item, always })),
    setDraft: ({ state, ...ref }) => editItem(ref, "draft", (item) => ({ ...item, state })),
    writeDraft: ({ body, ...ref }) => editItem(ref, "draft", (item) => ({ ...item, body })),
    setExpanded({ expanded, ...ref }) {
      editItem(ref, "tool", (item) => ({ ...item, expanded }));
      editItem(ref, "approval", (item) => ({ ...item, expanded }));
    },
    react: ({ emoji, ...ref }) =>
      editItem(ref, "text", ({ reaction: _, ...item }) => (emoji ? { ...item, reaction: emoji } : item)),
    endVoiceChat(botId) {
      push(botId, { kind: "event", icon: "voice", lead: "Voice chat ended", detail: "Simulated" });
    },

    createBot(look) {
      const id = `bot-${nextId()}`;
      opened = new Set([...opened, id]);
      viewing = id;
      update({
        bots: withNewBot(world.bots, freshBot(id, look)),
        conversations: { ...world.conversations, [id]: [] },
      });
      stamp(id);
      void run(id, greet(look.name));
      return id;
    },
    async forkBot({ botId, itemId }) {
      const source = botOf(botId);
      const end = itemsOf(botId).findIndex((item) => item.id === itemId) + 1;
      if (!source || end === 0) throw new Error("That message is no longer in the conversation.");
      const id = `bot-${nextId()}`;
      const items = itemsOf(botId).slice(0, end).map((item) => ({ ...item, id: nextId() }));
      const last = items.findLast((item) => item.kind === "text");
      opened = new Set([...opened, id]);
      update({
        bots: withNewBot(world.bots, { ...forkedBot(id, source, world.bots), preview: last ? firstLine(last) : "" }),
        conversations: { ...world.conversations, [id]: items },
      });
      return id;
    },
    updateBot: ({ botId, patch }) => editBot(botId, (bot) => ({ ...bot, ...patch })),
    moveBot({ botId, section }) {
      const moved = botOf(botId);
      if (!moved) return;
      const { section: _, ...bot } = moved;
      const others = world.bots.filter((other) => other.id !== botId);
      const last = others.findLastIndex((other) => (other.section ?? "") === section);
      const at = last < 0 ? others.length : last + 1;
      update({ bots: others.toSpliced(at, 0, { ...bot, pinned: false, ...(section && { section }) }) });
    },
    deleteBot(botId) {
      interrupt(botId);
      dropRuns((botOf(botId)?.routines ?? []).map(({ id }) => id));
      update({
        bots: world.bots.filter((bot) => bot.id !== botId),
        conversations: without(world.conversations, botId),
        library: without(world.library, botId),
      });
    },
    saveRoutine({ botId, routine: { id, ...routine } }) {
      const full = { ...routine, id: id ?? `r-${nextId()}` };
      editBot(botId, (bot) => ({
        ...bot,
        routines: id ? bot.routines.map((other) => (other.id === id ? full : other)) : [...bot.routines, full],
      }));
      return full.id;
    },
    deleteRoutine({ botId, routineId }) {
      dropRuns([routineId]);
      editBot(botId, (bot) => ({ ...bot, routines: bot.routines.filter(({ id }) => id !== routineId) }));
    },
    runRoutine({ botId, routineId }) {
      const routine = botOf(botId)?.routines.find(({ id }) => id === routineId);
      if (!routine || activeRun(world.runs, routineId)) return;
      const id = `run-${nextId()}`;
      update({
        runs: [...world.runs, { id, routineId, startedAt: Date.now(), outcome: "running" }],
        conversations: { ...world.conversations, [id]: [] },
      });
      void run(id, runScript(routine));
    },
    setApp: ({ name, on }) => update({ apps: world.apps.map((app) => (app.name === name ? { ...app, on } : app)) }),
    removeLibraryItem: ({ botId, name }) =>
      update({ library: { ...world.library, [botId]: (world.library[botId] ?? []).filter((item) => item.name !== name) } }),
  };
}
