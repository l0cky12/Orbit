(function () {
  const { icon, avatar, escape } = Skydocked;

  function shell() {
    const { account } = Skydocked.data;
    return `
      <div class="sidebar-top">
        <button class="round" data-action="open-palette" aria-label="Search" data-tip="Search  Ctrl K">${icon("search", 18)}</button>
        <button class="round" data-action="create-bot" aria-label="Create Bot" data-tip="New Bot  Ctrl N">${icon("plus", 20)}</button>
      </div>
      <div class="sidebar-scroll">
        <div class="pinned" id="pinned"></div>
        <nav class="roster" id="roster" aria-label="All Bots"></nav>
      </div>
      <div class="sidebar-foot">
        <button class="rail-button only-compact" data-action="create-bot" aria-label="Create Bot">${icon("plus", 20)}</button>
        <button class="rail-button only-compact" data-action="open-apps" aria-label="Connect apps">${icon("apps", 18)}</button>
        <button class="account skydocked-mark" data-action="account-menu" aria-label="Account menu, ${escape(account.name)}" aria-haspopup="menu"></button>
        <button class="pill connect only-full" data-action="open-apps">Connect apps</button>
        <button class="round update only-full" data-action="open-update" aria-label="Update ready" data-tip="Update ready">${icon("update", 18)}</button>
      </div>`;
  }

  const badge = `<span class="badge-primary" title="Primary Bot">${icon("star", 11)}</span>`;

  function pinnedEntry(bot, selected) {
    const state = Skydocked.moodOf(bot.id);
    return {
      key: bot.id,
      sig: JSON.stringify([bot.name, bot.shape, bot.color, bot.unread, bot.primary, state]),
      attrs: { "aria-current": bot.id === selected ? "true" : null },
      html: () => `
        <button class="pin avatar-host" data-action="select-bot" data-bot="${bot.id}" title="${escape(bot.name)}">
          <span class="pin-face">${avatar(bot, { size: "var(--pin-size)", state, track: true })}
            ${bot.primary ? badge : ""}${bot.unread ? '<i class="unread"></i>' : ""}</span>
          <span class="pin-name">${escape(bot.name)}</span>
        </button>`,
    };
  }

  function rowEntry(bot, selected) {
    const status = Skydocked.statusOf(bot.id);
    const state = Skydocked.moodOf(bot.id);
    const preview = status ? `<span class="shimmer">${escape(status.label)}</span>` : escape(bot.preview || "No messages yet");
    return {
      key: bot.id,
      sig: JSON.stringify([bot.name, bot.shape, bot.color, bot.unread, bot.shared, preview, state]),
      attrs: { "aria-current": bot.id === selected ? "true" : null },
      html: () => `
        <button class="row avatar-host" data-action="select-bot" data-bot="${bot.id}">
          <span class="row-face">${avatar(bot, { size: "var(--row-avatar)", state })}</span>
          <span class="row-text">
            <span class="row-name">${escape(bot.name)}${bot.shared ? icon("people", 14) : ""}</span>
            <span class="row-preview">${preview}</span>
          </span>
          ${bot.unread ? '<i class="unread" aria-label="Unread"></i>' : ""}
        </button>`,
    };
  }

  Skydocked.renderSidebar = function () {
    const root = document.getElementById("sidebar");
    if (!root.firstElementChild) root.innerHTML = shell();
    const { selected } = Skydocked.state;
    const visible = Skydocked.data.bots.filter((b) => !b.hidden);
    const isPinned = (b) => b.primary || b.pinned;
    const sections = [];
    for (const bot of visible.filter((b) => !isPinned(b))) {
      const last = sections.at(-1);
      if (last && last.name === (bot.section || "")) last.bots.push(bot);
      else sections.push({ name: bot.section || "", bots: [bot] });
    }
    Skydocked.patchList(document.getElementById("pinned"), visible.filter(isPinned).map((b) => pinnedEntry(b, selected)));
    Skydocked.patchList(
      document.getElementById("roster"),
      sections.flatMap((s) => [
        ...(s.name ? [{ key: `section-${s.name}`, sig: s.name, html: () => `<h3 class="roster-section">${escape(s.name)}</h3>` }] : []),
        ...s.bots.map((b) => rowEntry(b, selected)),
      ]),
    );
  };
})();
