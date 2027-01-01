(function () {
  const { icon, escape, state } = Skydocked;
  const PAGES = [["general", "General", "gear"], ["account", "Account", "person"], ["usage", "Usage", "bars"], ["bots", "Bot", "bot"], ["permissions", "Permissions", "shield"], ["vault", "Vault", "vault"]];
  const prefs = {
    accent: "Bot color", language: "Follow system", spelling: true, modifierSend: false, viewerExit: "Alt Alt", mic: "System default",
    chatShortcut: true, login: true, voiceOnPoint: false, tray: true, notify: true, sound: false, autoUpdate: true, hardware: true,
    reads: true, writes: false,
  };
  const Later = "Takes effect in the desktop build";

  const select = (label, key, choices, note) => ({ type: "select", label, key, choices, note });
  const toggle = (label, key, note) => ({ type: "switch", label, key, note });
  const keys = (label, combo, note) => ({ type: "keys", label, combo, note });
  const fact = (label, value, note) => ({ type: "fact", label, value, note });
  const THEMES = { system: "Follow system", light: "Light", dark: "Dark" };

  const content = () => ({
    general: [
      ["Appearance", [{ type: "theme", label: "Theme" }, select("Accent", "accent", ["Bot color", "Blue", "Green", "Purple"]), select("Language", "language", ["Follow system", "English", "Español", "Français", "Deutsch"])]],
      ["Input", [
        toggle("Check spelling while typing", "spelling"),
        { type: "sendKey", label: "Send message with", key: "modifierSend" },
        keys("Exit computer viewer", ["Alt", "Alt"], "Press twice to give control back"),
        select("Microphone", "mic", ["System default"]),
      ]],
      ["Point and Chat", [
        toggle("Keyboard shortcut", "chatShortcut", Later),
        keys("Shortcut keys", ["Super", "Space"]),
        toggle("Open at login", "login", Later),
        toggle("Start a voice chat when Point and Chat opens", "voiceOnPoint", Later),
        toggle("Show in system tray", "tray", Later),
      ]],
      ["Notifications", [toggle("Desktop notifications", "notify", Later), toggle("Play a sound", "sound", Later)]],
      ["Updates", [toggle("Update automatically", "autoUpdate", Later), fact("Version", "Milestone 1 prototype")]],
    ],
    account: [["Profile", [fact("Name", Skydocked.data.account.name), fact("Plan", Skydocked.data.account.plan, "This person is fictional")]]],
    usage: [["This month", [fact("Messages", String(Object.values(Skydocked.data.conversations).flat().filter((m) => m.kind === "text").length), "Counted from the demo conversations"), fact("Model calls", "0", "No model is connected")]]],
    bots: [["Roster", Skydocked.data.bots.map((b) => ({ type: "bot", bot: b }))]],
    permissions: [["Without asking, Bots may", [toggle("Read connected apps", "reads"), toggle("Write to connected apps", "writes", "Off means every write shows an approval card")]]],
    vault: [["Stored keys", [fact("Nothing stored", "", "API keys will live in the system keyring, not in this window")]]],
  });

  const caps = (combo) => `<span class="caps">${combo.map((k) => `<kbd>${escape(k)}</kbd>`).join("")}</span>`;
  const control = (row) => ({
    theme: () => `<button class="select" data-pick="theme" aria-haspopup="menu">${THEMES[state.theme]}${icon("chevronDown", 13)}</button>`,
    select: () => `<button class="select" data-pick="${row.key}" aria-haspopup="menu">${escape(prefs[row.key])}${icon("chevronDown", 13)}</button>`,
    sendKey: () => `<button class="select" data-pick="modifierSend" aria-haspopup="menu">${prefs.modifierSend ? "Ctrl Enter" : "Enter"}${icon("chevronDown", 13)}</button>`,
    switch: () => `<button class="switch is-large" role="switch" aria-checked="${prefs[row.key]}" data-toggle="${row.key}" aria-label="${escape(row.label)}"></button>`,
    keys: () => caps(row.combo),
    fact: () => `<span class="fact">${escape(row.value)}</span>`,
    bot: () => `<span class="fact">${row.bot.shared ? "Shared room" : row.bot.primary ? "Primary" : ""}</span>`,
  })[row.type]();
  const rowHtml = (row) => `<div class="setting-row">${row.bot ? Skydocked.avatar(row.bot, { size: "26px" }) : ""}<span><b>${escape(row.bot ? row.bot.name : row.label)}</b>${row.note ? `<small>${escape(row.note)}</small>` : ""}</span>${control(row)}</div>`;

  Skydocked.prefs = prefs;
  Skydocked.settingsPages = PAGES;
  Skydocked.openSettings = function (page = "general") {
    let shown = page;
    Skydocked.dialog({
      className: "dialog-wide dialog-settings", label: "Settings",
      html: `<nav class="settings-nav" aria-label="Settings">${PAGES.map(([id, label, glyph]) => `<button data-page="${id}">${icon(glyph, 17)}${label}</button>`).join("")}
          <button class="pill is-quiet settings-invite" data-action="share">${icon("people", 16)}Invite teammates</button></nav>
        <div class="settings-page scrolls" tabindex="-1"></div>`,
      onOpen(el) {
        const body = el.querySelector(".settings-page");
        const paint = () => {
          for (const b of el.querySelectorAll("[data-page]")) b.setAttribute("aria-current", b.dataset.page === shown ? "page" : "false");
          body.innerHTML = `<h2>${PAGES.find(([id]) => id === shown)[1]}</h2>${content()[shown].map(([title, rows]) => `<section><h3>${title}</h3><div class="setting-card">${rows.map(rowHtml).join("")}</div></section>`).join("")}`;
        };
        paint();
        el.addEventListener("click", (e) => {
          const target = e.target.closest("[data-page], [data-pick], [data-toggle]");
          if (!target) return;
          const { page: next, pick, toggle: key } = target.dataset;
          if (next) {
            shown = next;
            paint();
            body.scrollTop = 0;
          } else if (key) {
            prefs[key] = !prefs[key];
            target.setAttribute("aria-checked", prefs[key]);
          } else {
            const choose = (label, value, now, apply) => ({ label, checked: now === value, run: () => {
              apply(value);
              paint();
              el.querySelector(`[data-pick="${pick}"]`).focus();
            } });
            const items = pick === "theme"
              ? Object.entries(THEMES).map(([id, label]) => choose(label, id, state.theme, (theme) => Skydocked.set({ theme })))
              : pick === "modifierSend"
                ? [choose("Enter", false, prefs[pick], (v) => (prefs[pick] = v)), choose("Ctrl Enter", true, prefs[pick], (v) => (prefs[pick] = v))]
                : content().general.flatMap(([, rows]) => rows).find((r) => r.key === pick).choices.map((c) => choose(c, c, prefs[pick], (v) => {
                  prefs[pick] = v;
                  if (pick === "accent") Skydocked.touch("bots");
                }));
            Skydocked.menu(target, items, { side: "end", width: 170 });
          }
        });
        el.querySelector('[aria-current="page"]').focus({ focusVisible: false });
      },
    });
  };
  Skydocked.actions["open-settings"] = () => Skydocked.openSettings();

  Skydocked.shortcuts = [
    { title: "Essentials", rows: [
      { label: "Search", binds: [["Ctrl K", "palette"], ["Ctrl Shift F", "palette"]], joiner: "or" },
      { label: "New Bot", binds: [["Ctrl N", "create"]] },
      { label: "Send", hint: [["Shift", "Enter"], "for new line"], binds: [["Enter"]] },
      { label: "Go to Bot", binds: [["Ctrl 1–9"]] },
      { label: "Compact sidebar", binds: [["Ctrl B", "compact"]] },
      { label: "Settings", binds: [["Ctrl ,", "settings"]] },
      { label: "Keyboard shortcuts", binds: [["Ctrl /", "shortcuts"]] },
    ] },
    { title: "Chat", rows: [
      { label: "Focus chat", binds: [["Ctrl I", "focus"]] },
      { label: "Find in chat", binds: [["Ctrl F", "find"]] },
      { label: "Mark as unread / read", binds: [["Ctrl Shift U", "unread"]] },
      { label: "Dictate", binds: [["Ctrl D", "dictate"]] },
    ] },
    { title: "Navigation", rows: [{ label: "Previous / next Bot", binds: [["Alt ↑", "previous"], ["Alt ↓", "next"]], joiner: "/" }] },
    { title: "Panels", rows: [
      { label: "Details", binds: [["Ctrl Alt B", "details"]] },
      { label: "Connect apps", binds: [["Ctrl Shift M", "apps"]] },
    ] },
  ];
  const keyRow = ({ label, hint, binds, joiner }) => `<div><span>${label}</span>${hint ? `<small>${caps(hint[0])}${hint[1]}</small>` : ""}
    <span class="key-binds">${binds.map(([combo]) => caps(combo.split(" "))).join(joiner)}</span></div>`;
  const keyColumn = (groups) => `<div>${groups.map(({ title, rows }) => `<section><h3>${title}</h3>${rows.map(keyRow).join("")}</section>`).join("")}</div>`;
  Skydocked.openShortcuts = () => Skydocked.dialog({
    className: "dialog-wide dialog-keys", title: "Keyboard shortcuts",
    html: `<div class="keys-grid scrolls" tabindex="0" autofocus>${keyColumn(Skydocked.shortcuts.slice(0, 2))}${keyColumn(Skydocked.shortcuts.slice(2))}</div>`,
  });
})();
