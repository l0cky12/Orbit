(function () {
  const { state, actions } = Skydocked;
  const runs = new Map();

  const pause = (ms, signal) =>
    new Promise((resolve, reject) => {
      const timer = setTimeout(resolve, ms);
      signal.addEventListener("abort", () => {
        clearTimeout(timer);
        reject(signal.reason);
      }, { once: true });
    });

  const setStatus = (id, status) => {
    const next = { ...state.status };
    if (status) next[id] = status;
    else delete next[id];
    Skydocked.set({ status: next });
  };

  function push(id, item) {
    const full = { id: Skydocked.data.nextId(), ...item };
    Skydocked.messages(id).push(full);
    const bot = Skydocked.bot(id);
    if (item.kind === "text") bot.preview = Skydocked.plainText(full).split("\n")[0];
    if (item.from !== "user" && state.selected !== id) bot.unread = true;
    if (item.kind === "text" && item.from === "bot" && state.selected === id) Skydocked.announce(`${bot.name}: ${Skydocked.plainText(full)}`);
    Skydocked.touch("messages", "bots");
    return full;
  }

  async function run(id, script) {
    runs.get(id)?.abort();
    const control = new AbortController();
    runs.set(id, control);
    Skydocked.bot(id).resting = false;
    const turn = {
      wait: (ms) => pause(ms, control.signal),
      onAbort: (cleanup) => control.signal.addEventListener("abort", cleanup, { once: true }),
      status: (mood, label) => setStatus(id, { state: mood, label }),
      push: (item) => push(id, item),
      say: (md, extra) => push(id, { kind: "text", from: "bot", md, ...extra }),
      async think(ms = 1500, label = "Thinking") {
        turn.status("thinking", label);
        await turn.wait(ms);
      },
      async work(title, app, steps, took) {
        const item = push(id, { kind: "tool", title, app, state: "running", took, steps: steps.map((s) => ({ label: s })) });
        turn.onAbort(() => {
          if (item.state !== "running") return;
          item.state = "stopped";
          item.took = "Stopped";
          for (const step of item.steps) step.active = false;
          Skydocked.touch("messages");
        });
        turn.status("working", title);
        for (const step of item.steps) {
          step.active = true;
          Skydocked.touch("messages");
          await turn.wait(1100);
          step.active = false;
          step.done = true;
        }
        item.state = "done";
        Skydocked.touch("messages");
      },
    };
    try {
      await script(turn);
    } catch (error) {
      if (error !== control.signal.reason) throw error;
    } finally {
      if (runs.get(id) === control) {
        runs.delete(id);
        setStatus(id, null);
      }
    }
  }

  const SCRIPTS = [
    [/\b(mockup|banner|image|picture|photo|poster|draw)\b/i, async (turn) => {
      await turn.think();
      turn.status("working", "Drafting");
      const shot = turn.push({ kind: "images", from: "bot", items: [{ name: "Direction A.png", scene: "dawn", pending: true }, { name: "Direction B.png", scene: "coast", pending: true }] });
      turn.onAbort(() => {
        if (!shot.items.some((picture) => picture.pending)) return;
        shot.kind = "note";
        shot.label = "Image generation stopped";
        delete shot.items;
        Skydocked.touch("messages");
      });
      await turn.wait(2200);
      for (const picture of shot.items) picture.pending = false;
      Skydocked.touch("messages");
      await turn.wait(700);
      turn.say("Two directions to start. **A** is warmer and leaves the left third open for a headline. **B** is calmer. Which one feels closer?");
    }],
    [/\b(email|e-mail|send|message|invite)\b/i, async (turn) => {
      await turn.think(1700, "Drafting");
      turn.push({
        kind: "draft", app: "Mail", icon: "mail", state: "open", title: "To Harbor Print Co.", lead: "Subject", leadValue: "Tidepool poster run",
        body: "Hi there,\n\nCould you quote 200 A2 posters on uncoated stock, delivered by the 14th? The artwork is ready to go.\n\nThanks,\nSam", action: "Send",
      });
    }],
    [/\b(run|test|tests|build|fix|bug|code|function|script)\b/i, async (turn) => {
      await turn.think(1300);
      await turn.work("Checking the project", "terminal", ["Read the failing case", "Change one line", "Run the suite"], "4s");
      await turn.think(700);
      turn.say("Fixed. The parser dropped the last tide of the day because the range was exclusive.\n\n```rust\nfor tide in tides.range(start..=end) {\n    table.push(tide.height);\n}\n```\n\nAll 48 tests pass.");
    }],
    [/\b(every|remind|schedule|routine|daily|weekly)\b/i, async (turn) => {
      await turn.think();
      turn.push({ kind: "question", title: "When should this run?", state: "open", other: true, options: ["Every weekday morning", "Every Friday afternoon", "Only when I ask"] });
    }],
    [/\b(buy|order|book|pay|delete|remove|publish)\b/i, async (turn) => {
      await turn.think(1400);
      turn.push({
        kind: "approval", app: "Browser", icon: "globe", state: "open", title: "Submit the form on harborprint.example?",
        body: "This places the request you just described.", detail: "Form fields: name, quantity, delivery date. No payment details are included.", rule: "Submit forms",
      });
    }],
    [/\b(report|page|document|doc|write|summary|summarise|summarize|notes|plan)\b/i, async (turn) => {
      await turn.think(1200, "Exploring");
      await turn.work("Putting it together", "page", ["Gather the notes", "Write a first pass", "Check the numbers"], "3s");
      turn.push({ kind: "files", from: "bot", items: [{ name: "First pass", type: "Page", size: "3 min read", tone: "blue" }] });
      await turn.wait(500);
      turn.say("Here is a first pass. The open questions are at the end so they are easy to find.");
    }],
  ];
  const SMALL_TALK = [
    "Got it. I'll start with the part that is hardest to undo, then show you before I go further.",
    "That works. Two things would help me: who is this for, and when do you need it?",
    "Makes sense. I'd keep it small first:\n\n1. Agree on the outcome\n2. Try one version\n3. Look at it together",
    "Good question. Short answer, yes. The longer answer depends on how often you expect it to change.",
  ];
  let talked = 0;

  function reply(id, text) {
    const script = SCRIPTS.find(([pattern]) => pattern.test(text))?.[1];
    return run(id, script || (async (turn) => {
      await turn.think(1600);
      turn.say(SMALL_TALK[talked++ % SMALL_TALK.length]);
    }));
  }

  const clock = () => `Today ${new Date().toLocaleTimeString("en-US", { hour: "numeric", minute: "2-digit" })}`;
  const stamped = new Set();

  Skydocked.send = function (text) {
    const id = state.selected;
    const md = text.trim();
    if (!md) return;
    for (const item of Skydocked.messages(id)) if (item.kind === "question" && item.state === "open") item.state = "skipped";
    if (!stamped.has(id)) {
      stamped.add(id);
      Skydocked.messages(id).push({ id: Skydocked.data.nextId(), kind: "time", label: clock() });
    }
    const quoted = state.replyTo && Skydocked.messages(id).find((m) => m.id === state.replyTo);
    push(id, { kind: "text", from: "user", md, ...(quoted && { replyTo: Skydocked.plainText(quoted).split("\n")[0] }) });
    Skydocked.set({ drafts: { ...state.drafts, [id]: "" }, replyTo: null });
    reply(id, md);
  };

  function answer(item) {
    const words = [...(item.answer || []).map((i) => item.options[i]), item.otherText?.trim()].filter(Boolean);
    if (!words.length) return document.querySelector(`[data-id="${item.id}"] .option-input`)?.focus();
    item.state = "answered";
    Skydocked.touch("messages");
    run(state.selected, async (turn) => {
      await turn.think(1500);
      turn.say(`${words.join(" and ")}. Good, that gives me enough to begin. I'll check in when there is something to look at.`);
    });
  }
  actions["toggle-option"] = (el) => {
    const item = Skydocked.itemOf(el);
    const index = Number(el.dataset.index);
    if (!item.multi) {
      item.answer = [index];
      item.otherText = "";
      return answer(item);
    }
    const chosen = new Set(item.answer);
    if (!chosen.delete(index)) chosen.add(index);
    item.answer = [...chosen].sort((a, b) => a - b);
    el.setAttribute("aria-checked", String(chosen.has(index)));
  };
  actions["submit-question"] = (el) => answer(Skydocked.itemOf(el));

  const toggleFold = (el) => {
    const item = Skydocked.itemOf(el);
    item.expanded = !item.expanded;
    el.setAttribute("aria-expanded", String(item.expanded));
    el.closest(".card").querySelector(".fold").toggleAttribute("data-open", item.expanded);
  };
  actions["toggle-tool"] = toggleFold;
  actions["toggle-details-text"] = toggleFold;

  actions["approval-allow"] = (el) => {
    const item = Skydocked.itemOf(el);
    run(state.selected, async (turn) => {
      item.state = "processing";
      turn.onAbort(() => {
        if (item.state !== "processing") return;
        item.state = "open";
        Skydocked.touch("messages");
      });
      Skydocked.touch("messages");
      turn.status("working", "Working");
      await turn.wait(1300);
      item.state = "allowed";
      Skydocked.touch("messages");
      await turn.wait(900);
      turn.say("Done. This was a simulation, so nothing left this window.");
    });
  };
  actions["approval-deny"] = (el) => {
    Skydocked.itemOf(el).state = "denied";
    Skydocked.touch("messages");
    run(state.selected, async (turn) => {
      await turn.think(1100);
      turn.say("Understood, I won't do that. Tell me what you'd like instead.");
    });
  };

  actions["draft-edit"] = (el) => {
    const item = Skydocked.itemOf(el);
    item.state = item.state === "editing" ? "open" : "editing";
    Skydocked.touch("messages");
    document.querySelector(`[data-id="${item.id}"] textarea`)?.focus();
  };
  const closeDraft = (outcome) => (el) => {
    Skydocked.itemOf(el).state = outcome;
    Skydocked.touch("messages");
    Skydocked.toast(outcome === "sent" ? "Simulated. No message was sent." : "Draft discarded");
  };
  actions["draft-send"] = closeDraft("sent");
  actions["draft-discard"] = closeDraft("discarded");
  actions.stop = () => runs.get(state.selected)?.abort();

  let reader = 0;
  const clearReading = () => {
    clearInterval(reader);
    globalThis.CSS.highlights?.delete("reading");
    if (state.reading) Skydocked.set({ reading: null });
  };
  Skydocked.readAloud = function (item) {
    clearReading();
    const bubble = document.querySelector(`[data-id="${item.id}"] .bubble`);
    if (!bubble) return;
    const words = [];
    const walker = document.createTreeWalker(bubble, NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      for (const match of walker.currentNode.data.matchAll(/\S+/g)) {
        const range = new Range();
        range.setStart(walker.currentNode, match.index);
        range.setEnd(walker.currentNode, match.index + match[0].length);
        words.push(range);
      }
    }
    let at = 0;
    Skydocked.set({ reading: { id: item.id, paused: false } });
    reader = setInterval(() => {
      if (state.reading?.paused) return;
      if (at >= words.length || !bubble.isConnected) return clearReading();
      if (globalThis.Highlight) CSS.highlights.set("reading", new Highlight(words[at]));
      at += 1;
    }, 300 / Skydocked.current().voice.speed);
  };
  actions["read-pause"] = () => Skydocked.set({ reading: { ...state.reading, paused: !state.reading.paused } });
  actions["read-stop"] = clearReading;

  actions.dictate = () => Skydocked.set({ recording: true });
  actions["dictate-cancel"] = () => Skydocked.set({ recording: false });
  actions["dictate-done"] = () => {
    const id = state.selected;
    const spoken = "Could you put together a short plan for the launch week?";
    Skydocked.set({ recording: false, drafts: { ...state.drafts, [id]: [state.drafts[id], spoken].filter(Boolean).join(" ") } });
    document.getElementById("composer-input").focus();
  };
  actions["voice-chat"] = () => Skydocked.set({ voiceChat: true, voiceMuted: false });
  actions["voice-mute"] = () => Skydocked.set({ voiceMuted: !state.voiceMuted });
  actions["voice-end"] = () => {
    Skydocked.set({ voiceChat: false });
    push(state.selected, { kind: "event", icon: "voice", lead: "Voice chat ended", detail: "Simulated" });
  };

  Skydocked.select = function (id) {
    clearReading();
    Skydocked.bot(id).unread = false;
    Skydocked.set({ selected: id, drawer: null, replyTo: null, find: null, recording: false, voiceChat: false, query: "", filter: "all", expandedGroups: null });
    Skydocked.touch("bots");
  };
  Skydocked.addBot = function ({ name, shape, color }) {
    const id = `bot-${Skydocked.data.nextId()}`;
    const suggestion = { icon: "clock", label: "Create a routine" };
    Skydocked.data.bots.splice(1, 0, {
      id, name, shape, color, preview: "", about: "", routines: [], tasks: [], suggestions: [suggestion],
      computer: { state: "asleep" }, voice: { name: Skydocked.data.voices[0].name, speed: 1 }, language: "Auto-detect",
    });
    stamped.add(id);
    Skydocked.messages(id).push({ id: Skydocked.data.nextId(), kind: "time", label: clock() });
    Skydocked.select(id);
    run(id, async (turn) => {
      await turn.think(1200);
      turn.say(`Hi, I'm ${name}. I'm new here, so tell me a little about what you need.`);
      await turn.wait(700);
      turn.push({ kind: "question", title: "What should I help with first?", subtitle: "Pick as many as you like", state: "open", multi: true, other: true, options: ["Writing and editing", "Research", "Planning my week", "Keeping an eye on things"] });
    });
  };
  Skydocked.removeBot = function (bot) {
    runs.get(bot.id)?.abort();
    const { bots } = Skydocked.data;
    bots.splice(bots.indexOf(bot), 1);
    delete Skydocked.data.conversations[bot.id];
    if (state.selected === bot.id) Skydocked.select(bots[0].id);
    else Skydocked.touch("bots");
  };
})();
