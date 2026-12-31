(function () {
  const params = new URLSearchParams(location.search);
  Skydocked.params = params;
  Skydocked.frozen = params.has("freeze");

  let saved = {};
  try {
    if (!Skydocked.frozen) saved = JSON.parse(localStorage.getItem(Skydocked.config.storageKey)) || {};
  } catch {
    saved = {};
  }
  const PERSISTED = ["theme", "compact", "details", "selected"];

  const state = {
    theme: "dark",
    selected: "marlow",
    compact: false,
    narrow: false,
    drawer: null,
    details: true,
    tab: "activity",
    filter: "all",
    query: "",
    sort: { by: "Date", order: "Descending", group: "Time" },
    find: null,
    status: {},
    drafts: {},
    replyTo: null,
    hiddenSuggestions: {},
    recording: false,
    voiceChat: false,
    voiceMuted: false,
    reading: null,
    expandedGroups: null,
    ...saved,
  };
  const listeners = new Set();

  Skydocked.state = state;
  Skydocked.on = (fn) => listeners.add(fn);
  Skydocked.set = function (patch) {
    const changed = Object.keys(patch).filter((k) => state[k] !== patch[k]);
    Object.assign(state, patch);
    if (changed.some((k) => PERSISTED.includes(k)) && !Skydocked.frozen) {
      try {
        localStorage.setItem(Skydocked.config.storageKey, JSON.stringify(Object.fromEntries(PERSISTED.map((k) => [k, state[k]]))));
      } catch {
      }
    }
    for (const fn of listeners) fn(new Set(changed));
  };
  Skydocked.touch = (...areas) => {
    for (const fn of listeners) fn(new Set(areas));
  };

  Skydocked.bot = (id) => Skydocked.data.bots.find((b) => b.id === id);
  Skydocked.current = () => Skydocked.bot(state.selected);
  Skydocked.messages = (id = state.selected) => (Skydocked.data.conversations[id] ??= []);
  Skydocked.statusOf = (id) => state.status[id];
  Skydocked.detailsOpen = () => (state.narrow ? state.drawer === "details" : state.details);
  Skydocked.moodOf = (id) => Skydocked.statusOf(id)?.state || (Skydocked.bot(id).resting ? "sleeping" : "idle");

  function build(html) {
    const holder = document.createElement("template");
    holder.innerHTML = html.trim();
    return holder.content.firstElementChild;
  }
  Skydocked.build = build;

  Skydocked.patchList = function (container, entries, { onNew } = {}) {
    const existing = new Map([...container.children].map((el) => [el.dataset.key, el]));
    let cursor = container.firstElementChild;
    for (const entry of entries) {
      let el = existing.get(entry.key);
      if (!el || el.skydockedSig !== entry.sig) {
        const next = build(entry.html());
        next.dataset.key = entry.key;
        next.skydockedSig = entry.sig;
        if (el) {
          if (cursor === el) cursor = next;
          el.replaceWith(next);
        } else {
          onNew?.(next, entry);
        }
        el = next;
      }
      existing.delete(entry.key);
      for (const [name, value] of Object.entries(entry.attrs || {})) {
        if (value === null || value === false) el.removeAttribute(name);
        else if (el.getAttribute(name) !== String(value)) el.setAttribute(name, value);
      }
      if (el === cursor) cursor = cursor.nextElementSibling;
      else container.insertBefore(el, cursor);
    }
    for (const el of existing.values()) el.remove();
  };

  Skydocked.actions = {};
  Skydocked.announce = (text) => (document.getElementById("live").textContent = text);
})();
