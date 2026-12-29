(function () {
  const { icon, escape, avatar, state, actions } = Orbit;
  const REACTIONS = ["👍", "👎", "❤️", "😂", "🎉"];
  const EMOJI = "😀 😄 😁 😂 🤣 🙂 😉 😍 🥰 😘 😎 🤓 🤔 🫡 😴 🥳 😮 😢 😭 😤 🙃 🫠 🤯 🥶 👍 👎 👏 🙌 🙏 💪 👀 🫶 ❤️ 🧡 💛 💚 💙 💜 🔥 ✨ 🎉 🎊 🚀 ⭐ ✅ ❌ 💡 📌 🌊 🌱 ☕ 🍋".split(" ");

  const copy = async (text, said) => {
    try {
      await navigator.clipboard.writeText(text);
      Orbit.toast(said);
    } catch {
      Orbit.toast("The clipboard isn't available here");
    }
  };
  Orbit.copy = copy;
  const itemOf = (el) => Orbit.messages().find((m) => m.id === el.closest(".msg")?.dataset.id);
  Orbit.itemOf = itemOf;

  Orbit.botMenu = function (anchor, bot) {
    const sections = [...new Set(Orbit.data.bots.map((b) => b.section).filter(Boolean))];
    const update = (patch) => () => {
      Object.assign(bot, patch);
      Orbit.touch("bots");
    };
    Orbit.menu(anchor, [
      { label: bot.pinned ? "Unpin" : "Pin", icon: "pin", disabled: bot.primary, run: update({ pinned: !bot.pinned }) },
      sections.length
        ? { label: "Move to section", icon: "folderPlus", sub: [
            ...sections.map((name) => ({ label: name, checked: bot.section === name, run: () => moveTo(bot, name) })),
            ...(bot.section ? [{ label: "No section", run: () => moveTo(bot, "") }] : []),
            { label: "New section", icon: "plus", run: () => Orbit.askSection(bot) },
          ] }
        : { label: "Move to new section", icon: "folderPlus", disabled: bot.primary, run: () => Orbit.askSection(bot) },
      { label: bot.unread ? "Mark as read" : "Mark as unread", icon: "bell", run: update({ unread: !bot.unread }) },
      { label: "New window", icon: "window", run: () => Orbit.toast("Separate windows arrive with the desktop build") },
      "-",
      { label: "Copy conversation ID", icon: "copy", run: () => copy(`orbit-demo-${bot.id}`, "Copied conversation ID") },
      "-",
      { label: "Hide from sidebar", icon: "eyeOff", disabled: bot.primary, run: update({ hidden: true }) },
      { label: "Delete", icon: "trash", danger: true, disabled: bot.primary, run: () => Orbit.confirmDelete(bot) },
    ], { width: 199 });
  };
  function moveTo(bot, section) {
    const { bots } = Orbit.data;
    bots.splice(bots.indexOf(bot), 1);
    bot.section = section;
    bot.pinned = false;
    const at = section ? bots.findLastIndex((b) => b.section === section) : bots.findLastIndex((b) => !b.section);
    bots.splice(at < 0 ? bots.length : at + 1, 0, bot);
    Orbit.touch("bots");
  }
  Orbit.moveToSection = moveTo;

  const react = (item, emoji) => {
    item.reaction = item.reaction === emoji ? undefined : emoji;
    Orbit.touch("messages");
  };
  const reactionRow = (item) => `<div class="menu-reactions">${REACTIONS.map((e) => `<button role="menuitem" data-emoji="${e}" aria-pressed="${item.reaction === e}" aria-label="React ${e}">${e}</button>`).join("")}
    <button role="menuitem" data-emoji="more" aria-label="More reactions">${icon("smilePlus", 16)}</button></div>`;
  function wireReactions(menu, item, anchor) {
    menu?.querySelector(".menu-reactions").addEventListener("click", (e) => {
      const emoji = e.target.closest("[data-emoji]")?.dataset.emoji;
      if (!emoji) return;
      const box = menu.getBoundingClientRect();
      Orbit.closeMenus();
      if (emoji === "more") emojiPicker(anchor.getBoundingClientRect ? anchor : { x: box.left, y: box.top }, (picked) => react(item, picked));
      else react(item, emoji);
    });
  }
  const reply = (item) => {
    Orbit.set({ replyTo: item.id });
    document.getElementById("composer-input")?.focus();
  };
  Orbit.messageMenu = function (anchor, item) {
    const menu = Orbit.menu(anchor, [
      { html: reactionRow(item) },
      "-",
      { label: "Reply", icon: "reply", run: () => reply(item) },
      { label: "Copy", icon: "copy", run: () => copy(Orbit.plainText(item), "Copied message") },
      { label: "Copy request ID", icon: "hash", run: () => copy(`demo-${item.id}`, "Copied request ID") },
      { label: "Read aloud", icon: "speaker", disabled: item.kind !== "text", run: () => Orbit.readAloud(item) },
    ], { width: 212 });
    wireReactions(menu, item, anchor);
  };
  actions["message-menu"] = (el) => Orbit.messageMenu(el, itemOf(el));
  actions["react-menu"] = (el) => {
    const item = itemOf(el);
    wireReactions(Orbit.menu(el, [{ html: reactionRow(item) }], { width: 212 }), item, el);
  };
  actions["remove-reaction"] = (el) => react(itemOf(el), itemOf(el).reaction);
  actions.reply = (el) => reply(itemOf(el));

  function emojiPicker(anchor, pick) {
    const grid = (list) => list.map((e) => `<button data-emoji="${e}">${e}</button>`).join("");
    const menu = Orbit.menu(anchor, [{ html: `<div class="emoji-picker"><h4>Pick a reaction</h4><div class="emoji-grid">${grid(EMOJI)}</div></div>` }], { width: 306 });
    menu?.addEventListener("click", (e) => {
      const emoji = e.target.closest("[data-emoji]")?.dataset.emoji;
      if (!emoji) return;
      Orbit.closeMenus();
      pick(emoji);
    });
  }

  actions["approval-menu"] = (el) => {
    const item = itemOf(el);
    const choose = (always) => () => {
      item.always = always;
      Orbit.touch("messages");
    };
    Orbit.menu(el, [
      { label: "Allow once", checked: !item.always, run: choose(false) },
      { label: "Always allow", checked: Boolean(item.always), run: choose(true) },
    ], { side: "end", width: 170 });
  };

  actions["composer-menu"] = (el) =>
    Orbit.menu(el, [
      { label: "Attach files", icon: "paperclip", run: () => Orbit.toast("Attachments are simulated in this prototype") },
      { label: "Point and Chat", icon: "pointer", run: () => Orbit.toast("Point and Chat arrives with the desktop build") },
      { label: "Teach a task", icon: "record", run: () => Orbit.toast("Recording a task arrives with the desktop build") },
    ], { side: "above", frame: el.closest(".composer"), width: 199, className: "composer-menu" });

  actions["account-menu"] = (el) =>
    Orbit.menu(el, [
      { label: "Invite teammates", icon: "people", run: () => actions.share() },
      "-",
      { label: "Settings", icon: "gear", run: () => Orbit.openSettings() },
      { label: "More", icon: "more", sub: [
        { label: "Keyboard shortcuts", icon: "keyboard", run: () => Orbit.openShortcuts() },
        { label: "Hidden Bots", icon: "eyeOff", run: showHidden },
        { label: `About ${Orbit.config.name}`, icon: "skydocked", run: () => Orbit.openAbout() },
      ] },
      "-",
      { label: "Theme", icon: "moon", sub: ["system", "light", "dark"].map((id) => ({
        label: { system: "Follow system", light: "Light", dark: "Dark" }[id], checked: state.theme === id, run: () => Orbit.set({ theme: id }),
      })) },
      { label: "Sign out", icon: "close", run: () => Orbit.toast("There is no account to sign out of. This profile is fictional.") },
    ], { side: "above", width: 212 });
  function showHidden() {
    const hidden = Orbit.data.bots.filter((b) => b.hidden);
    if (!hidden.length) return Orbit.toast("No hidden Bots");
    for (const bot of hidden) bot.hidden = false;
    Orbit.touch("bots");
  }

  const sortChoices = (key, values) => values.map((v) => ({ label: v, checked: state.sort[key] === v, run: () => Orbit.set({ sort: { ...state.sort, [key]: v } }) }));
  actions["sort-menu"] = (el) =>
    Orbit.menu(el, [
      { label: "Sort by", value: state.sort.by, sub: sortChoices("by", ["Date", "Name"]) },
      { label: "Order", value: state.sort.order, sub: sortChoices("order", ["Descending", "Ascending"]) },
      { label: "Group by", value: state.sort.group, sub: sortChoices("group", ["Time", "Type", "None"]) },
      { label: "Filter", sub: [["all", "All"], ["pages", "Pages"], ["media", "Media"], ["files", "Files"]].map(([id, label]) => ({ label, checked: state.filter === id, run: () => Orbit.set({ filter: id }) })) },
    ], { side: "end", width: 200 });
  actions["library-item-menu"] = (el) => {
    const { name } = el.dataset;
    const bot = Orbit.current();
    Orbit.menu(el, [
      { label: "Open", icon: "expand", run: () => Orbit.openFile(Orbit.data.library[bot.id].find((f) => f.name === name)) },
      { label: "Download", icon: "download", run: () => Orbit.toast("Fictional file, so there is nothing to download") },
      { label: "Copy name", icon: "copy", run: () => copy(name, "Copied name") },
      "-",
      { label: "Remove", icon: "trash", danger: true, run: () => {
        Orbit.data.library[bot.id] = Orbit.data.library[bot.id].filter((f) => f.name !== name);
        Orbit.touch("details");
      } },
    ], { side: "end", width: 170 });
  };

  const SPEEDS = [0.7, 0.8, 0.9, 1, 1.1, 1.2, 1.3, 1.4, 1.5];
  actions["voice-menu"] = (el) => {
    const bot = Orbit.current();
    const html = () => `<div class="voice-panel">
      <label class="voice-speed"><span>Speed</span><input type="range" min="0" max="${SPEEDS.length - 1}" value="${SPEEDS.indexOf(bot.voice.speed)}" aria-label="Speed"><output>${bot.voice.speed.toFixed(1)}x</output></label>
      <div class="voice-grid">${Orbit.data.voices.map((v) => `<button data-voice="${v.name}" aria-pressed="${v.name === bot.voice.name}">
        <span>${v.name === bot.voice.name ? avatar(bot, { size: "16px" }) : ""}</span><b>${escape(v.name)}</b><small>${escape(v.note)}</small></button>`).join("")}</div>
      <p>Voices are placeholders. No audio plays yet.</p></div>`;
    const menu = Orbit.menu(el, [{ html: html() }], { side: "end", width: 268, onClose: () => Orbit.touch("details") });
    if (!menu) return;
    const range = menu.querySelector("input");
    const paint = () => range.style.setProperty("--at", `${(range.value / range.max) * 100}%`);
    paint();
    range.addEventListener("input", () => {
      bot.voice.speed = SPEEDS[range.value];
      menu.querySelector("output").textContent = `${bot.voice.speed.toFixed(1)}x`;
      paint();
    });
    menu.addEventListener("click", (e) => {
      const button = e.target.closest("[data-voice]");
      if (!button) return;
      bot.voice.name = button.dataset.voice;
      for (const b of menu.querySelectorAll("[data-voice]")) {
        const on = b === button;
        b.setAttribute("aria-pressed", on);
        b.firstElementChild.innerHTML = on ? avatar(bot, { size: "16px" }) : "";
      }
    });
  };
  actions["language-menu"] = (el) => {
    const bot = Orbit.current();
    Orbit.menu(el, Orbit.data.languages.map((label) => ({ label, checked: bot.language === label, run: () => {
      bot.language = label;
      Orbit.touch("details");
    } })), { side: "end", width: 160 });
  };
})();
