(function () {
  const params = new URLSearchParams(location.search);
  Orbit.params = params;
  Orbit.frozen = params.has("freeze");

  let saved = {};
  try {
    if (!Orbit.frozen) saved = JSON.parse(localStorage.getItem(Orbit.config.storageKey)) || {};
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

  Orbit.state = state;
  Orbit.on = (fn) => listeners.add(fn);
  Orbit.set = function (patch) {
    const changed = Object.keys(patch).filter((k) => state[k] !== patch[k]);
    Object.assign(state, patch);
    if (changed.some((k) => PERSISTED.includes(k)) && !Orbit.frozen) {
      try {
        localStorage.setItem(Orbit.config.storageKey, JSON.stringify(Object.fromEntries(PERSISTED.map((k) => [k, state[k]]))));
      } catch {
      }
    }
    for (const fn of listeners) fn(new Set(changed));
  };
  Orbit.touch = (...areas) => {
    for (const fn of listeners) fn(new Set(areas));
  };

  Orbit.bot = (id) => Orbit.data.bots.find((b) => b.id === id);
  Orbit.current = () => Orbit.bot(state.selected);
  Orbit.messages = (id = state.selected) => (Orbit.data.conversations[id] ??= []);
  Orbit.statusOf = (id) => state.status[id];
  Orbit.detailsOpen = () => (state.narrow ? state.drawer === "details" : state.details);
  Orbit.moodOf = (id) => Orbit.statusOf(id)?.state || (Orbit.bot(id).resting ? "sleeping" : "idle");

  function build(html) {
    const holder = document.createElement("template");
    holder.innerHTML = html.trim();
    return holder.content.firstElementChild;
  }
  Orbit.build = build;

  Orbit.patchList = function (container, entries, { onNew } = {}) {
    const existing = new Map([...container.children].map((el) => [el.dataset.key, el]));
    let cursor = container.firstElementChild;
    for (const entry of entries) {
      let el = existing.get(entry.key);
      if (!el || el.orbitSig !== entry.sig) {
        const next = build(entry.html());
        next.dataset.key = entry.key;
        next.orbitSig = entry.sig;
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

  Orbit.actions = {};
  Orbit.announce = (text) => (document.getElementById("live").textContent = text);
})();
