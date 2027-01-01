(function () {
  const { icon, escape, avatar, state, actions } = Skydocked;
  const SHAPES = Object.keys(Skydocked.shapes);

  const field = (label, name, value, extra = "") =>
    `<label class="field"><span>${label}</span><input name="${name}" value="${escape(value || "")}" autocomplete="off" ${extra}></label>`;
  const buttons = (cancel, confirm, kind = "is-solid") =>
    `<footer class="dialog-actions"><button type="button" class="pill is-quiet" data-action="close-dialog">${cancel}</button><button type="submit" class="pill ${kind}">${confirm}</button></footer>`;

  const shapePicker = ({ shape, color }) => `
    <div class="shape-panel">
      <div class="shape-grid" role="radiogroup" aria-label="Shape">${SHAPES.map((id) =>
        `<button type="button" role="radio" class="avatar-host" data-shape="${id}" aria-checked="${id === shape}" aria-label="${Skydocked.shapes[id].label}">${avatar({ id: `pick-${id}`, shape: id, color }, { size: "36px", ring: true })}</button>`).join("")}</div>
      <div class="swatches" role="radiogroup" aria-label="Colour">${Skydocked.colors.map((id) =>
        `<button type="button" role="radio" data-color="${id}" aria-checked="${id === color}" aria-label="${id}" style="--tone:var(--bot-${id})"></button>`).join("")}</div>
    </div>`;

  function wirePicker(el, draft, size) {
    const paint = () => {
      el.querySelector(".create-face").innerHTML = avatar(draft, { size, track: true });
      for (const b of el.querySelectorAll("[data-shape]:not(.avatar)")) b.setAttribute("aria-checked", b.dataset.shape === draft.shape);
      for (const b of el.querySelectorAll("[data-color]")) b.setAttribute("aria-checked", b.dataset.color === draft.color);
      for (const face of el.querySelectorAll(".shape-grid .avatar")) face.style.setProperty("--tone", `var(--bot-${draft.color})`);
    };
    el.addEventListener("click", (e) => {
      const button = e.target.closest("button[data-shape], button[data-color]");
      if (!button) return;
      if (button.dataset.shape) draft.shape = button.dataset.shape;
      else draft.color = button.dataset.color;
      paint();
      el.querySelector(".create-face .avatar").classList.add("is-happy");
    });
    el.addEventListener("keydown", (e) => {
      const group = e.target.closest('[role="radiogroup"]');
      const step = { ArrowRight: 1, ArrowDown: 1, ArrowLeft: -1, ArrowUp: -1 }[e.key];
      if (!group || !step) return;
      const all = [...group.querySelectorAll('[role="radio"]')];
      const next = all.at((all.indexOf(e.target) + step) % all.length);
      next.focus();
      next.click();
      e.preventDefault();
    });
    Skydocked.trackPointer(el);
    paint();
  }

  actions["create-bot"] = () => {
    const taken = new Set(Skydocked.data.bots.map((b) => b.shape));
    const draft = { id: "draft", shape: SHAPES.find((s) => !taken.has(s)) || "nova", color: "blue", ...Skydocked.createPreset };
    Skydocked.dialog({
      className: "dialog-create", title: "Create new Bot",
      html: `<form method="dialog"><div class="create-face"></div>
        ${field("Name", "name", "", 'placeholder="Name your Bot" maxlength="40" required')}
        <div class="field"><span>Avatar</span>${shapePicker(draft)}</div>
        ${buttons("Cancel", "Create")}</form>`,
      onOpen(el) {
        wirePicker(el, draft, "84px");
        const input = el.querySelector("input");
        const submit = el.querySelector("[type=submit]");
        const check = () => (submit.disabled = !input.value.trim());
        input.addEventListener("input", check);
        check();
        input.focus();
        el.querySelector("form").addEventListener("submit", () => Skydocked.addBot({ ...draft, name: input.value.trim() }));
      },
    });
  };

  actions["edit-avatar"] = () => {
    const bot = Skydocked.current();
    const draft = { id: bot.id, shape: bot.shape, color: bot.color };
    Skydocked.dialog({
      className: "dialog-create is-avatar", title: `${bot.name}'s avatar`,
      html: `<form method="dialog"><div class="create-face"></div><div class="field">${shapePicker(draft)}</div>${buttons("Cancel", "Save")}</form>`,
      onOpen(el) {
        wirePicker(el, draft, "84px");
        el.querySelector("form").addEventListener("submit", () => {
          Object.assign(bot, { shape: draft.shape, color: draft.color });
          Skydocked.touch("bots", "messages");
        });
      },
    });
  };

  function ask({ title, body = "", fields = "", confirm, danger, onSubmit }) {
    Skydocked.dialog({
      className: "dialog-small", title,
      html: `<form method="dialog">${body ? `<p>${escape(body)}</p>` : ""}${fields}${buttons("Cancel", confirm, danger ? "is-danger" : "is-solid")}</form>`,
      onOpen(el) {
        const form = el.querySelector("form");
        (form.querySelector("input, textarea") || form.querySelector("[type=submit]")).focus();
        form.addEventListener("submit", () => onSubmit(Object.fromEntries(new FormData(form))));
      },
    });
  }
  Skydocked.askSection = (bot) => ask({
    title: "New section", fields: field("Name", "name", "", 'maxlength="30" required'), confirm: "Create",
    onSubmit: ({ name }) => Skydocked.moveToSection(bot, name.trim()),
  });
  Skydocked.confirmDelete = (bot) => ask({
    title: `Delete ${bot.name}?`, body: "The conversation, its Library and its routines go too. You can't undo this.", confirm: "Delete", danger: true,
    onSubmit: () => Skydocked.removeBot(bot),
  });
  const routineForm = (routine) => field("What should happen", "title", routine?.title, 'maxlength="60" required') + field("When", "when", routine?.when || "Weekdays at 9:00 AM", "required");
  actions["add-routine"] = () => ask({
    title: "New routine", body: "Routines don't run in this prototype.", fields: routineForm(), confirm: "Create",
    onSubmit: ({ title, when }) => {
      Skydocked.current().routines.push({ id: `r-${Skydocked.data.nextId()}`, title, when, on: true });
      Skydocked.touch("details");
    },
  });
  actions["edit-routine"] = (el) => {
    const routine = Skydocked.current().routines.find((r) => r.id === el.dataset.routine);
    ask({ title: "Edit routine", fields: routineForm(routine), confirm: "Save", onSubmit: (values) => {
      Object.assign(routine, values);
      Skydocked.touch("details");
    } });
  };

  actions.share = () => {
    const bot = Skydocked.current();
    const { account } = Skydocked.data;
    Skydocked.dialog({
      className: "dialog-small dialog-share", title: `Share ${bot.name}`,
      html: `<p>Anyone you add can read this conversation and ask ${escape(bot.name)} for things.</p>
        <form class="share-add">${field("", "who", "", 'placeholder="Name or email" aria-label="Name or email"')}<button class="pill is-solid">Add</button></form>
        <ul class="people"><li><span class="skydocked-mark" aria-hidden="true"></span><b>${escape(account.name)}</b><small>Owner</small></li></ul>
        <p class="fine">Sharing is simulated. No invitation is sent.</p>`,
      onOpen(el) {
        el.querySelector("form").addEventListener("submit", (e) => {
          e.preventDefault();
          const input = e.target.elements.who;
          const who = input.value.trim();
          if (!who) return;
          const initials = who.split(/[\s@.]+/).slice(0, 2).map((w) => w[0]).join("").toUpperCase();
          el.querySelector(".people").append(Skydocked.build(`<li><span class="initials">${escape(initials)}</span><b>${escape(who)}</b><small>Can chat</small></li>`));
          input.value = "";
        });
        el.querySelector("input").focus();
      },
    });
  };

  actions.manage = () => {
    const bot = Skydocked.current();
    Skydocked.dialog({
      className: "dialog-manage", title: `Manage ${bot.name}`,
      html: `<form method="dialog">${field("Name", "name", bot.name, 'maxlength="40" required')}
        <label class="field"><span>What ${escape(bot.name)} does</span><textarea name="about" rows="4" maxlength="400">${escape(bot.about || "")}</textarea></label>
        <div class="field"><span>Can use</span><ul class="app-switches">${Skydocked.data.apps.map((app) => `<li>${icon(app.icon, 16)}<span><b>${app.name}</b><small>${app.note}</small></span>
          <button type="button" class="switch" role="switch" aria-checked="${app.on}" data-app="${app.name}" aria-label="${app.name}"></button></li>`).join("")}</ul></div>
        <p class="fine">These connections are fictional. Switching one on does not contact a service.</p>
        ${buttons("Cancel", "Save")}</form>`,
      onOpen(el) {
        el.addEventListener("click", (e) => {
          const toggle = e.target.closest("[data-app]");
          if (toggle) toggle.setAttribute("aria-checked", toggle.getAttribute("aria-checked") !== "true");
        });
        el.querySelector("form").addEventListener("submit", (e) => {
          const { name, about } = Object.fromEntries(new FormData(e.target));
          Object.assign(bot, { name: name.trim() || bot.name, about: about.trim() });
          Skydocked.touch("bots", "details");
        });
      },
    });
  };
  actions["edit-about"] = actions.manage;

  Skydocked.openFile = (item) => {
    const facts = [item.type, item.size, item.group].filter(Boolean).join(" · ");
    Skydocked.dialog({
      className: "dialog-file", label: item.name,
      html: `<header class="file-head"><b>${escape(item.name)}</b><small>${escape(facts)}</small></header>
        <div class="file-view">${item.scene ? Skydocked.picture(item.scene) : `<div class="paper">${Array.from({ length: 13 }, (_, i) => `<i style="width:${i % 5 === 0 ? 46 : 78 + ((i * 7) % 20)}%"></i>`).join("")}<p>Fictional file. There is no content behind this preview.</p></div>`}</div>`,
    });
  };
  actions["open-file"] = (el) => Skydocked.openFile(Skydocked.itemOf(el).items[el.dataset.index]);
  actions["open-image"] = actions["open-file"];
  actions["open-library-item"] = (el) => Skydocked.openFile(Skydocked.data.library[state.selected].find((f) => f.name === el.dataset.name));

  actions["open-computer"] = () => {
    const bot = Skydocked.current();
    const awake = bot.computer.state === "awake";
    let control = false;
    Skydocked.dialog({
      className: "dialog-computer", label: `${bot.name}'s computer`,
      html: `<div class="desk" data-awake="${awake}">
          <div class="desk-window"><header><i></i><i></i><i></i><span>${escape(awake ? bot.computer.label : "Terminal")}</span></header>
            <div>${[62, 88, 74, 40, 81, 55, 68].map((w) => `<i style="width:${w}%"></i>`).join("")}</div></div>
          <p class="desk-label">Simulated screen. No computer is running.</p>
          <div class="desk-sleep">${avatar(bot, { size: "72px", state: "sleeping" })}<b>Asleep</b><button class="pill is-solid" data-wake>Wake up</button></div>
        </div>
        <footer class="desk-bar"><span class="desk-dock">${["globe", "terminal", "page", "mail"].map((n) => `<i>${icon(n, 16)}</i>`).join("")}</span>
          <span class="desk-state">${awake ? "Watching" : "Asleep"}</span><button class="pill is-solid" data-control${awake ? "" : " disabled"}>Take control</button></footer>`,
      onOpen(el) {
        const button = el.querySelector("[data-control]");
        const label = el.querySelector(".desk-state");
        button.addEventListener("click", () => {
          control = !control;
          button.textContent = control ? "Give back control" : "Take control";
          label.textContent = control ? "You have control (simulated)" : "Watching";
        });
        el.querySelector("[data-wake]").addEventListener("click", () => {
          bot.computer = { state: "awake", label: "Idle desktop" };
          el.querySelector(".desk").dataset.awake = "true";
          label.textContent = "Watching";
          button.disabled = false;
          Skydocked.touch("details");
        });
      },
    });
  };

  actions["open-apps"] = () => {
    const { apps } = Skydocked.data;
    const row = (app) => `<li data-name="${escape(`${app.name} ${app.note}`.toLowerCase())}"><span class="app-tile">${icon(app.icon, 20)}</span><span><b>${app.name}</b><small>${app.note}</small></span>
      <button class="pill ${app.on ? "is-quiet" : "is-solid"}" data-app="${app.name}">${app.on ? "Connected" : "Connect"}</button></li>`;
    Skydocked.dialog({
      className: "dialog-wide dialog-apps", title: "Connect apps",
      html: `<label class="library-search">${icon("search", 16)}<input placeholder="Search apps" aria-label="Search apps"></label>
        <ul class="apps-grid">${apps.map(row).join("")}</ul><p class="apps-none" hidden>No apps match that search.</p>
        <p class="fine">These apps are placeholders. Connecting one changes this page only.</p>`,
      onOpen(el) {
        const input = el.querySelector("input");
        input.focus();
        input.addEventListener("input", () => {
          let shown = 0;
          for (const li of el.querySelectorAll(".apps-grid li")) {
            li.hidden = !li.dataset.name.includes(input.value.trim().toLowerCase());
            shown += li.hidden ? 0 : 1;
          }
          el.querySelector(".apps-none").hidden = shown > 0;
        });
        el.addEventListener("click", (e) => {
          const button = e.target.closest("[data-app]");
          if (!button) return;
          const app = apps.find((a) => a.name === button.dataset.app);
          app.on = !app.on;
          button.textContent = app.on ? "Connected" : "Connect";
          button.className = `pill ${app.on ? "is-quiet" : "is-solid"}`;
        });
      },
    });
  };

  Skydocked.openAbout = () => Skydocked.dialog({
    className: "dialog-about", label: `About ${Skydocked.config.name}`,
    html: `<h2 class="skydocked-signature" aria-label="${escape(Skydocked.config.name)}"></h2>
      <p>Visual prototype, milestone 1</p><button class="pill is-quiet" data-action="copy-version">Copy version info</button>
      <p class="fine">Every Bot, reply, file and app here is simulated.<br>Set in Inter, under the SIL Open Font License.</p>`,
  });
  actions["copy-version"] = () => Skydocked.copy(`${Skydocked.config.name} visual prototype, milestone 1`, "Copied version info");
  actions["open-update"] = () => Skydocked.toast("Updates arrive with the packaged app");
  actions["close-dialog"] = () => Skydocked.closeDialog();
})();
