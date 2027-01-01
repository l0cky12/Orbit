(function () {
  const { icon, escape, avatar, actions } = Skydocked;

  function commands() {
    const go = (label, glyph, run, hint = "") => ({ label, icon: glyph, run, hint, group: "Commands" });
    return [
      go("Create Bot", "plus", () => actions["create-bot"](), "Ctrl N"),
      go("Connect apps", "apps", () => actions["open-apps"](), "Ctrl Shift M"),
      go("Keyboard shortcuts", "keyboard", () => Skydocked.openShortcuts(), "Ctrl /"),
      go("Compact sidebar", "columns", () => Skydocked.set({ compact: !Skydocked.state.compact }), "Ctrl B"),
      go("Use light theme", "sun", () => Skydocked.set({ theme: "light" })),
      go("Use dark theme", "moon", () => Skydocked.set({ theme: "dark" })),
      { ...go("Settings", "gear", () => Skydocked.openSettings(), "Ctrl ,"), group: "Settings" },
      ...Skydocked.settingsPages.map(([id, label, glyph]) => ({ label, trail: "Settings", icon: glyph, group: "Settings", run: () => Skydocked.openSettings(id) })),
    ];
  }

  function results(query) {
    const needle = query.trim().toLowerCase();
    const hit = (text) => text.toLowerCase().includes(needle);
    const { bots, conversations, library } = Skydocked.data;
    const open = (bot) => () => Skydocked.select(bot.id);
    const botRows = bots.filter((b) => !b.hidden && hit(b.name)).map((b) => ({ group: "Bots", label: b.name, note: b.preview, bot: b, run: open(b) }));
    if (!needle) return [...botRows.slice(0, 6), ...commands().slice(0, 4)];
    const messages = bots.flatMap((b) => (conversations[b.id] || []).filter((m) => m.kind === "text" && hit(Skydocked.plainText(m))).map((m) => {
      const text = Skydocked.plainText(m).replace(/\s+/g, " ");
      const at = Math.max(0, text.toLowerCase().indexOf(needle) - 24);
      return { group: "Messages", label: (at ? "…" : "") + text.slice(at, at + 90), note: b.name, bot: b, run: () => {
        Skydocked.select(b.id);
        Skydocked.set({ find: { query: query.trim(), messageId: m.id, index: 0, moved: true } });
      } };
    }));
    const files = bots.flatMap((b) => (library[b.id] || []).filter((f) => hit(f.name)).map((f) => ({ group: "Library", label: f.name, note: b.name, icon: "page", run: () => Skydocked.openFile(f) })));
    return [...botRows, ...messages.slice(0, 5), ...files.slice(0, 5), ...commands().filter((c) => hit(`${c.trail || ""} ${c.label}`))];
  }

  actions["open-palette"] = () => {
    let list = [];
    let at = 0;
    Skydocked.dialog({
      className: "dialog-palette", label: "Search",
      html: `<label class="palette-field">${icon("search", 18)}<input placeholder="Search Bots, chats, settings..." aria-label="Search" role="combobox" aria-expanded="true" aria-controls="palette-list" autocomplete="off"></label>
        <div class="palette-list scrolls" id="palette-list" role="listbox"></div>`,
      onOpen(el) {
        const input = el.querySelector("input");
        const box = el.querySelector(".palette-list");
        const mark = (scroll) => {
          const rows = [...box.querySelectorAll(".palette-row")];
          rows.forEach((r, i) => r.setAttribute("aria-selected", i === at));
          input.setAttribute("aria-activedescendant", rows[at]?.id || "");
          if (scroll) rows[at]?.scrollIntoView({ block: "nearest" });
        };
        const paint = () => {
          list = results(input.value);
          at = 0;
          let group = "";
          box.innerHTML = list.map((r, i) => {
            const head = r.group === group ? "" : `<h3>${(group = r.group)}</h3>`;
            return `${head}<button class="palette-row" role="option" id="palette-${i}" data-index="${i}" tabindex="-1">${r.bot ? avatar(r.bot, { size: "28px" }) : `<i>${icon(r.icon, 18)}</i>`}
              <span><b>${r.trail ? `<em>${escape(r.trail)}${icon("chevronRight", 13)}</em>` : ""}${escape(r.label)}</b>${r.note ? `<small>${escape(r.note)}</small>` : ""}</span>${r.hint ? `<small class="palette-hint">${escape(r.hint)}</small>` : ""}</button>`;
          }).join("") || `<div class="empty"><b>No results</b><p>Nothing matches “${escape(input.value)}”.</p></div>`;
          mark();
        };
        const run = (i) => {
          const row = list[i];
          if (!row) return;
          el.close();
          row.run();
        };
        input.addEventListener("input", paint);
        input.addEventListener("keydown", (e) => {
          const step = { ArrowDown: 1, ArrowUp: -1 }[e.key];
          if (step && list.length) {
            at = (at + step + list.length) % list.length;
            mark(true);
          } else if (e.key === "Enter") run(at);
          else return;
          e.preventDefault();
        });
        box.addEventListener("pointermove", (e) => {
          const row = e.target.closest(".palette-row");
          if (!row || Number(row.dataset.index) === at) return;
          at = Number(row.dataset.index);
          mark();
        });
        box.addEventListener("click", (e) => {
          const row = e.target.closest(".palette-row");
          if (row) run(Number(row.dataset.index));
        });
        paint();
        input.focus();
      },
    });
  };
})();
