(function () {
  const { icon, avatar, escape, state } = Skydocked;
  const $ = (id) => document.getElementById(id);
  let shownBot = null;
  let pinnedToEnd = true;

  const shell = () => `
    <header class="chat-head">
      <button class="round menu-button" data-action="open-drawer" aria-label="Show Bots">${icon("columns", 18)}</button>
      <button class="identity avatar-host" id="identity" data-action="toggle-details"></button>
      <button class="pill share" data-action="share">Share</button>
    </header>
    <div class="find" id="find" role="search" hidden></div>
    <div class="chat-scroll" id="chat-scroll" tabindex="-1"><div class="chat-column" id="messages" role="log" aria-label="Conversation"></div></div>
    <div class="dock" id="dock">
      <div class="status" id="status" aria-live="polite"></div>
      <div class="reply-bar" id="reply-bar" hidden></div>
      <form class="composer" id="composer"></form>
    </div>`;

  const composerIdle = () => `
    <button type="button" class="composer-button" data-action="composer-menu" aria-label="Attach" aria-haspopup="menu">${icon("plus", 20)}</button>
    <textarea id="composer-input" rows="1" aria-label="Message"></textarea>
    <button type="button" class="composer-button" data-action="dictate" aria-label="Dictate" data-tip="Dictate  Ctrl D">${icon("mic", 17)}</button>
    <span class="composer-swap">
      <button type="button" class="composer-button is-fill voice-button" data-action="voice-chat" aria-label="Start voice chat">${icon("voice", 17)}</button>
      <button type="submit" class="composer-button is-fill send-button" aria-label="Send">${icon("arrowUp", 16)}</button>
    </span>`;
  const bars = (n) => `<span class="wave" aria-hidden="true">${Array.from({ length: n }, (_, i) => `<i style="--i:${i};--h:${(0.25 + 0.75 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6))).toFixed(2)}"></i>`).join("")}</span>`;
  const composerDictating = () => `
    <button type="button" class="composer-button" data-action="dictate-cancel" aria-label="Cancel dictation">${icon("close", 15)}</button>
    ${bars(72)}<small class="composer-note">Simulated dictation</small>
    <button type="button" class="composer-button is-fill" data-action="dictate-done" aria-label="Use dictated text">${icon("check", 16)}</button>`;
  const composerVoice = (bot) => `
    <span class="voice-face">${avatar(bot, { size: "28px", state: state.voiceMuted ? "idle" : "speaking" })}</span>
    ${bars(72)}<small class="composer-note">Simulated voice chat</small>
    <button type="button" class="composer-button" data-action="voice-mute" aria-pressed="${Boolean(state.voiceMuted)}" aria-label="Mute">${icon("mic", 17)}</button>
    <button type="button" class="composer-button is-end" data-action="voice-end" aria-label="End voice chat">${icon("close", 15)}</button>`;

  function openQuestion() {
    return Skydocked.messages().findLast((m) => m.kind === "question" && m.state === "open");
  }

  function renderHeader(bot) {
    const el = $("identity");
    const sig = JSON.stringify([bot.id, bot.name, bot.shape, bot.color, bot.shared]);
    if (el.skydockedSig !== sig) {
      el.skydockedSig = sig;
      el.innerHTML = `${avatar(bot, { size: "var(--identity-avatar)" })}<span class="identity-name">${escape(bot.name)}</span>${bot.shared ? icon("people", 14) : ""}<span class="identity-more">${icon("chevronRight", 12)}</span>`;
    }
    el.setAttribute("aria-expanded", String(Skydocked.detailsOpen()));
    el.setAttribute("aria-label", `${bot.name}, ${Skydocked.detailsOpen() ? "hide" : "show"} details`);
  }

  function renderStatus(bot) {
    const el = $("status");
    const reading = state.reading;
    const status = Skydocked.statusOf(bot.id);
    const sig = JSON.stringify([bot.id, status, reading]);
    if (el.skydockedSig === sig) return;
    const wasEmpty = !el.firstElementChild;
    el.skydockedSig = sig;
    el.innerHTML = reading
      ? `<span class="status-face">${avatar(bot, { size: "22px", state: reading.paused ? "idle" : "speaking" })}</span>
         <span class="status-label">Reading aloud, simulated without sound</span>
         <button class="mini" data-action="read-pause">${reading.paused ? "Resume" : "Pause"}</button><button class="mini" data-action="read-stop">Stop</button>`
      : status
        ? `<span class="status-face">${avatar(bot, { size: "22px", state: status.state })}</span><span class="status-label shimmer">${escape(status.label)}</span>
           <button class="mini status-stop" data-action="stop" aria-label="Stop">${icon("stop", 12)}</button>`
        : "";
    el.classList.toggle("is-entering", wasEmpty && Boolean(status || reading));
  }

  function renderComposer(bot) {
    const form = $("composer");
    const mode = state.voiceChat ? "voice" : state.recording ? "dictate" : "idle";
    const sig = `${mode}:${mode === "voice" ? `${bot.id}${state.voiceMuted}` : ""}`;
    if (form.skydockedSig !== sig) {
      form.skydockedSig = sig;
      form.dataset.mode = mode;
      form.innerHTML = { voice: () => composerVoice(bot), dictate: composerDictating, idle: composerIdle }[mode]();
      form.classList.toggle("is-muted", Boolean(state.voiceMuted));
    }
    const input = $("composer-input");
    if (!input) return;
    const draft = state.drafts[bot.id] || "";
    if (input.value !== draft) input.value = draft;
    input.placeholder = openQuestion() ? "Type your answer, or talk about something else" : `Message ${bot.name}`;
    Skydocked.fitComposer();
  }

  Skydocked.fitComposer = function () {
    const input = $("composer-input");
    if (!input) return;
    input.style.height = "auto";
    input.style.height = `${Math.min(input.scrollHeight, 176)}px`;
    const form = $("composer");
    const hasText = Boolean(input.value.trim());
    form.classList.toggle("has-text", hasText);
    form.querySelector(".voice-button").disabled = hasText;
    form.querySelector(".send-button").disabled = !hasText;
    form.classList.toggle("is-tall", input.scrollHeight > 30);
    $("chat").style.setProperty("--dock-grow", `${$("dock").offsetHeight - Skydocked.dockBase()}px`);
  };
  Skydocked.dockBase = () => {
    const css = getComputedStyle(document.documentElement);
    return parseFloat(css.getPropertyValue("--composer-height")) + parseFloat(css.getPropertyValue("--composer-bottom"));
  };

  function renderReply() {
    const bar = $("reply-bar");
    const target = state.replyTo && Skydocked.messages().find((m) => m.id === state.replyTo);
    bar.hidden = !target;
    bar.innerHTML = target
      ? `${icon("reply", 14)}<span>${escape(Skydocked.plainText(target).split("\n")[0])}</span><button data-action="reply-cancel" aria-label="Cancel reply">${icon("close", 13)}</button>`
      : "";
  }

  Skydocked.scrollToEnd = function (smooth) {
    const scroller = $("chat-scroll");
    scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth && !Skydocked.frozen ? "smooth" : "instant" });
  };

  Skydocked.renderChat = function () {
    const root = $("chat");
    if (!root.firstElementChild) {
      root.innerHTML = shell();
      const scroller = $("chat-scroll");
      scroller.addEventListener("scroll", () => {
        pinnedToEnd = scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 40;
      }, { passive: true });
      new ResizeObserver(() => pinnedToEnd && Skydocked.scrollToEnd()).observe(scroller);
    }
    const bot = Skydocked.current();
    const { accent } = Skydocked.prefs;
    const color = accent === "Bot color" ? bot.color : accent.toLowerCase();
    const white = color === "white";
    root.style.setProperty("--fill", white ? "var(--user-default)" : `var(--bot-${color}-fill)`);
    root.style.setProperty("--fill-text", white ? "var(--user-default-text)" : "#fff");
    const switched = shownBot !== bot.id;
    shownBot = bot.id;

    renderHeader(bot);
    renderReply();
    renderComposer(bot);
    renderStatus(bot);

    const items = Skydocked.messages();
    const box = $("messages");
    if (switched) box.replaceChildren();
    const note = Skydocked.config.simulated && !Skydocked.quiet ? [{ id: "simulated", kind: "note", label: "Simulated conversation. No model is connected." }] : [];
    const list = [...note, ...items];
    let added = false;
    Skydocked.patchList(box, list.map((item, i) => Skydocked.messageEntry(item, list[i - 1])), {
      onNew(el) {
        added = true;
        if (!switched) el.classList.add("is-new");
      },
    });
    if (switched || (added && (pinnedToEnd || items.at(-1)?.from === "user"))) Skydocked.scrollToEnd(!switched);
    else if (pinnedToEnd) Skydocked.scrollToEnd();
    Skydocked.renderFind();
  };

  function matches(query) {
    const found = [];
    if (!query) return found;
    const pattern = new RegExp(query.replace(/[.*+?^$()|[\]{}\\]/g, "\\$&"), "giu");
    const walker = document.createTreeWalker($("messages"), NodeFilter.SHOW_TEXT);
    while (walker.nextNode()) {
      const node = walker.currentNode;
      if (!node.parentElement.closest(".bubble, .card-title, .option-label")) continue;
      for (const match of node.data.matchAll(pattern)) {
        const range = new Range();
        range.setStart(node, match.index);
        range.setEnd(node, match.index + match[0].length);
        found.push(range);
      }
    }
    return found;
  }

  Skydocked.renderFind = function () {
    const bar = $("find");
    const { find } = state;
    bar.hidden = !find;
    if (!find) {
      globalThis.CSS.highlights?.delete("find");
      globalThis.CSS.highlights?.delete("find-current");
      bar.replaceChildren();
      return;
    }
    if (!bar.firstElementChild) {
      bar.innerHTML = `${icon("search", 15)}<input id="find-input" placeholder="Find in chat" aria-label="Find in chat"><output id="find-count"></output><i></i>
        <button data-action="find-prev" aria-label="Previous match">${icon("chevronUp", 16)}</button><button data-action="find-next" aria-label="Next match">${icon("chevronDown", 16)}</button>
        <button data-action="find-close" aria-label="Close find">${icon("close", 16)}</button>`;
      $("find-input").value = find.query;
      $("find-input").focus();
    }
    const ranges = matches(find.query);
    if (find.messageId) {
      const target = ranges.findIndex((range) => range.startContainer.parentElement.closest("[data-id]")?.dataset.id === find.messageId);
      if (target >= 0) find.index = target;
      delete find.messageId;
    }
    const index = ranges.length ? ((find.index % ranges.length) + ranges.length) % ranges.length : -1;
    $("find-count").textContent = find.query ? (ranges.length ? `${index + 1}/${ranges.length}` : "No matches") : "";
    if (globalThis.Highlight) {
      CSS.highlights.set("find", new Highlight(...ranges));
      CSS.highlights.set("find-current", new Highlight(...ranges.slice(index, index + 1)));
    }
    if (index >= 0 && find.moved) {
      find.moved = false;
      const box = ranges[index].getBoundingClientRect();
      const scroller = $("chat-scroll");
      if (box.top < 120 || box.bottom > scroller.clientHeight - 130) scroller.scrollBy({ top: box.top - scroller.clientHeight / 2, behavior: Skydocked.frozen ? "instant" : "smooth" });
    }
  };
})();
