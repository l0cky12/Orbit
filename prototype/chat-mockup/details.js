/* The panel that opens from the bot's name: who the bot is, its computer, library, routines, skills and notifications.
   `D` holds what the rest of the mock-up lends to it. */
import { ITEMS, LIBRARY, screen, COMPUTERS, DAYS, whenOf, runOf } from "./details-data.js";

const KINDS = [["all", "All"], ["picture", "Pictures"], ["video", "Videos"], ["pdf", "PDFs"], ["other", "Other"]];
const typeOf = (f) => ({ Picture: "picture", Image: "picture", Video: "video", PDF: "pdf" })[f.kind] ?? "other";
const COLORS = [["Green", "#14c16f"], ["Teal", "#12b8a6"], ["Blue", "#1d84ff"], ["Purple", "#925cff"], ["Pink", "#ff3397"], ["Red", "#f9323f"], ["Orange", "#ff6712"], ["Yellow", "#fa9716"], ["Brown", "#a36d3a"], ["Black", "#2b2b2b"]];
const PAGES = ["about", "library", "routines", "skills"];
const plural = (n, one) => `${n} ${one}${n === 1 ? "" : "s"}`;

export function createDetails(D) {
  const { $, $$, panel, dialog, S, icon, esc, avatar, md, cur, botOf, fileOf, toast } = D;
  let opener = null, trail = [], lib = { kind: "all", from: "any", q: "" }, drawn = "", playing = false, watching = null;

  /* Library: what was added here, then what the chat shared, then what was there before. */
  const libraryOf = (c) => {
    D.keep(c); const bot = botOf(c.id), old = (bot.group ?? [c.id]).flatMap((id) => LIBRARY[id] ?? []);
    return [...new Set([...c.added, ...[...c.kept.keys()].reverse(), ...old])].filter((k) => !c.removed.has(k) && fileOf(k));
  };
  const makerOf = (c, key) => fileOf(key).from ?? c.kept.get(key) ?? "you";
  const makerName = (id) => (id === "you" ? "You" : botOf(id).name);
  const art = (f) => (f.img ? `<img src="${f.img}" alt="">` : f.art ? f.art() : f.kind === "PDF" ? `<span class="leaf"><i></i><i></i><i></i><b>PDF</b></span>` : icon(f.kind === "Audio" ? "speaker" : f.kind === "Table" ? "bars" : "page"));
  const tile = (key) => { const f = fileOf(key); return `<button class="tile" data-p="file" data-k="${esc(key)}" aria-label="Open ${esc(f.name)}" data-tip="${esc(f.name)}"><span class="art" aria-hidden="true">${art(f)}</span>${f.kind === "Video" ? `<em>${icon("play")}${f.long ?? ""}</em>` : ""}</button>`; };
  const line = (c, key) => { const f = fileOf(key); return `<button class="line" data-p="file" data-k="${esc(key)}"><span class="ic" aria-hidden="true">${art(f)}</span><span class="l"><b>${esc(f.name)}</b><small>${esc([f.kind, makerOf(c, key) === "you" ? "from you" : `from ${makerName(makerOf(c, key))}`, f.day ?? "Today"].join(" · "))}</small></span></button>`; };

  const status = (bot, c) => (c.ask ? ["ask", "Needs your answer"] : c.mine ? ["", "Waiting while you’re in control"] : D.away(c) ? ["", "You’re offline"] : c.run ? ["on", "Working"] : bot.resting ? ["", "Resting until you write"] : ["", c.msgs.length ? `Idle · last active ${D.timeOf(c.msgs.at(-1).t)}` : "Idle"]);
  const asleep = (c) => !c.awake && !c.run;
  const pcLine = (c) => (S.offline ? "Can’t reach it while you’re offline" : asleep(c) ? "Asleep. Wakes when you open it" : COMPUTERS[c.id] ? `Showing ${COMPUTERS[c.id].open}` : "Ready");
  const sw = (k, label, note, on, name = label) => `<button class="tog" role="switch" aria-checked="${on}" aria-label="${esc(name)}" data-p="tog" data-k="${k}"><span class="l">${label}<small>${note}</small></span><i></i></button>`;
  const go = (page, ic, label, note, end) => `<button class="nav" data-p="to" data-k="${page}">${icon(ic)}<span class="l"><b>${label}</b>${note ? `<small>${esc(note)}</small>` : ""}</span><span class="end">${end}</span>${icon("chevronRight")}</button>`;
  const head = (title, extra = "") => `<header>${trail.length ? `<button class="ib" id="panel-back" data-p="back" aria-label="Back">${icon("chevronLeft")}</button>` : ""}<h2>${esc(title)}</h2>${extra}<button class="ib" id="panel-close" data-p="close" aria-label="Close" data-tip="Close  Esc">${icon("close")}</button></header>`;

  const views = {
    about(c, bot) {
      const files = libraryOf(c), on = c.routines.filter((r) => r.on).map((r) => runOf(r, 1)).sort((a, b) => a.t - b.t), skills = D.SKILLS.filter((s) => c.skills.has(s.id)), [tone, text] = status(bot, c);
      const strip = files.filter((k) => fileOf(k).art || fileOf(k).img).slice(0, 4);
      return head(bot.group ? "Group details" : "Bot details", `<button class="ib" data-p="more" data-k="more" aria-label="More" aria-haspopup="menu" data-tip="More">${icon("more")}</button>`) + `<div class="in">
        <div class="hero">${avatar(bot, D.moodOf(bot, c))}<h3>${esc(bot.name)}</h3><p class="state ${tone}">${text}</p><p>${esc(bot.about)}</p>
          <div class="pair2"><button class="pill" data-p="edit" data-k="edit">${icon("edit")}Edit</button><button class="pill" data-p="share" data-k="share">${icon("copy")}Copy link</button></div></div>
        ${bot.group ? `<section class="card2">${bot.group.map((id) => `<button class="nav" data-p="bot" data-k="${id}">${avatar(botOf(id))}<span class="l"><b>${esc(botOf(id).name)}</b><small>${esc(botOf(id).role)}</small></span>${icon("chevronRight")}</button>`).join("")}</section>`
        : `<section class="card2"><button class="pc${S.offline ? " off" : asleep(c) ? " sleep" : ""}" data-p="pc" data-k="pc" aria-label="Open ${esc(bot.name)}’s cloud computer. ${esc(pcLine(c))}"><span class="pc-h">${icon("screen")}<span class="l"><b>Cloud computer</b><small>${esc(pcLine(c))}</small></span>${S.offline ? "" : `<span class="open">Open${icon("out")}</span>`}</span><span class="shot" aria-hidden="true">${screen(c.id, esc(bot.name), "-90 10 500 172")}${!S.offline && asleep(c) ? icon("moon") : ""}</span></button></section>`}
        <section class="card2">${go("library", "folder", "Library", files.length ? "" : "Files you share show up here", files.length ? plural(files.length, "file") : "")}${strip.length ? `<div class="strip">${strip.map(tile).join("")}</div>` : files.slice(0, 2).map((k) => line(c, k)).join("")}</section>
        ${bot.group ? "" : `<section class="card2">${go("routines", "again", "Routines", on[0] ? `Next: ${on[0].text}` : "Work it does on a schedule", on.length ? `${on.length} on` : "None on")}${go("skills", "star", "Skills", skills.slice(0, 2).map((s) => s.name).join(", ") || "Things it knows how to do", skills.length ? `${skills.length} on` : "None on")}</section>`}
        <section class="card2">${sw("careful", "Ask me first", "Before it sends, pays or publishes", c.careful)}</section>
      </div><footer>${icon(c.notify ? "bell" : "bellOff")}${sw("notify", "Notifications", c.notify ? "Replies and questions" : "Off. New replies still show a dot", c.notify)}</footer>`;
    },
    library(c, bot) {
      const all = libraryOf(c); if (!all.some((k) => typeOf(fileOf(k)) === lib.kind)) lib.kind = "all"; /* its last file is gone */
      const q = lib.q.trim().toLowerCase(), pool = all.filter((k) => (lib.from === "any" || (makerOf(c, k) === "you") === (lib.from === "you")) && fileOf(k).name.toLowerCase().includes(q));
      const hit = pool.filter((k) => lib.kind === "all" || typeOf(fileOf(k)) === lib.kind), seen = hit.filter((k) => /picture|video/.test(typeOf(fileOf(k)))), rest = hit.filter((k) => !seen.includes(k));
      const who = { any: "From anyone", you: "From you", bot: bot.group ? "From the bots" : `From ${bot.name}` };
      const none = all.length ? `<div class="blank"><b>No files match</b><button class="pill" data-p="reset" data-k="reset">Show all files</button></div>` : `<div class="blank"><b>Nothing here yet</b><p>Files you send to ${esc(bot.name)}, and files it makes, stay here.</p></div>`;
      return head("Library", `<button class="ib" data-p="add" data-k="add" aria-label="Add files" data-tip="Add files">${icon("plus")}</button>`) + `<div class="in">
        ${all.length ? `<label class="seek">${icon("search")}<input data-k="q" type="text" placeholder="Search files" aria-label="Search files" value="${esc(lib.q)}" autocomplete="off"></label>
        <div class="kinds" role="group" aria-label="Kind of file">${KINDS.map(([k, label]) => { const n = k === "all" ? pool.length : pool.filter((x) => typeOf(fileOf(x)) === k).length; return k === "all" || all.some((x) => typeOf(fileOf(x)) === k) ? `<button data-p="kind" data-k="${k}" aria-pressed="${lib.kind === k}">${label}<small>${n}</small></button>` : ""; }).join("")}</div>
        <button class="from" data-p="from" data-k="from" aria-haspopup="menu">${esc(who[lib.from])}${icon("chevronDown")}</button>` : ""}
        ${seen.length ? `<div class="grid">${seen.map(tile).join("")}</div>` : ""}${rest.length ? `<section class="card2">${rest.map((k) => line(c, k)).join("")}</section>` : ""}${hit.length ? "" : none}</div>`;
    },
    routines(c, bot) {
      return head("Routines") + `<div class="in"><p class="lead">Work ${esc(bot.name)} does by itself, at a time you choose.</p>
        ${c.routines.map((r, i) => `<section class="card2 job"><div class="top"><span class="l"><b>${esc(r.name)}</b><small>${whenOf(r)}</small></span><button class="tog bare" role="switch" aria-checked="${r.on}" aria-label="${esc(r.name)}" data-p="routine" data-k="r${i}" data-i="${i}"><i></i></button></div>
          <dl><dt>Next run</dt><dd>${r.on ? runOf(r, 1).text : "Paused"}</dd><dt>Last run</dt><dd>${r.running ? "Running now" : r.did ? `${r.ran}. ${esc(r.did)}` : "Not yet"}</dd></dl><div class="btns"><button class="pill" data-p="runnow" data-k="n${i}" data-i="${i}" aria-disabled="${!!r.running}" aria-label="${r.running ? `${esc(r.name)} is running` : `Run ${esc(r.name)} now`}">${r.running ? "Running…" : "Run now"}</button><button class="pill" data-p="change" data-k="c${i}" data-i="${i}" aria-label="Change ${esc(r.name)}">Change</button></div></section>`).join("") || `<div class="blank"><b>No routines yet</b><p>Tell ${esc(bot.name)} what to do and when.</p></div>`}
        <button class="pill wide" data-p="newroutine" data-k="new">${icon("plus")}New routine</button></div>`;
    },
    skills(c, bot) {
      return head("Skills") + `<div class="in"><p class="lead">What ${esc(bot.name)} knows how to do. Type <kbd>/</kbd> in a message to use one.</p>
        <section class="card2">${D.SKILLS.toSorted((a, b) => c.start.has(b.id) - c.start.has(a.id)).map((s) => sw(`skill:${s.id}`, esc(s.name), esc(s.note), c.skills.has(s.id))).join("")}</section></div>`;
    },
    file(c, bot, key) {
      const f = fileOf(key), text = f.md ?? f.raw;
      const body = f.kind === "Video" && f.art ? `<button class="player${playing ? " on" : ""}" data-p="play" data-k="play" aria-label="${playing ? "Pause" : "Play"} ${esc(f.name)}">${f.art()}<em>${icon(playing ? "pause" : "play")}</em><u></u></button>` : f.img ? `<img class="full" src="${f.img}" alt="${esc(f.name)}">` : f.art ? `<div class="full">${f.art()}</div>` : f.md ? `<div class="md${f.kind === "PDF" ? " sheet" : ""}">${md(f.md)}</div>` : f.raw ? `<div class="md"><p style="white-space:pre-wrap">${esc(f.raw)}</p></div>` : `<div class="blank">${icon("page")}<p>The mock-up can’t show this kind of file.</p></div>`;
      return head(f.name, `<button class="ib" data-p="filemore" data-k="filemore" aria-label="More" aria-haspopup="menu" data-tip="More">${icon("more")}</button>`) + `<div class="in"><p class="lead">${esc([f.kind, f.size, makerOf(c, key) === "you" ? "From you" : `From ${makerName(makerOf(c, key))}`, f.day ?? "Today"].join(" · "))}</p>${body}</div><footer class="two"><button class="pill main" data-p="usefile" data-k="usefile">Use in a message</button>${text ? `<button class="pill" data-p="copyfile" data-k="copyfile">Copy text</button>` : ""}</footer>`;
    },
  };

  /* Draws only when something changed, so a face in the panel does not restart its animation at every step of a reply. */
  function render(dir) {
    $("#identity").setAttribute("aria-expanded", String(!!S.panel)); D.app.classList.toggle("has-panel", !!S.panel);
    panel.hidden = !S.panel; if (!S.panel) { drawn = ""; return; }
    const c = cur(), bot = botOf(c.id), key = S.panel.startsWith("file:") && S.panel.slice(5), page = key ? "file" : S.panel;
    const html = views[page](c, bot, key); if (html === drawn) return;
    const f = document.activeElement, had = panel.contains(f) && (f.id ? `#${f.id}` : f.dataset.k && `[data-k="${CSS.escape(f.dataset.k)}"]`), at = f?.selectionStart, top = dir ? 0 : $(".in", panel)?.scrollTop ?? 0;
    drawn = html; panel.innerHTML = html; panel.dataset.page = page;
    panel.setAttribute("aria-label", key ? fileOf(key).name : page === "about" ? `About ${bot.name}` : `${page[0].toUpperCase()}${page.slice(1)} of ${bot.name}`);
    const box = $(".in", panel); box.scrollTop = top; if (dir) box.classList.add(dir);
    if (!dir && had) { const el = $(had, panel) ?? $("#panel-close"); el.focus({ preventScroll: true }); if (at != null && el.setSelectionRange) el.setSelectionRange(at, at); }
  }
  const scrolls = {};
  function to(what) { scrolls[S.panel] = $(".in", panel).scrollTop; trail.push([S.panel, document.activeElement?.dataset.k]); S.panel = what; playing = false; render("fwd"); $("#panel-back").focus({ preventScroll: true }); }
  function back() { const [what, k] = trail.pop(); S.panel = what; playing = false; render("bwd"); $(".in", panel).scrollTop = scrolls[what] ?? 0; (k && $(`[data-k="${CSS.escape(k)}"]`, panel) || $("#panel-close")).focus({ preventScroll: true }); }
  /* From outside the panel. Every page still leads back to the overview. */
  function open(what) {
    if (S.panel === what) return close();
    if (!S.panel) opener = document.activeElement;
    lib = { kind: "all", from: "any", q: "" }; playing = false;
    trail = what === "about" ? [] : what.startsWith("file:") ? [["about"], ["library"]] : [["about"]];
    S.panel = what; render("fwd"); $("#panel-close").focus({ preventScroll: true });
  }
  function close() { S.panel = null; trail = []; render(); (opener?.isConnected ? opener : D.input).focus({ preventScroll: true }); }
  /* Another chat: a wide window keeps the panel open and shows the new bot. */
  function moved() { trail = []; drawn = ""; lib = { kind: "all", from: "any", q: "" }; S.panel = S.panel && D.app.clientWidth > 900 ? "about" : null; }

  /* Puts the start of a message in the box, after what you already typed. You finish and send it. */
  function write(text) {
    const c = cur(); c.draft = D.input.value = `${c.draft.trim() ? `${c.draft.trimEnd()}\n` : ""}${text}`;
    if (D.app.clientWidth <= 900) { S.panel = null; render(); }
    D.renderBox(); D.input.focus(); D.input.setSelectionRange(D.input.value.length, D.input.value.length);
  }

  /* A group shows the faces of its bots, so only a single bot has an icon to change. */
  function edit(bot) {
    const look = { id: bot.id, shape: bot.shape, tone: bot.tone };
    D.openDialog(`<form method="dialog"><h2>Edit ${esc(bot.name)}</h2>${bot.group ? "" : `<div id="look"></div><span class="lbl" id="shape-l">Icon</span><div class="pick six" id="shapes" role="group" aria-labelledby="shape-l"></div><span class="lbl" id="tone-l">Color</span><div class="pick tones" id="tones" role="group" aria-labelledby="tone-l"></div>`}<label class="lbl" for="nm">Name</label><input class="f" id="nm" maxlength="24" required value="${esc(bot.name)}"><label class="lbl" for="job">What it does</label><textarea class="f" id="job" rows="2" maxlength="160">${esc(bot.about)}</textarea><div class="btns"><button type="button" class="pill" data-x>Cancel</button><button class="pill main">Save</button></div></form>`);
    if (!bot.group) {
      const draw = () => {
        $("#look").innerHTML = avatar(look, "idle", 72);
        $("#shapes").innerHTML = D.SHAPES.map((s) => `<button type="button" data-v="${s}" aria-label="${s}" aria-pressed="${s === look.shape}">${avatar({ ...look, shape: s }, "idle", 34)}</button>`).join("");
        $("#tones").innerHTML = COLORS.map(([name, tone]) => `<button type="button" data-v="${tone}" aria-label="${name}" aria-pressed="${tone === look.tone}" style="--tone:${tone === D.DARK ? "var(--pip)" : tone}"></button>`).join("");
      };
      const choose = (box, key) => { $(box).onclick = (e) => { const b = e.target.closest("[data-v]"); if (b) { look[key] = b.dataset.v; draw(); $(`${box} [data-v="${look[key]}"]`).focus(); } }; };
      draw(); choose("#shapes", "shape"); choose("#tones", "tone");
    }
    $("#nm").select(); D.named((name) => { bot.name = name; bot.about = $("#job").value.trim(); bot.shape = look.shape; bot.tone = look.tone; D.renderList(); D.renderChat(); });
  }

  function newRoutine() {
    const c = cur();
    D.openDialog(`<form method="dialog"><h2>New routine</h2><label class="lbl" for="nm">Name</label><input class="f" id="nm" maxlength="40" required placeholder="Morning summary"><label class="lbl" for="task">What ${esc(botOf(c.id).name)} does</label><textarea class="f" id="task" rows="3" maxlength="300" required placeholder="List what moved and what needs me."></textarea>
      <div class="two-up"><span><label class="lbl" for="days">How often</label><select class="f" id="days">${DAYS.map(([k, label]) => `<option value="${k}"${k === "day" ? " selected" : ""}>${label}</option>`).join("")}</select></span><span id="at-box"><label class="lbl" for="at">Time</label><input class="f" id="at" type="time" required value="09:00"></span></div>
      <div class="btns"><button type="button" class="pill" data-x>Cancel</button><button class="pill main">Save</button></div></form>`);
    $("#days").onchange = () => { $("#at-box").hidden = $("#at").disabled = $("#days").value === "hour"; }; $("#nm").focus();
    D.named((name) => { const r = { name, task: $("#task").value.trim(), days: $("#days").value, at: $("#at").value, on: true }; c.routines.push(r); render(); toast(`Saved. Next run: ${runOf(r, 1).text}`); });
  }

  /* The computer, full size. You watch first, and take over only when you choose to. */
  function computer() {
    const c = cur(), bot = botOf(c.id), name = esc(bot.name); let note = "", timer;
    if (S.offline) return toast("You’re offline. This is the last picture of the screen.");
    c.awake = true; render();
    const face = () => avatar(bot, c.mine ? "idle" : D.moodOf(bot, c)), says = () => note || (c.mine ? `You’re in control. ${bot.name} waits.` : c.run ? `${bot.name} is working. You’re watching.` : "You’re watching");
    /* The bot can start or finish while you watch. Only the words and the face change, so focus stays where it is. */
    watching = () => { const el = $(".pc-top small"); if (el && el.textContent !== says()) { el.textContent = says(); $(".pc-top .av").outerHTML = face(); } };
    const draw = () => {
      const html = `<div class="pc-top">${face()}<span class="l"><b>${name}’s computer</b><small role="status">${esc(says())}</small></span><button class="pill main" id="take">${c.mine ? "Hand it back" : "Take control"}</button><button class="ib" id="pc-more" aria-label="Computer options" aria-haspopup="menu">${icon("more")}</button><button class="ib" data-x aria-label="Close">${icon("close")}</button></div><div class="big${c.mine ? " mine" : ""}">${screen(c.id, name)}</div>`;
      if (dialog.open) dialog.innerHTML = html; else D.openDialog(html, `pcview${D.narrow() ? " narrow" : ""}`);
      $("#take").onclick = () => { c.mine = !c.mine; draw(); D.next(c); $("#take").focus(); };
      $("#pc-more").onclick = (e) => D.menu(e.currentTarget, [{ icon: "again", label: "Restart", note: "Files stay", run: () => { note = "Restarting…"; draw(); clearTimeout(timer); timer = setTimeout(() => { note = ""; watching?.(); }, 1400); } }, { icon: "moon", label: "Put to sleep", note: "Wakes when it’s needed", off: !!c.run, run: () => { c.awake = false; dialog.close(); render(); toast(`${bot.name}’s computer is asleep`); } }], "down-end");
    };
    draw(); $("#take").focus();
    dialog.addEventListener("close", () => { clearTimeout(timer); watching = null; if (c.mine) { c.mine = false; D.next(c); } const at = document.activeElement; if (at === document.body || dialog.contains(at)) $("[data-k=pc]", panel)?.focus({ preventScroll: true }); }, { once: true });
  }

  const acts = {
    close, back, to: (b) => { lib = { kind: "all", from: "any", q: "" }; to(b.dataset.k); }, file: (b) => to(`file:${b.dataset.k}`), bot: (b) => { D.select(b.dataset.k); }, pc: computer,
    more: (b) => D.menu(b, D.botMenu(botOf(cur().id)).filter((i) => i?.label !== "Edit"), "down-end"),
    edit: () => edit(botOf(cur().id)), share: () => D.copy(`https://skydocked.example/bots/${cur().id}`, "Link copied"),
    tog: (b) => { const c = cur(), k = b.dataset.k; if (k.startsWith("skill:")) { const id = k.slice(6); c.skills.has(id) ? c.skills.delete(id) : c.skills.add(id); } else c[k] = !c[k]; flip(b); },
    routine: (b) => { const r = cur().routines[b.dataset.i]; r.on = !r.on; flip(b); },
    runnow: (b) => { const c = cur(), r = c.routines[b.dataset.i]; if (r.running) return; if (D.away(c)) return toast("You’re offline. Try again when you’re back."); r.running = true; D.say(`Running ${r.name}`); render(); D.runRoutine(c, r); },
    change: (b) => { if (/^Change routine “.*”: ?$/.test(cur().draft)) cur().draft = ""; write(`Change routine “${cur().routines[b.dataset.i].name}”: `); }, newroutine: () => newRoutine(),
    kind: (b) => { lib.kind = b.dataset.k; render(); }, reset: () => { lib = { kind: "all", from: "any", q: "" }; render(); $(".seek input", panel).focus(); },
    from: (b) => { const bot = botOf(cur().id); D.menu(b, [["any", "From anyone"], ["you", "From you"], ["bot", bot.group ? "From the bots" : `From ${bot.name}`]].map(([k, label]) => ({ icon: lib.from === k ? "check" : "blank", label, run: () => { lib.from = k; render(); } })), "down"); },
    add: () => D.pick((keys) => { const c = cur(); c.added.unshift(...keys); render(); if (keys.length) toast(`${plural(keys.length, "file")} added to the library`); }),
    play: () => { playing = !playing; render(); },
    copyfile: () => { const f = fileOf(S.panel.slice(5)); D.copy(f.md ?? f.raw); },
    usefile: () => { const c = cur(), key = S.panel.slice(5); if (!c.chips.includes(key)) c.chips.push(key); if (D.narrow()) { S.panel = null; render(); } D.renderBox(); D.input.focus(); },
    filemore: (b) => { const c = cur(), key = S.panel.slice(5), f = fileOf(key); D.menu(b, [{ icon: "arrowDown", label: "Save to this computer", run: () => toast("The mock-up can’t save files") }, { icon: "trash", label: "Delete from the library", run: () => { c.removed.add(key); back(); toast(`${f.name} deleted`, "Undo", () => { c.removed.delete(key); render(); }); } }], "down-end"); },
  };
  /* Lets the switch slide first, then draws the words that changed with it. */
  const flip = (b) => { b.setAttribute("aria-checked", b.getAttribute("aria-checked") !== "true"); setTimeout(render, D.still() ? 0 : 180); };
  panel.addEventListener("click", (e) => { const b = e.target.closest("[data-p]"); if (b) acts[b.dataset.p]?.(b); });
  panel.addEventListener("input", (e) => { if (e.target.dataset.k === "q") { lib.q = e.target.value; render(); } });
  return { open, close, render, moved, edit, refresh: () => { watching?.(); S.panel && PAGES.includes(S.panel) && render(); } };
}
export { ITEMS };
