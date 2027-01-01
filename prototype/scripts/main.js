(function () {
  const { state, actions, params } = Skydocked;
  const root = document.documentElement;
  const app = document.getElementById("app");
  const arrowKeys = { "↑": "ArrowUp", "↓": "ArrowDown" };

  const sizes = { narrow: matchMedia("(max-width: 1099px)"), rail: matchMedia("(max-width: 899px)"), single: matchMedia("(max-width: 619px)") };
  const prefersDark = matchMedia("(prefers-color-scheme: dark)");

  function paintFrame() {
    root.dataset.theme = state.theme === "system" ? (prefersDark.matches ? "dark" : "light") : state.theme;
    const single = sizes.single.matches;
    app.classList.toggle("is-single", single);
    app.classList.toggle("is-narrow", state.narrow);
    app.classList.toggle("is-compact", !single && (state.compact || sizes.rail.matches));
    app.classList.toggle("has-details", Skydocked.detailsOpen());
    app.classList.toggle("has-drawer", single && state.drawer === "sidebar");
    app.classList.toggle("has-scrim", (state.narrow && state.drawer === "details") || (single && state.drawer === "sidebar"));
    document.getElementById("details").inert = !Skydocked.detailsOpen();
    document.getElementById("sidebar").inert = single && state.drawer !== "sidebar";
  }

  const AREAS = {
    sidebar: ["bots", "selected", "status", "compact", "narrow", "drawer"],
    chat: ["bots", "messages", "selected", "status", "drafts", "replyTo", "find", "details", "drawer", "narrow", "recording", "voiceChat", "voiceMuted", "reading"],
    details: ["bots", "messages", "details", "selected", "status", "tab", "filter", "query", "sort", "hiddenSuggestions", "expandedGroups"],
  };
  function render(changed) {
    const hit = (area) => !changed || AREAS[area].some((name) => changed.has(name));
    paintFrame();
    if (hit("sidebar")) Skydocked.renderSidebar();
    if (hit("chat")) Skydocked.renderChat();
    if (hit("details")) Skydocked.renderDetails();
  }
  Skydocked.render = render;

  actions["toggle-details"] = () =>
    Skydocked.set(state.narrow ? { drawer: state.drawer === "details" ? null : "details" } : { details: !state.details });
  actions["open-drawer"] = () => Skydocked.set({ drawer: "sidebar" });
  actions["close-panes"] = () => Skydocked.set({ drawer: null });
  actions["select-bot"] = (el) => Skydocked.select(el.dataset.bot);

  actions["set-tab"] = (el) => Skydocked.set({ tab: el.dataset.tab });
  actions["set-filter"] = (el) => Skydocked.set({ filter: el.dataset.filter });
  actions["library-clear"] = () => {
    Skydocked.set({ query: "", filter: "all" });
    document.getElementById("library-search").value = "";
  };
  actions["library-more"] = (el) => Skydocked.set({ expandedGroups: { ...state.expandedGroups, [el.dataset.group]: true } });
  actions["hide-suggestions"] = () => Skydocked.set({ hiddenSuggestions: { ...state.hiddenSuggestions, [state.selected]: true } });
  actions["use-suggestion"] = (el) => {
    if (el.textContent.trim() === "Create a routine") return actions["add-routine"](el);
    Skydocked.send(el.textContent.trim());
  };
  actions["toggle-routine"] = (el) => {
    const routine = Skydocked.current().routines.find((r) => r.id === el.dataset.routine);
    routine.on = !routine.on;
    el.setAttribute("aria-checked", String(routine.on));
  };

  actions["reply-cancel"] = () => Skydocked.set({ replyTo: null });
  actions["copy-code"] = (el) => Skydocked.copy(el.closest(".code").querySelector("code").textContent, "Copied code");
  const step = (by) => () => Skydocked.set({ find: { ...state.find, index: state.find.index + by, moved: true } });
  actions["find-next"] = step(1);
  actions["find-prev"] = step(-1);
  actions["find-close"] = () => Skydocked.set({ find: null });

  document.addEventListener("click", (event) => {
    const el = event.target.closest("[data-action]");
    if (el && !el.disabled) actions[el.dataset.action](el, event);
  });
  document.addEventListener("submit", (event) => {
    if (event.target.id !== "composer") return;
    event.preventDefault();
    const input = document.getElementById("composer-input");
    if (input) Skydocked.send(input.value);
  });
  document.addEventListener("input", (event) => {
    const { target } = event;
    if (target.id === "composer-input") {
      state.drafts[state.selected] = target.value;
      return Skydocked.fitComposer();
    }
    if (target.id === "find-input") return Skydocked.set({ find: { query: target.value, index: 0, moved: true } });
    if (target.dataset.input === "library") return Skydocked.set({ query: target.value });
    if (target.dataset.input === "draft") return (Skydocked.itemOf(target).body = target.value);
    if (target.dataset.input === "other") {
      Skydocked.itemOf(target).otherText = target.value;
      target.closest(".option-other").dataset.chosen = Boolean(target.value.trim());
    }
  });
  document.addEventListener("focusout", ({ target }) => {
    if (target.dataset?.input !== "name") return;
    const bot = Skydocked.current();
    bot.name = target.textContent.trim() || bot.name;
    target.textContent = bot.name;
    target.scrollLeft = 0;
    Skydocked.touch("bots");
  });
  document.addEventListener("contextmenu", (event) => {
    const row = event.target.closest("[data-bot]");
    const message = event.target.closest(".msg");
    if (!row && !message) return;
    if (!row && String(getSelection()).trim()) return;
    event.preventDefault();
    const point = { x: event.clientX, y: event.clientY };
    if (row) Skydocked.botMenu(point, Skydocked.bot(row.dataset.bot));
    else Skydocked.messageMenu(point, Skydocked.itemOf(message));
  });

  const jump = (by) => () => {
    const ids = [...document.querySelectorAll("#sidebar [data-bot]")].map((el) => el.dataset.bot);
    Skydocked.select(ids[(ids.indexOf(state.selected) + by + ids.length) % ids.length]);
  };
  const commands = {
    palette: () => actions["open-palette"](),
    create: () => actions["create-bot"](),
    compact: () => Skydocked.set({ compact: !state.compact }),
    settings: () => Skydocked.openSettings(),
    shortcuts: () => Skydocked.openShortcuts(),
    focus: () => document.getElementById("composer-input")?.focus(),
    find: () => (state.find ? document.getElementById("find-input").select() : Skydocked.set({ find: { query: "", index: 0 } })),
    unread() {
      Skydocked.current().unread = !Skydocked.current().unread;
      Skydocked.touch("bots");
    },
    dictate: () => (state.recording ? actions["dictate-done"]() : actions.dictate()),
    previous: jump(-1),
    next: jump(1),
    details: () => actions["toggle-details"](),
    apps: () => actions["open-apps"](),
  };
  const combos = new Map(
    Skydocked.shortcuts.flatMap(({ rows }) => rows.flatMap(({ binds }) => binds)).filter(([, id]) => id).map(([combo, id]) => {
      const parts = combo.split(" ");
      const key = parts.pop();
      return [`${parts.sort().join(" ")}|${(arrowKeys[key] || key).toLowerCase()}`, commands[id]];
    }),
  );
  function sendKey(event) {
    if (event.key !== "Enter" || event.isComposing) return false;
    if (event.target.dataset.input === "other") actions["submit-question"](event.target);
    else if (event.target.dataset.input === "name") event.target.blur();
    else if (event.target.id === "find-input") step(event.shiftKey ? -1 : 1)();
    else if (event.target.id === "composer-input" && !event.shiftKey && (!Skydocked.prefs.modifierSend || event.ctrlKey)) Skydocked.send(event.target.value);
    else return false;
    return true;
  }
  document.addEventListener("keydown", (event) => {
    if (sendKey(event)) return event.preventDefault();
    if (event.key === "Escape" && !event.defaultPrevented && !document.querySelector("dialog[open]") && !Skydocked.menuOpen()) {
      if (state.find) return Skydocked.set({ find: null });
      if (state.recording) return Skydocked.set({ recording: false });
      if (state.replyTo) return Skydocked.set({ replyTo: null });
      if (state.drawer) return Skydocked.set({ drawer: null });
    }
    const held = [event.altKey && "Alt", event.ctrlKey && "Ctrl", event.shiftKey && "Shift"].filter(Boolean).join(" ");
    if (!held || document.querySelector("dialog[open]")) return;
    const command = combos.get(`${held}|${event.key.toLowerCase()}`);
    const digit = held === "Ctrl" && /^[1-9]$/.test(event.key) && document.querySelectorAll("#sidebar [data-bot]")[event.key - 1];
    if (!command && !digit) return;
    event.preventDefault();
    Skydocked.closeMenus();
    if (command) command();
    else Skydocked.select(digit.dataset.bot);
  });

  document.title = Skydocked.config.name;
  document.body.insertAdjacentHTML("afterbegin", Skydocked.avatarSheen);
  root.toggleAttribute("data-frozen", Skydocked.frozen);
  if (params.has("layout")) root.dataset.layout = params.get("layout");
  if (params.has("theme")) state.theme = params.get("theme");
  if (Skydocked.bot(params.get("bot"))) state.selected = params.get("bot");
  if (!Skydocked.current()) state.selected = Skydocked.data.bots[0].id;
  const applyFirstLayout = () => app.getBoundingClientRect();
  const follow = () => Skydocked.set({ narrow: sizes.narrow.matches, drawer: null });
  for (const query of Object.values(sizes)) query.addEventListener("change", follow);
  prefersDark.addEventListener("change", paintFrame);
  state.narrow = sizes.narrow.matches;
  Skydocked.on(render);
  render();
  applyFirstLayout();
  app.classList.remove("is-starting");
  if (!Skydocked.frozen) Skydocked.trackPointer(document);
})();
