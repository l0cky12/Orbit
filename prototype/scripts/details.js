(function () {
  const { icon, avatar, escape, state } = Skydocked;
  const $ = (id) => document.getElementById(id);
  const FILTERS = [["all", "All"], ["pages", "Pages"], ["media", "Media"], ["files", "Files"]];
  const PAGE_SIZE = 6;

  const shell = () => `
    <div class="details-inner">
      <header class="details-head">
        <button class="round" data-action="manage" aria-label="Manage Bot" data-tip="Manage">${icon("gear", 18)}</button>
        <button class="round" data-action="toggle-details" aria-label="Close details">${icon("close", 18)}</button>
      </header>
      <div class="details-scroll scrolls" id="details-scroll">
        <div class="hero" id="hero"></div>
        <div class="tabs" role="tablist" aria-label="Details">
          ${["activity", "library"].map((id) => `<button role="tab" class="tab" id="tab-${id}" data-action="set-tab" data-tab="${id}" aria-controls="tab-panel">${id === "activity" ? "Activity" : "Library"}</button>`).join("")}
        </div>
        <div id="tab-panel" role="tabpanel"></div>
      </div>
    </div>`;

  const section = (key, title, body, aside = "") =>
    `<section class="section" data-section="${key}"><header><h3>${title}</h3>${aside}</header>${body}</section>`;
  const card = (body, extra = "") => `<div class="panel-card ${extra}">${body}</div>`;

  const routineRow = (r) => `
    <div class="routine" data-routine="${r.id}">${icon("clock", 16)}
      <button class="routine-text" data-action="edit-routine" data-routine="${r.id}"><b>${escape(r.title)}</b><small>${escape(r.when)}</small></button>
      <button class="switch" role="switch" aria-checked="${r.on}" data-action="toggle-routine" data-routine="${r.id}" aria-label="${escape(r.title)}"></button>
    </div>`;

  const taskRow = (t) => `
    <div class="task"><div><b>${escape(t.title)}</b><small>${Math.round(t.progress * 100)}%</small></div>
      <small>${escape(t.step)}</small><div class="meter"><i style="width:${t.progress * 100}%"></i></div></div>`;

  const computerThumb = (bot) =>
    bot.computer.state === "awake"
      ? `<span class="computer-thumb is-awake" style="--tone:var(--bot-${bot.color})"><i></i><i></i></span>`
      : `<span class="computer-thumb"><svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="12" cy="12" r="12"/><path d="M6.5 12h4M13.5 12h4"/></svg><em>z</em></span>`;

  function activity(bot) {
    const status = Skydocked.statusOf(bot.id);
    const running = Skydocked.messages(bot.id).findLast((m) => m.kind === "tool" && m.state === "running");
    const tasks = [
      ...(running ? [{ title: running.title, step: running.steps.find((s) => s.active)?.label || "Finishing", progress: running.steps.filter((s) => s.done).length / running.steps.length }] : []),
      ...bot.tasks,
    ];
    const suggestions = state.hiddenSuggestions[bot.id] ? [] : bot.suggestions;
    const computerState = bot.computer.state === "awake" ? "Simulated: " + bot.computer.label : "Asleep";
    return [
      bot.about && section("about", "About", `<p class="about" id="about" data-action="edit-about">${escape(bot.about)}</p>`, Skydocked.quiet ? "" : `<button data-action="manage">Edit</button>`),
      (tasks.length || status) && tasks.length && section("tasks", "Working on", card(tasks.map(taskRow).join(""))),
      bot.routines.length && section("routines", "Routines", card(bot.routines.map(routineRow).join("")), Skydocked.quiet ? "" : `<button data-action="add-routine">Add</button>`),
      suggestions.length && section("suggested", "Suggested", suggestions.map((s) =>
        `<button class="panel-card action" data-action="use-suggestion">${icon(s.icon, 19)}<span>${escape(s.label)}</span>${s.icon === "clock" ? icon("chevronRight", 14) : ""}</button>`).join(""), `<button data-action="hide-suggestions">Hide</button>`),
      section("computer", "Computer", `<button class="panel-card computer" data-action="open-computer"><span><b>${escape(Skydocked.config.computerLabel)}</b><small>${escape(computerState)}</small></span>${computerThumb(bot)}</button>`),
      section("voice", "Voice chat", card(`
        <div class="setting"><span>Voice</span><button class="select" data-action="voice-menu" aria-haspopup="menu">${escape(bot.voice.name)}${bot.voice.speed === 1 ? "" : ` ${bot.voice.speed.toFixed(1)}x`}${icon("chevronDown", 13)}</button></div>
        ${Skydocked.hideLanguage ? "" : `<div class="setting"><span>Language</span><button class="select" data-action="language-menu" aria-haspopup="menu">${escape(bot.language)}${icon("chevronDown", 13)}</button></div>`}`, "settings")),
    ].filter(Boolean).join("");
  }

  function visibleItems(bot) {
    const { filter, query, sort } = state;
    const needle = query.trim().toLowerCase();
    let items = (Skydocked.data.library[bot.id] || []).filter((f) => (filter === "all" || f.filter === filter) && f.name.toLowerCase().includes(needle));
    if (sort.by === "Name") items = [...items].sort((a, b) => a.name.localeCompare(b.name));
    if (sort.order === "Ascending") items = [...items].reverse();
    return items;
  }

  function groups(items) {
    const { group } = state.sort;
    if (group === "None") return [["", items]];
    const by = new Map();
    for (const item of items) {
      const key = group === "Type" ? item.type : item.group;
      by.set(key, [...(by.get(key) || []), item]);
    }
    return [...by];
  }

  const libraryRow = (item) => `
    <div class="library-row"><button class="library-open" data-action="open-library-item" data-name="${escape(item.name)}">${Skydocked.fileThumb(item)}
      <span><b>${escape(item.name)}</b><small>${escape(item.type)}${item.size ? ` · ${escape(item.size)}` : ""}</small></span></button>
      <button class="library-more" data-action="library-item-menu" data-name="${escape(item.name)}" aria-label="More for ${escape(item.name)}" aria-haspopup="menu">${icon("more", 16)}</button></div>`;

  function libraryList(bot) {
    const total = (Skydocked.data.library[bot.id] || []).length;
    if (!total) {
      return `<div class="empty">${icon("page", 26)}<b>Nothing here yet</b><p>Pages, images and files ${escape(bot.name)} makes will show up here.</p></div>`;
    }
    const items = visibleItems(bot);
    if (!items.length) {
      return `<p class="library-none">${state.query ? "No matching results" : "Nothing of this type yet"}</p>`;
    }
    return groups(items).map(([name, list]) => {
      const open = state.expandedGroups?.[name];
      const shown = open ? list : list.slice(0, PAGE_SIZE);
      const more = list.length > shown.length ? `<button class="show-more" data-action="library-more" data-group="${escape(name)}">Show more</button>` : "";
      return section(`library-${name}`, escape(name) || "Everything", card(shown.map(libraryRow).join("") + more, "library-card"));
    }).join("");
  }

  const libraryShell = () => `
    <div class="library">
      <label class="library-search">${icon("search", 16)}<input id="library-search" data-input="library" placeholder="Search" aria-label="Search the Library"><button data-action="library-clear" aria-label="Clear search">${icon("close", 16)}</button></label>
      <div class="filters" role="group" aria-label="Type">${FILTERS.map(([id, label]) => `<button class="filter" data-action="set-filter" data-filter="${id}">${label}</button>`).join("")}
        <button class="filter-sort" data-action="sort-menu" aria-label="Sort and filter" aria-haspopup="menu">${icon("filter", 16)}</button></div>
      <div id="library-list"></div>
    </div>`;

  Skydocked.renderDetails = function () {
    const root = $("details");
    if (!root.firstElementChild) root.innerHTML = shell();
    const bot = Skydocked.current();

    const hero = $("hero");
    const heroSig = JSON.stringify([bot.id, bot.name, bot.shape, bot.color, Skydocked.moodOf(bot.id)]);
    if (hero.skydockedSig !== heroSig) {
      hero.skydockedSig = heroSig;
      hero.innerHTML = `<button class="hero-face avatar-host" data-action="edit-avatar" aria-label="Change avatar">${avatar(bot, { size: "var(--details-avatar)", state: Skydocked.moodOf(bot.id), track: true })}</button>
        <h2 class="hero-name" contenteditable="plaintext-only" spellcheck="false" role="textbox" aria-label="Bot name" data-input="name">${escape(bot.name)}</h2>`;
    }

    for (const id of ["activity", "library"]) $(`tab-${id}`).setAttribute("aria-selected", String(state.tab === id));
    const panel = $("tab-panel");
    panel.setAttribute("aria-labelledby", `tab-${state.tab}`);
    if (panel.dataset.tab !== state.tab) {
      panel.dataset.tab = state.tab;
      panel.innerHTML = state.tab === "library" ? libraryShell() : "";
      panel.skydockedSig = null;
    }
    if (state.tab === "library") {
      const input = $("library-search");
      if (input.value !== state.query) input.value = state.query;
      input.nextElementSibling.hidden = !state.query;
      for (const el of panel.querySelectorAll(".filter")) el.setAttribute("aria-pressed", String(el.dataset.filter === state.filter));
      const html = libraryList(bot);
      const list = $("library-list");
      if (list.skydockedSig !== html) {
        list.skydockedSig = html;
        list.innerHTML = html;
      }
    } else {
      const html = activity(bot);
      if (panel.skydockedSig !== html) {
        panel.skydockedSig = html;
        const parsed = document.createElement("template");
        parsed.innerHTML = html;
        Skydocked.patchList(panel, [...parsed.content.children].map((el) => ({ key: el.dataset.section, sig: el.outerHTML, html: () => el.outerHTML })));
      }
    }
  };
})();
