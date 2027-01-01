/* ---------- small helpers ---------- */
const $ = (s, el = document) => el.querySelector(s), $$ = (s, el = document) => [...el.querySelectorAll(s)];
const root = document.documentElement, app = $("#app"), side = $("#side"), list = $("#list"), log = $("#log"), scroller = $("#scroll"), composer = $("#composer"), shelf = $("#shelf"), input = $("#input"), panel = $("#panel"), pop = $("#pop"), suggest = $("#suggest"), dialog = $("#dialog"), tip = $("#tip");
const PATHS = { ...ICONS, ...EXTRA };
const icon = (name) => `<svg class="icon" viewBox="0 0 24 24" aria-hidden="true">${PATHS[name] ?? ""}</svg>`;
const esc = (s) => String(s).replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const uid = () => Math.random().toString(36).slice(2, 9);
const still = () => root.dataset.motion === "reduced" || matchMedia("(prefers-reduced-motion:reduce)").matches;
const narrow = () => app.clientWidth <= 660;
const timeOf = (t) => new Date(t).toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
const lasted = (s) => (s < 60 ? `${s} seconds` : `${Math.floor(s / 60)} min${s % 60 ? ` ${s % 60} s` : ""}`);
const say = (text) => { $("#sr").textContent = ""; setTimeout(() => ($("#sr").textContent = text), 30); };
$$("[data-icon]").forEach((el) => (el.outerHTML = icon(el.dataset.icon)));

/* ---------- state ---------- */
const S = { bots: 7, day: "normal", size: "desktop", offline: false, sel: "marlow", fold: false, find: null, panel: null, search: null };
let bots = [], chats = new Map();
const botOf = (id) => bots.find((b) => b.id === id) ?? BOTS.find((b) => b.id === id);
// A hidden bot only leaves the lists. Its messages and groups still need its name and face.
const shownBots = () => bots.filter((b) => !b.hidden);
const chatOf = (id) => chats.get(id);
const cur = () => chatOf(S.sel);
const answers = (bot) => bot.group ?? [bot.id];
const newChat = (bot, msgs = []) => ({ id: bot.id, msgs: msgs.map((m) => ({ id: uid(), ...m })), draft: "", chips: [], skill: null, reply: null, editing: null, queue: [], after: [], ask: null, asks: [], sending: [], run: null, unread: false, model: "opus", level: "Medium", notify: true, careful: true, top: null });

function begin() {
  for (const c of chats.values()) stopTimers(c);
  const extra = MORE_NAMES.map((name, i) => ({ id: name.toLowerCase(), name, shape: Object.keys(SHAPES)[(i * 5 + 3) % 12], tone: TONES[(i * 4 + 2) % TONES.length], role: "Example bot", about: "Here to show how a long list looks." }));
  bots = (S.bots === 1 ? BOTS.slice(0, 1) : S.bots === 30 ? [...BOTS, ...extra] : BOTS).map((b) => ({ ...b }));
  chats = new Map();
  for (const b of bots) seed(b.id);
  if (!chatOf(S.sel)) S.sel = bots[0].id;
  cur().unread = false;
}
/* Puts one chat in the state it has at the start of a quiet, normal or busy day. */
function seed(id) {
  hideToast(); // it may point at a chat that is about to go
  const c = newChat(botOf(id), SEED[id]?.() ?? []), quiet = S.day === "quiet", busy = S.day === "busy"; chats.set(id, c);
  if (id === "fern") botOf(id).resting = true;
  if (id === "tally") { if (quiet) c.msgs.push({ id: uid(), kind: "note", icon: "mail", text: `You sent the reminder at ${timeOf(now - 20 * MIN)}`, t: now - 20 * MIN }); else c.ask = { ...EMAIL(), by: id }; }
  if (id === "quill") { if (quiet) c.msgs.push({ id: uid(), ...B("The brief is ready, and it fits on one page. Who gives the demo is still open.", 0, { secs: 41, files: ["brief"], steps: [["search", "Read Marlow’s notes"], ["edit", "Wrote the first draft"]] }) }); else start(c, { text: "write the brief", slow: 5, hold: true }); }
  if (id === "juno") c.unread = !quiet;
  if (!busy) return;
  if (id === "crew") c.ask = { type: "question", by: "marlow", people: true, title: "How many people should we invite?", options: ["65, as planned", "80, fill the room", "50, keep it small"] };
  if (id === "sprocket") start(c, { text: "fix", slow: 6, hold: true });
  if (id === "pip") c.msgs.push({ id: uid(), ...B("Two bots need an answer from you: **Tally** and **Marlow**. Everything else is moving.", 0, { secs: 4 }) });
  if (["pip", "atlas", "echo", "iris", "nix"].includes(id)) c.unread = true;
}

/* ---------- avatars ---------- */
function avatar(bot, state, size) {
  if (bot.group) return `<span class="av pair"${size ? ` style="--size:${size}px"` : ""} aria-hidden="true">${bot.group.slice(0, 2).map((id) => avatar(botOf(id), state === "work" || state === "talk" ? state : "idle")).join("")}</span>`;
  const { d, e } = SHAPES[bot.shape], seed = [...bot.id].reduce((n, c) => (n * 31 + c.charCodeAt(0)) % 997, 7) / 997, pip = bot.id === "pip";
  const eye = (x) => `<g class="eye"><ellipse cx="${x}" cy="0" rx="6.3" ry="10" fill="${pip ? "#fff" : "#1a1816"}"/><circle cx="${x + 2}" cy="-4.5" r="2.2" fill="${pip ? "#1a1816" : "#ffffffeb"}"/></g>`;
  return `<span class="av" ${pip ? "data-pip" : ""} data-state="${state ?? "idle"}" aria-hidden="true" style="${size ? `--size:${size}px;` : ""}--phase:${-Math.round(seed * 9000)}ms;--pace:${(5.2 + seed * 3.4).toFixed(2)}s"><svg viewBox="0 0 100 100"><g class="body"><g class="shell"><path d="${d}" style="fill:${pip ? "var(--pip)" : bot.tone}"/><path d="${d}" fill="url(#sheen)"/></g><g transform="translate(${e[0]} ${e[1]})"><g class="eyes">${eye(-12)}${eye(12)}</g><path class="lids" d="M-19 -1q7 8 14 0M5 -1q7 8 14 0"/></g></g></svg></span>`;
}
const moodOf = (bot, c) => (c.run && !away(c) ? (c.run.text ? "talk" : "work") : bot.resting ? "rest" : "idle");

/* ---------- markdown (safe: everything is escaped first) ---------- */
function inline(text, m) {
  const keep = [];
  const hold = (html) => `\u0001${keep.push(html) - 1}\u0001`;
  let s = text.replace(/`([^`]+)`/g, (_, c) => hold(`<code>${esc(c)}</code>`));
  s = s.replace(/\[\[(\d+)\]\]/g, (_, n) => { const src = m?.sources?.[n]; return src ? hold(`<button class="src" data-act="source" data-n="${n}" aria-haspopup="dialog" aria-label="Source: ${esc(src.title)}">${esc(src.short)}</button>`) : ""; });
  s = s.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g, (_, t, u) => hold(`<a href="${esc(u)}" target="_blank" rel="noopener">${esc(t)}</a>`));
  s = esc(s).replace(/\*\*(.+?)\*\*/g, "<strong>$1</strong>").replace(/(^|[^*])\*([^*\s][^*]*)\*/g, "$1<em>$2</em>");
  return s.replace(/\u0001(\d+)\u0001/g, (_, n) => keep[n]);
}
function md(src, m) {
  const lines = src.split("\n"), out = [];
  for (let i = 0; i < lines.length; ) {
    const line = lines[i];
    if (!line.trim()) { i++; continue; }
    if (line.startsWith("```")) {
      const lang = line.slice(3).trim(), code = [];
      for (i++; i < lines.length && !lines[i].startsWith("```"); i++) code.push(lines[i]);
      i++;
      out.push(`<div class="codebox"><header><span>${esc(lang || "text")}</span><button class="ib sm" data-act="copycode" aria-label="Copy code" data-tip="Copy code">${icon("copy")}</button></header><pre tabindex="0"><code>${esc(code.join("\n"))}</code></pre></div>`);
      continue;
    }
    const h = line.match(/^(#{1,3}) (.*)/);
    if (h) { out.push(`<h${h[1].length}>${inline(h[2], m)}</h${h[1].length}>`); i++; continue; }
    if (line.startsWith("|")) {
      const rows = [];
      for (; i < lines.length && lines[i].startsWith("|"); i++) rows.push(lines[i].replace(/^\||\|\s*$/g, "").split("|").map((c) => c.trim()));
      const align = (rows[1] ?? []).map((c) => (/^-+:$/.test(c) ? ' class="r"' : "")), cell = (t, r) => `<tr>${r.map((c, k) => `<${t}${align[k] ?? ""}>${inline(c, m)}</${t}>`).join("")}</tr>`;
      out.push(`<div class="tw" tabindex="0" role="region" aria-label="Table"><table><thead>${cell("th", rows[0])}</thead><tbody>${rows.slice(2).map((r) => cell("td", r)).join("")}</tbody></table></div>`);
      continue;
    }
    if (line.startsWith(">")) {
      const q = [];
      for (; i < lines.length && lines[i].startsWith(">"); i++) q.push(inline(lines[i].replace(/^> ?/, ""), m));
      out.push(`<blockquote>${q.join("<br>")}</blockquote>`);
      continue;
    }
    const li = /^(- |\d+\. )/;
    if (li.test(line)) {
      const tag = line.startsWith("- ") ? "ul" : "ol", items = [];
      for (; i < lines.length && li.test(lines[i]); i++) items.push(`<li>${inline(lines[i].replace(li, ""), m)}</li>`);
      out.push(`<${tag}>${items.join("")}</${tag}>`);
      continue;
    }
    const p = [line];
    for (i++; i < lines.length && lines[i].trim() && !/^(#{1,3} |\||>|- |\d+\. |```)/.test(lines[i]); i++) p.push(lines[i]);
    out.push(`<p>${p.map((l) => inline(l, m)).join("<br>")}</p>`);
  }
  return out.join("");
}
// While text streams in, a half-written mark would flash as plain characters. Cut it until it is whole.
function settle(text) {
  let s = text.replace(/\[\[?\d*\]?$/, "");
  const last = s.slice(s.lastIndexOf("\n") + 1);
  if (!/```/.test(last)) {
    if ((last.match(/\*\*/g) ?? []).length % 2) s += "**";
    if ((last.match(/`/g) ?? []).length % 2) s += "`";
  }
  s = s.replace(/\*\*\*\*$/, "").replace(/``$/, (x, at) => (s[at - 1] === "`" ? x : ""));
  return s.replace(/\n\|[^\n]*$/, (row) => (/\|\s*$/.test(row) && row.length > 3 ? row : ""));
}
function poster(i, blue) {
  const inks = blue ? ["#1d4fd8", "#dbe6ff", "#ffb938"] : [["#f2542d", "#fff1d6", "#1f2a44"], ["#14342b", "#f6c945", "#f3efe4"], ["#3d2c8d", "#ff8fa3", "#fdf3e7"]][i];
  const art = [`<circle cx="75" cy="92" r="46" fill="${inks[1]}"/><path d="M29 92a46 46 0 0 0 92 0z" fill="${inks[2]}"/>`, `<path d="M20 130V62h34v68zM58 130V36h34v94zM96 130V80h34v50z" fill="${inks[1]}"/><circle cx="113" cy="52" r="15" fill="${inks[2]}"/>`, `<path d="M75 34 122 118H28z" fill="${inks[1]}"/><circle cx="75" cy="98" r="22" fill="${inks[2]}"/>`][i];
  return `<svg viewBox="0 0 150 200" role="img" aria-label="Poster ${i + 1}"><rect width="150" height="200" fill="${inks[0]}"/>${art}<text x="16" y="164" fill="${inks[2]}" font-family="Skydocked Sans,sans-serif" font-weight="800" font-size="15">Come and see</text><text x="16" y="180" fill="${inks[1]}" font-family="Skydocked Sans,sans-serif" font-weight="500" font-size="8">21 January, 6 pm, Harbor Hall</text></svg>`;
}

/* ---------- sidebar ---------- */
const statusOf = (bot, c) => (c.ask ? ["ask", "Asks you"] : c.run ? ["", away(c) ? "Waiting" : "Working"] : c.id !== S.sel && (c.draft.trim() || c.chips.length) ? ["", "Draft"] : null);
function renderList() {
  const q = S.search?.trim().toLowerCase(), plain = (s) => s.replace(/^(#{1,3} |- |\d+\. |> ?|```.*)/, "").replace(/\s?\[\[\d+\]\]|\*\*|`/g, "");
  let shown = shownBots().map((b) => ({ b }));
  if (q) shown = bots.flatMap((b) => {
    const text = chatOf(b.id).msgs.filter((m) => m.kind !== "note").reverse().flatMap((m) => (m.kind === "user" ? [m.text ?? ""] : m.text.split(/\n|\|/).map(plain))).find((t) => t.toLowerCase().includes(q));
    if (!text) return b.name.toLowerCase().includes(q) ? [{ b }] : [];
    const at = text.toLowerCase().indexOf(q), from = Math.max(0, at - 12);
    return [{ b, hit: `${from ? "…" : ""}${esc(text.slice(from, at))}<mark>${esc(text.slice(at, at + q.length))}</mark>${esc(text.slice(at + q.length, at + 60))}` }];
  });
  const focus = document.activeElement?.closest?.(".row")?.dataset.id, was = list.scrollTop;
  list.innerHTML = shown.map(({ b, hit }) => {
    const c = chatOf(b.id), on = b.id === S.sel, st = statusOf(b, c);
    return `<button class="row${b.top && !q ? " top" : ""}${b.resting && !c.run ? " rest" : ""}${c.unread ? " new" : ""}${c.ask ? " asks" : ""}" data-id="${b.id}" ${on ? 'aria-current="page"' : ""} ${S.fold ? `data-tip="${esc(b.name)}${st ? `. ${st[1]}` : ""}" aria-label="${esc(b.name)}${st ? `. ${st[1]}` : ""}${c.unread ? ". New message" : ""}"` : ""}>${avatar(b, moodOf(b, c))}<span class="name${hit ? " two" : ""}">${esc(b.name)}${hit ? `<span class="hit">${hit}</span>` : ""}</span>${hit ? "" : st ? `<span class="st ${st[0]}">${st[1]}</span>` : c.unread ? '<span class="dot"><span class="sr">New message</span></span>' : ""}</button>`;
  }).join("") || `<p class="none">No bot or chat matches “${esc(S.search)}”.</p>`;
  list.scrollTop = was; peek();
  if (focus) $(`.row[data-id="${focus}"]`, list)?.focus({ preventScroll: true });
  cut();
}
/* A bot that needs you never gets lost in a long list. */
function peek() {
  const el = $("#peek"), top = list.scrollTop, end = top + list.clientHeight, far = $$(".row.asks:not([aria-current])", list).map((r) => ({ r, up: r.offsetTop + 30 < top, down: r.offsetTop + 18 > end })).filter((x) => x.up || x.down);
  el.hidden = !far.length || S.search != null; if (el.hidden) return;
  const up = far.filter((x) => x.up), some = up.length ? up : far, first = some[up.length ? up.length - 1 : 0].r, name = botOf(first.dataset.id).name, text = some.length > 1 ? `${some.length} need you` : "1 needs you";
  el.innerHTML = `<span>${S.fold ? some.length : esc(text)}</span>${icon(up.length ? "chevronUp" : "chevronDown")}`; el.setAttribute("aria-label", `${text}. Show ${name}`);
  el.onclick = () => { first.scrollIntoView({ block: "center", behavior: still() ? "instant" : "smooth" }); first.focus({ preventScroll: true }); };
}
/* The selected row is cut out of the sidebar, so the chat's paper reaches under the bot. */
let bay = null, bayRun = 0;
function cutPath(y1, y2) {
  const W = side.clientWidth, H = side.clientHeight, x = W - 0.75, left = 12.5, h = y2 - y1;
  if (h < 16 || narrow()) return `M-3 -3H${x}V${H + 3}H-3Z`;
  const r = Math.min(h / 2, 25), f = 12;
  return `M-3 -3H${x}V${y1 - f}Q${x} ${y1} ${x - f} ${y1}H${left + r}A${r} ${r} 0 0 0 ${left + r} ${y2}H${x - f}Q${x} ${y2} ${x} ${y2 + f}V${H + 3}H-3Z`;
}
function bayTarget() {
  const row = $(".row[aria-current]", list);
  if (!row) return [0, 0];
  const top = list.offsetTop, y = top + row.offsetTop - list.scrollTop;
  return [Math.max(y - 1, top + 12), Math.min(y + row.offsetHeight + 1, top + list.clientHeight - 12)];
}
function cut(glide) {
  const path = $("#cut path"), to = bayTarget(), from = bay ?? to;
  cancelAnimationFrame(bayRun);
  const put = (a) => { bay = a; path.setAttribute("d", cutPath(...a)); };
  if (!glide || still()) return put(to);
  const t0 = performance.now(), step = (t) => {
    const k = Math.min(1, (t - t0) / 300), e = 1 - (1 - k) ** 4, end = bayTarget();
    put(from.map((v, i) => v + (end[i] - v) * e));
    if (k < 1) bayRun = requestAnimationFrame(step);
  };
  bayRun = requestAnimationFrame(step);
}
function select(id, keep) {
  if (!chatOf(id)) return;
  const old = cur();
  if (old && S.sel !== id) { old.top = near() ? null : scroller.scrollTop; closeFind(); if (S.panel) S.panel = null; }
  S.sel = id; botOf(id).hidden = false;
  cur().unread = false;
  hidePop(); hideSuggest(); if (dictation) endDictation(false);
  renderList(); cut(true); renderChat();
  if (!keep) { app.classList.add("in-chat"); if (!narrow()) input.focus({ preventScroll: true }); }
}

/* ---------- messages ---------- */
const act = (name, ic, label, extra = "") => `<button class="ib" data-act="${name}" aria-label="${label}" data-tip="${label}" ${extra}>${icon(ic)}</button>`;
const fileCard = (f, key) => `<button class="file" data-act="file" data-file="${esc(key)}"><span class="ic">${f.img ? `<img src="${f.img}" alt="">` : icon("page")}</span><span><b>${esc(f.name)}</b><small>${esc(f.kind)}, ${esc(f.size)}</small></span><span>Open</span></button>`;
const fileOf = (key) => FILES[key] ?? uploads.get(key);
const uploads = new Map();
const quoteOf = (c, id) => { const m = c.msgs.find((x) => x.id === id); return m ? (m.text || m.files?.map((k) => fileOf(k).name).join(", ") || m.skill || "").replace(/\[\[\d+\]\]|[*`#|>]/g, "").replace(/\s+/g, " ").slice(0, 120) : "A deleted message"; };
function stepsHtml(steps) { return `<ol class="steps">${steps.map(([ic, t]) => `<li>${icon(ic)}<span>${esc(t)}</span></li>`).join("")}</ol>`; }
function messageHtml(c, m, i) {
  const bot = botOf(c.id), last = i === c.msgs.length - 1 && !c.run, cls = `${last ? " last" : ""}${m.fresh ? " in" : ""}`;
  if (m.kind === "note") return `<div class="note${m.fresh ? " in" : ""}" data-id="${m.id}">${icon(m.icon ?? "check")}<span>${esc(m.text)}</span>${m.undo ? '<button class="pill" data-act="undosend">Undo</button>' : ""}</div>`;
  const react = m.react ? `<div class="react"><button data-act="unreact" aria-label="Remove your ${m.react} reaction">${m.react}</button></div>` : "";
  if (m.kind === "user") return `<article class="m user${m.failed ? " failed" : ""}${cls}" data-id="${m.id}" aria-label="You, ${timeOf(m.t)}">
    ${m.reply ? `<div class="quote">${icon("reply")}<span>${esc(quoteOf(c, m.reply))}</span></div>` : ""}${m.skill ? `<div class="quote">${icon("star")}<span>${esc(m.skill)}</span></div>` : ""}
    ${(m.files ?? []).map((k) => fileCard(fileOf(k), k)).join("")}${m.text ? `<div class="bubble">${esc(m.text)}</div>` : ""}${react}
    ${m.failed ? `<div class="fail"><span>${esc(m.failed)}</span><button class="pill" data-act="resend">Send again</button></div>` : ""}
    <div class="acts"><time>${timeOf(m.t)}</time>${act("copy", "copy", "Copy")}${act("edit", "edit", "Edit and send again")}${act("more", "more", "More", 'aria-haspopup="menu"')}</div></article>`;
  const by = botOf(m.by ?? c.id), group = !!bot.group || by.id !== bot.id;
  return `<article class="m bot${group ? " group" : ""}${cls}" data-id="${m.id}" aria-label="${esc(by.name)}, ${timeOf(m.t)}">
    ${group ? `${avatar(by)}<div class="by">${esc(by.name)}</div>` : ""}
    ${m.steps ? `<button class="did" data-act="steps" aria-expanded="${!!m.open}">${m.stopped ? "Stopped" : "Worked"} ${m.stopped ? "after" : "for"} ${lasted(m.secs ?? 1)}${icon("chevronRight")}</button>${m.open ? stepsHtml(m.steps) : ""}` : ""}
    <div class="md">${md(m.text, m)}</div>
    ${m.posters ? `<div class="pics">${[0, 1, 2].map((n) => `<button data-act="poster" data-n="${n}" aria-label="Open poster ${n + 1}">${poster(n, m.blue?.includes(n))}</button>`).join("")}</div>` : ""}
    ${(m.files ?? []).map((k) => fileCard(fileOf(k), k)).join("")}${react}
    <div class="acts">${act("copy", "copy", "Copy")}${act("reply", "reply", "Reply to this")}${act("react", "smile", "React", 'aria-haspopup="menu"')}${act("again", "again", "Try again")}${act("more", "more", "More", 'aria-haspopup="menu"')}<time>${timeOf(m.t)}</time></div>
    ${last && m.next && !c.ask ? `<div class="next">${m.next.map((n) => `<button data-act="next">${esc(n)}</button>`).join("")}</div>` : ""}</article>`;
}
function liveHtml(c) {
  const r = c.run, by = botOf(r.by), group = !!botOf(c.id).group || r.by !== c.id;
  if (r.text) return `<article class="m bot${group ? " group" : ""}" id="live">${group ? `${avatar(by, "talk")}<div class="by">${esc(by.name)}</div>` : ""}<div class="md">${md(settle(r.text), r.plan)}</div>${away(c) ? `<p class="held">${doing(r)}</p>` : ""}</article>`;
  return `<div class="m bot" id="live"><button class="did" data-act="livesteps" aria-expanded="${!!r.open}" ${r.at ? "" : "hidden"}>${r.at} ${r.at === 1 ? "step" : "steps"} done${icon("chevronRight")}</button>${r.open && r.at ? stepsHtml(r.plan.steps.slice(0, r.at)) : ""}<div class="live">${avatar(by, away(c) ? "idle" : "work")}<span class="what">${esc(doing(r))}</span><time>${clock(r)}</time></div></div>`;
}
const NOW = { Searched: "Searching", Read: "Reading", Compared: "Comparing", Wrote: "Writing", Found: "Finding", Changed: "Changing", Ran: "Running", Cut: "Cutting", Sketched: "Sketching", Kept: "Keeping", Went: "Going", Checked: "Checking", Looked: "Looking", Made: "Making", Sent: "Sending", Put: "Putting" };
const doing = (r) => { if (away(cur())) return "Waiting until you’re back online"; const t = r.plan.steps?.[r.at]?.[1]; return t ? t.replace(/^\w+/, (w) => NOW[w] ?? w) : "Thinking"; };
const clock = (r) => { const s = Math.floor((Date.now() - r.t0) / 1000); return s < 3 ? "" : s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${s % 60} s`; };
let pinned = true; // true while the newest message is in view, so a growing message box keeps it there
const near = () => scroller.scrollHeight - scroller.scrollTop - scroller.clientHeight < 70;
// The scroll event comes late, so compare with the last position it reported before trusting `pinned`.
let seen = 0; const held = () => pinned && (near() || scroller.scrollTop >= seen - 1);
const toEnd = (smooth) => { pinned = true; scroller.scrollTo({ top: scroller.scrollHeight, behavior: smooth && !still() ? "smooth" : "instant" }); };
function renderLog(stick = near()) {
  const c = cur(), bot = botOf(c.id), f = document.activeElement, fid = f?.closest?.("#log .m")?.dataset.id, fact = f?.dataset?.act;
  if (!c.msgs.length && !c.run) {
    const starters = STARTERS[c.id] ?? STARTERS.any;
    log.innerHTML = `<div class="empty">${avatar(bot, moodOf(bot, c))}<h1>${esc(bot.group ? bot.name : `What can ${bot.name} do for you?`)}</h1><p>${esc(bot.about)}</p><div class="next">${starters.map((s) => `<button data-act="next">${esc(s)}</button>`).join("")}</div></div>`;
  } else log.innerHTML = `<div class="day">Today</div>` + c.msgs.map((m, i) => messageHtml(c, m, i)).join("") + (c.run ? liveHtml(c) : "");
  for (const m of c.msgs) m.fresh = false;
  if (fid && fact) $(`[data-id="${fid}"] [data-act="${fact}"]`, log)?.focus({ preventScroll: true });
  if (S.find) markFound(false);
  if (stick) toEnd();
  jump();
}
function jump() { $("#jump").hidden = near(); $("#jump span").textContent = cur()?.run ? "See the reply" : "Latest"; }

/* ---------- chat frame ---------- */
function renderChat() {
  const c = cur(), bot = botOf(c.id);
  $("#identity").innerHTML = `${avatar(bot, moodOf(bot, c) === "rest" ? "rest" : "idle")}<span class="n">${esc(bot.name)}</span>`;
  $("#identity").setAttribute("aria-label", `About ${bot.name}`);
  input.value = c.draft; input.setAttribute("aria-label", `Message ${bot.name}`);
  renderShelf(); renderBox(); renderPanel(); renderLog(false);
  if (c.top == null) toEnd(); else { pinned = false; scroller.scrollTop = c.top; }
  jump(); document.title = `${bot.name} · Skydocked`;
}
function redraw(c) { const stick = held(); renderList(); if (c.id === S.sel) { renderLog(stick); renderShelf(); renderBox(); if (S.panel && !S.panel.startsWith("file:") && filesOf(c).join() !== panelFiles) { const inside = panel.contains(document.activeElement); renderPanel(); if (inside) $("#panel-close").focus(); } if (stick) toEnd(); } }

/* ---------- message box ---------- */
function renderShelf() {
  const c = cur(), bot = botOf(c.id), parts = [], f = document.activeElement, keep = f?.closest?.("#shelf") && f.name ? [f.name, f.selectionStart] : null, down = $(".mail", shelf)?.scrollTop ?? 0;
  if (away(c)) parts.push(`<div class="sec thin">${icon("globe")}<span class="t" style="white-space:normal">You’re offline. Messages wait here.</span></div>`);
  else if (S.offline && c.ask && c.ask.type !== "question") parts.push(`<div class="sec thin">${icon("globe")}<span class="t" style="white-space:normal">You’re offline. You can send this when you’re back.</span></div>`);
  if (c.ask) parts.push(askHtml(c));
  c.queue.forEach((q, i) => parts.push(`<div class="sec thin">${icon("clock")}<span class="t">${esc(q.text || q.files?.map((k) => fileOf(k).name).join(", ") || q.skill)} <small>${i ? "after that" : "next"}</small></span>${stuck(c, q) ? "" : `<button class="pill" data-act="sendnow" data-i="${i}">Send now</button>`}<button class="ib sm" data-act="editqueue" data-i="${i}" aria-label="Edit waiting message" data-tip="Edit">${icon("edit")}</button><button class="ib sm" data-act="dropqueue" data-i="${i}" aria-label="Remove waiting message" data-tip="Remove">${icon("close")}</button></div>`));
  if (c.editing) parts.push(`<div class="sec thin">${icon("edit")}<span class="t">Editing your message <small>Later messages are replaced</small></span><button class="ib sm" data-act="cancelreply" aria-label="Stop editing">${icon("close")}</button></div>`);
  else if (c.reply) parts.push(`<div class="sec thin">${icon("reply")}<span class="t">${esc(quoteOf(c, c.reply))}</span><button class="ib sm" data-act="cancelreply" aria-label="Cancel reply">${icon("close")}</button></div>`);
  shelf.innerHTML = parts.join("");
  if (keep) { const el = $(`[name="${keep[0]}"]`, shelf); el?.focus(); el?.setSelectionRange?.(keep[1], keep[1]); }
  const mail = $(".mail", shelf); if (mail) { fitMail(); mail.scrollTop = down; moreBelow(mail); }
  edge();
}
function askHtml(c) {
  const a = c.ask, off = away(c) ? " disabled" : "", net = S.offline ? " disabled" : "", by = botOf(a.by ?? c.id), head = `<div class="ask-h">${avatar(by)}<span>${esc(a.title)}</span><em>${esc(by.name)} asks you</em></div>`;
  const wrap = (x) => `<section class="sec" aria-label="${esc(by.name)} needs your answer" data-ask>${head}${x}</section>`;
  if (a.type === "email") return wrap(`<div class="mail"><label>To <input name="to" value="${esc(a.to)}"></label><label>Subject <textarea name="subject" rows="1">${esc(a.subject)}</textarea></label><textarea name="body" aria-label="Email text">${esc(a.body)}</textarea></div><div class="btns"><button type="button" class="pill main" data-act="sendmail"${net}>Send email</button><button type="button" class="pill" data-act="refuse"${off}>Don’t send</button><small>Or write below what to change</small></div>`);
  if (a.type === "allow") return wrap(`<div class="mail"><p style="margin:8px 0 0">${esc(a.detail)}</p></div><div class="btns"><button type="button" class="pill main" data-act="allow"${net}>Allow once</button><button type="button" class="pill" data-act="always"${net}>Always allow</button><button type="button" class="pill" data-act="refuse"${off}>Don’t allow</button></div>`);
  return wrap(`<div class="opts">${a.options.map((o) => `<button type="button" data-act="option"${off}>${esc(o)}</button>`).join("")}</div><div class="btns"><button type="button" class="pill" data-act="refuse"${off}>Skip</button><small>Or write your own answer below</small></div>`);
}
const hasText = (c) => !!(c.draft.trim() || c.chips.length || c.skill);
function renderBox() {
  const c = cur(), bot = botOf(c.id), model = MODELS.find((m) => m.id === c.model), go = $("#go"), stop = c.run && !hasText(c);
  $("#chips").innerHTML = (c.skill ? `<span class="chip"><span class="ic">${icon("star")}</span><span class="t">${esc(c.skill)}</span><button type="button" class="ib" data-act="unskill" aria-label="Remove ${esc(c.skill)}">${icon("close")}</button></span>` : "") + c.chips.map((k, i) => { const f = fileOf(k); return `<span class="chip"><span class="ic">${f.img ? `<img src="${f.img}" alt="">` : icon("page")}</span><span class="t" title="${esc(f.name)}">${esc(f.name)}</span><button type="button" class="ib" data-act="unchip" data-i="${i}" aria-label="Remove ${esc(f.name)}">${icon("close")}</button></span>`; }).join("");
  input.placeholder = c.ask ? (c.ask.type === "email" ? "Say what to change" : c.ask.type === "allow" ? "Say yes or no" : "Write your answer") : c.run ? `Add to what ${botOf(c.run.by).name} is doing` : `Message ${bot.name}`;
  $("#model").innerHTML = `<b>${esc(model.name)}</b>${model.levels === false ? "" : `<small>${c.level}</small>`}${icon("chevronDown")}`;
  $("#model").setAttribute("aria-label", `Model: ${model.name}${model.levels === false ? "" : `, ${c.level} effort`}`);
  go.innerHTML = icon(stop ? "stop" : "arrowUp");
  go.disabled = !stop && !hasText(c); go.style.opacity = go.disabled ? ".35" : "";
  const label = stop ? `Stop ${botOf(c.run.by).name}` : c.editing ? "Send the edited message" : c.run ? "Send after this" : "Send";
  go.setAttribute("aria-label", label); go.dataset.tip = stop ? `${label}  Esc` : `${label}  Enter`;
  grow();
}
function grow() { const stick = held(); input.style.height = "auto"; input.style.height = `${Math.min(200, input.scrollHeight)}px`; edge(); if (stick) toEnd(); }
/* One outline for the box and whatever has opened out of its top edge. */
function edge() {
  const W = composer.clientWidth, H = composer.clientHeight, h = shelf.childElementCount ? shelf.offsetHeight : 0, x = shelf.offsetLeft, r = 24, o = 0.75, R = W - o, B = H - o;
  const top = h ? `M${o} ${h + r}Q${o} ${h} ${r} ${h}H${x - 10}Q${x} ${h} ${x} ${h - 10}V${18}Q${x} ${o} ${x + 18} ${o}H${W - x - 18}Q${W - x} ${o} ${W - x} 18V${h - 10}Q${W - x} ${h} ${W - x + 10} ${h}H${W - r}Q${R} ${h} ${R} ${h + r}` : `M${o} ${r}Q${o} ${o} ${r} ${o}H${W - r}Q${R} ${o} ${R} ${r}`;
  $("#edge path").setAttribute("d", `${top}V${B - r}Q${R} ${B} ${W - r} ${B}H${r}Q${o} ${B} ${o} ${B - r}Z`);
}

/* ---------- a bot at work (a stand-in: it picks a canned answer) ---------- */
function planFor(c, job) {
  const text = job.text ?? "";
  if (job.plan) return job.plan;
  const asked = `${job.skill ?? ""} ${text}`.trim(), sum = /summar/i.test(asked), own = !!job.files?.length;
  const files = (own ? job.files : c.msgs.findLast((m) => m.files?.length)?.files ?? []).map(fileOf);
  if (files.length && (own ? sum || /compare/i.test(asked) : /^(summari[sz]e (it|them|this|that|the files?)|compare (it|them) with the brief)[.!]*$/i.test(asked))) return aboutFiles(files, !sum);
  if (sum && !own) return aboutChat(c);
  if (/put .*live|publish|go live/i.test(text)) return !c.careful && !S.offline ? { net: true, steps: [["check", "Ran the checks"], ["globe", "Put the change live"]], text: "It’s live, and all 14 checks pass. I didn’t ask first, because you turned that off for this chat." } : { steps: [["check", "Ran the checks"]], text: "All 14 checks pass. I need your yes before this goes live.", ask: () => ({ type: "allow", title: "Put the change live?", detail: "This updates banner.css on the live website. You can undo it for 30 days." }) };
  const hit = ANSWERS.find((a) => a.on.test(asked));
  if (hit?.ask && hit.ask().type === "email" && !c.careful && !S.offline) return { net: true, steps: [...hit.steps, ["mail", "Sent the email"]], text: "Sent. I didn’t ask first, because you turned that off for this chat." };
  const blue = /blue/i.test(text), pic = /\bposter [123]\b/i.test(text);
  if ((pic || hit?.posters) && (blue || pic)) {
    const was = c.msgs.findLast((m) => m.posters)?.blue ?? [], n = Math.max(0, +((text.match(/in poster ([123])/gi) ?? text.match(/poster ([123])/gi))?.at(-1).slice(-1) ?? [1, 2, 3][["first", "second", "third"].findIndex((w) => text.toLowerCase().includes(w))] ?? 1) - 1);
    return { steps: [["edit", `Changed poster ${n + 1}`]], posters: true, blue: blue ? [...was, n] : was, text: blue ? `Poster ${n + 1} is blue now. The other two are as they were.` : `I noted your change to poster ${n + 1}. The mock-up can only redraw a poster in blue, so try “make it blue” to see one change.` };
  }
  if (hit && !(own && hit.files && !/brief|write/i.test(asked))) return hit;
  if (own) return { steps: files.map((f) => ["page", `Read ${f.name}`]), text: `I have ${names(files)}. What should I do with ${files[1] ? "them" : "it"}?`, next: [`Summarize ${files[1] ? "them" : "it"}`, ...(files.includes(FILES.brief) ? [] : [`Compare ${files[1] ? "them" : "it"} with the brief`])] };
  c.plain = (c.plain ?? -1) + 1;
  return { text: PLAIN[c.plain % PLAIN.length] };
}
const plainName = (f) => `**${f.name.replace(/[*`]/g, "")}**`, names = (files) => files.map(plainName).join(", ").replace(/, ([^,]*)$/, " and $1");
const NOTE = "This is a sample reply, so it doesn’t judge what the file says.";
function aboutFiles(files, compare) {
  const steps = files.map((f) => ["page", `Read ${f.name}`]);
  if (compare && files.every((f) => f === FILES.brief)) return { text: "That file is the launch brief itself. Add another file, and I’ll compare the two." };
  if (compare) return { steps: [...steps, ["page", "Read Launch brief.md"]], text: `I put ${names(files)} next to the launch brief. Nothing clashes with the date, the place or the plan for the evening.\n\n${NOTE}` };
  const one = (f) => {
    const raw = f.raw ?? f.md;
    if (!raw) return `${plainName(f)} is ${f.size}. The mock-up can’t look inside this kind of file, so there’s nothing to summarize yet.`;
    const words = raw.trim().split(/\s+/).filter(Boolean).length, first = (raw.split("\n").find((l) => l.trim()) ?? "").replace(/[#*`|[\]]/g, "").trim().slice(0, 90);
    return `${plainName(f)} has ${words} ${words === 1 ? "word" : "words"}.${first ? ` It starts with “${first}”.` : ""}`;
  };
  return { steps, text: [...files.map(one), NOTE].join("\n\n") };
}
function aboutChat(c) {
  const you = c.msgs.filter((m) => m.kind === "user" && m.text && !/summar/i.test(m.text)).at(-1), bot = c.msgs.findLast((m) => m.kind === "bot"), cut = (t) => t.replace(/\[\[\d+\]\]|[*`#|>]/g, "").trim().split("\n")[0].slice(0, 140);
  if (!you && !bot) return { text: "There’s nothing to summarize yet. Add a file, or tell me what it’s about." };
  return { steps: [["search", "Read the chat"]], text: `The chat in short:\n\n${you ? `- **You last wrote:** ${cut(you.text)}\n` : ""}${bot ? `- **${botOf(bot.by ?? c.id).name} last said:** ${cut(bot.text)}\n` : ""}\nThis is a sample reply, so it only looks at the last messages.` };
}
// Named bots answer first. Then the bot you reply to, then the one in the group who spoke last.
function speakers(c, text, to) {
  const bot = botOf(c.id), named = shownBots().filter((b) => !b.group && new RegExp(`@${b.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?!\\w)`, "i").test(text ?? "")).map((b) => b.id);
  return named.length ? named : to ? [to] : bot.group ? [c.msgs.findLast((m) => bot.group.includes(m.by))?.by ?? bot.group[0]] : [bot.id];
}
const away = (c) => S.offline && ((c.run?.model ?? c.model) !== "local" || !!c.run?.plan.net); // putting something live needs a connection, whatever the model
function stopReply(c) { clearTimeout(c.run?.timer); clearInterval(c.run?.tick); }
function stopTimers(c) { stopReply(c); for (const x of c.sending) clearTimeout(x.timer); }
// One bot talks at a time. Anything else that must be said follows right after.
function start(c, job, cut) {
  if (c.run) return void c.after.push(job);
  const by = job.by ?? speakers(c, job.text, job.to ?? c.msgs.find((m) => m.id === job.reply)?.by), plan = planFor(c, job);
  const r = (c.run = { by: by[0], rest: by.slice(1), job, plan, model: c.model, at: cut ? plan.steps?.length ?? 0 : 0, text: cut?.cut ?? "", t0: Date.now() - (cut ? cut.secs * 1000 : job.hold ? 42000 : 0) });
  r.tick = setInterval(() => { if (away(c)) return (r.t0 += 1000); const t = c.id === S.sel && $("#live time"); if (t) t.textContent = clock(r); }, 1000);
  const wait = (run, ms) => (r.timer = setTimeout(() => (away(c) ? wait(run, 400) : run()), ms));
  const steps = plan.steps ?? [], each = (1000 + Math.random() * 500) * (job.slow ?? 1);
  const work = () => {
    if (r.at >= steps.length) return stream();
    wait(() => { r.at++; if (c.id === S.sel) renderLog(); work(); }, each);
  };
  // Words arrive in small groups, the way they do from a real model.
  const bits = plan.text.slice(r.text.length).match(/\s*\S+\s*/g) ?? []; let n = 0;
  const stream = () => {
    const first = !r.text;
    r.text += bits.slice(n, (n += 2)).join("");
    if (c.id === S.sel) {
      if (first) { renderLog(); renderList(); } else {
        const stick = held(), box = $("#live .md");
        if (box) { box.innerHTML = md(settle(r.text), plan); (box.lastElementChild?.matches("p,h3") ? box.lastElementChild : null)?.classList.add("caret"); }
        if (stick) toEnd(); jump();
      }
    }
    n < bits.length ? wait(stream, 42) : wait(() => finish(c), 200);
  };
  if (cut) wait(stream, 300); else if (steps.length) work(); else wait(stream, 900);
}
function finish(c) {
  const r = c.run, p = r.plan;
  clearInterval(r.tick); clearTimeout(r.timer);
  c.msgs.push({ id: uid(), kind: "bot", by: r.by, text: p.text, t: Date.now(), secs: Math.max(1, Math.round((Date.now() - r.t0) / 1000)), steps: p.steps, sources: p.sources, files: p.files, posters: p.posters, blue: p.blue, next: p.next, job: r.job });
  c.run = null;
  if (p.ask) askYou(c, { ...p.ask(), by: r.by });
  const bot = botOf(r.by);
  if (c.id !== S.sel || (narrow() && !app.classList.contains("in-chat"))) {
    c.unread = true;
    if (c.notify) toast(c.ask ? `${bot.name} needs your answer` : `${bot.name} replied`, "Open", () => select(c.id));
  } else say(c.ask ? `${bot.name} needs your answer: ${c.ask.title}` : `${bot.name} replied`);
  if (r.rest.length) start(c, { ...r.job, by: r.rest, plan: { text: `I’m here too. ${botOf(r.by).name} has the main part, so I’ll take what’s left.\n\nThis is a sample reply.` } });
  else next(c);
  redraw(c);
}
// A message waits while you are offline or the bot is busy. One that answers a question may go out while the question is open.
const stuck = (c, job) => away(c) || (S.offline && c.ask && c.ask.type !== "question" && YES.test(job.text ?? ""));
function next(c) {
  if (c.run) return;
  if (c.after.length) return start(c, c.after.shift());
  if (!c.ask && c.asks.length) c.ask = c.asks.shift();
  const i = c.ask ? c.queue.findIndex((q) => q.answers) : 0, job = c.queue[i];
  if (!job || stuck(c, job)) return;
  c.queue.splice(i, 1); c.ask ? answer(c, job) : deliver(c, job);
}
// What a bot was doing, so Undo can start it again.
const paused = (c) => c.run && { ...c.run.job, plan: c.run.plan, by: [c.run.by, ...c.run.rest] };
function stopRun(c) {
  const r = c.run; if (!r) return;
  stopReply(c); c.run = null;
  const steps = (r.plan.steps ?? []).slice(0, r.at);
  if (r.text) c.msgs.push({ id: uid(), kind: "bot", by: r.by, text: settle(r.text), t: Date.now(), secs: Math.max(1, Math.round((Date.now() - r.t0) / 1000)), stopped: true, steps: steps.length ? steps : undefined, sources: r.plan.sources, next: ["Continue"], job: r.job, plan: r.plan, cut: r.text });
  else c.msgs.push({ id: uid(), kind: "note", icon: "stop", text: `You stopped ${botOf(r.by).name}`, t: Date.now(), fresh: true });
  say(`Stopped ${botOf(r.by).name}`);
}
// Finishes a stopped reply in place, without a second copy.
function resume(c, m) { c.msgs = c.msgs.filter((x) => x !== m); start(c, { ...m.job, by: [m.by], plan: m.plan }, m); }
function deliver(c, job) {
  hideToast(c.id);
  const half = /^continue[.!]*$/i.test(job.text ?? "") && !job.files?.length && [c.msgs.at(-1)].find((m) => m?.cut);
  if (half) return resume(c, half);
  c.msgs.push({ id: uid(), kind: "user", text: job.text, skill: job.skill, files: job.files, reply: job.reply, t: Date.now(), fresh: true });
  const bot = botOf(c.id); bot.resting = false;
  start(c, job);
}
function send(text, to) {
  if (text != null) endEdit(cur()); // a suggestion is a new message, never the edited one
  const c = cur(), job = text != null ? { text, to } : { text: c.draft.trim(), skill: c.skill, files: [...c.chips], reply: c.reply };
  if (!job.text && !job.skill && !job.files?.length) return;
  if (text == null) { c.draft = ""; c.chips = []; c.skill = null; c.reply = null; input.value = ""; }
  hideSuggest();
  hideToast(true);
  if (c.editing) {
    const at = c.msgs.findIndex((m) => m.id === c.editing); endEdit(c);
    if (at >= 0) {
      undoSend(c); const old = { msgs: c.msgs, ask: c.ask, asks: c.asks, after: c.after }, busy = paused(c);
      stopTimers(c); c.run = c.ask = null; c.after = []; c.asks = []; c.msgs = old.msgs.slice(0, at);
      if (away(c)) c.queue.push(job); else deliver(c, job);
      redraw(c); toEnd();
      return toast("Message replaced", "Undo", () => { stopReply(c); c.run = null; Object.assign(c, old); c.queue = c.queue.filter((q) => q !== job); if (busy) start(c, busy); redraw(c); }, true);
    }
  }
  if (stuck(c, job) || c.run) { job.answers = !!c.ask; c.queue.push(job); say("Your message is waiting"); }
  else if (c.ask) answer(c, job); else deliver(c, job);
  redraw(c); toEnd(true);
}
const YES = /^(yes|yep|yeah|ok|okay|sure|go ahead|do it|send it|send|allow it|allow|looks good|put it live)([,.! ]+(please|go ahead|do it|send it|thanks|thank you|put it live|looks good|allow it))*[,.! ]*$/i;
const NO = /^(no|nope|cancel|stop|not now|don['’]?t( send( it)?| do it| allow( it)?| put it live)?)([,.! ]+(please|thanks|thank you|not now|don['’]?t( send( it)?| do it)?))*[,.! ]*$/i;
/* You answered a question by typing. A clear yes or no does what the button does. */
function answer(c, job) {
  hideToast(c.id);
  const a = c.ask, by = a.by ?? speakers(c, "")[0], yes = a.type !== "question" && YES.test(job.text), no = a.type !== "question" && NO.test(job.text);
  if (yes && a.type === "email" && badTo(a)) return sendMail(c);
  if (yes || no) { c.msgs.push({ id: uid(), kind: "user", text: job.text, files: job.files, skill: job.skill, reply: job.reply, t: Date.now(), fresh: true }); return no ? refuse(c) : a.type === "email" ? sendMail(c) : allow(c); }
  c.ask = null; job.by = [by];
  if (a.type === "email") job.plan = { steps: [["edit", "Changed the draft"]], text: "I changed the draft. Have another look before it goes.", ask: () => ({ ...a, title: "Send this version?", body: a.body.replace(/Could you let me know when we can expect the payment\?/, "I know this time of year is busy. Could you let me know when the payment is on its way?").replace(/^Hi,/, "Hello,") }) };
  else if (a.type === "allow") job.plan = { text: "Nothing is live yet. I still need a yes or a no from you.", ask: () => a };
  else job.plan = { text: `Thanks, I’ll go with “${(job.text || job.files?.map((k) => fileOf(k).name.replace(/[*`]/g, "")).join(", ") || job.skill).slice(0, 80)}”.` };
  deliver(c, job);
}
const badTo = (a) => !/^\S+@\S+\.\S+$/.test(a.to.trim());
function sendMail(c) {
  const a = c.ask;
  if (badTo(a)) { toast("Check the address in To"); return $('[name="to"]', shelf)?.focus(); }
  c.ask = null;
  const note = { id: uid(), kind: "note", icon: "clock", text: `Sending to ${a.to} in 5 seconds`, undo: true, t: Date.now(), fresh: true }; c.msgs.push(note);
  const go = () => {
    if (S.offline) { const text = `Sending to ${a.to} when you’re back online`; if (note.text !== text) { note.text = text; redraw(c); } return void (mine.timer = setTimeout(go, 400)); }
    c.sending = c.sending.filter((x) => x !== mine); c.msgs = c.msgs.filter((m) => m !== note);
    if (c.run) { c.msgs.push({ ...note, icon: "mail", undo: false, text: `Sent to ${a.to}` }); return redraw(c); }
    later(c, `Sent to ${a.to}`, { by: a.by, text: "It’s on its way. I’ll tell you when they answer." }, "mail");
  };
  const mine = { note, a, timer: setTimeout(go, 5000) }; c.sending.push(mine); next(c); redraw(c);
}
// One question is open at a time. An older one waits behind it.
function askYou(c, a) { if (c.ask) c.asks.unshift(c.ask); c.ask = a; }
function undoSend(c, id) { for (const x of c.sending) if (!id || x.note.id === id) { clearTimeout(x.timer); c.sending = c.sending.filter((y) => y !== x); c.msgs = c.msgs.filter((m) => m !== x.note); askYou(c, x.a); } }
function allow(c, always) {
  const a = c.ask; c.ask = null; if (always) c.careful = false;
  later(c, always ? `${botOf(a.by).name} can now do this without asking` : "You allowed this once", { by: a.by, net: true, steps: [["globe", "Put the change live"], ["check", "Checked the live page"]], text: always ? "It’s live, and sign-up works on phones. I won’t ask again in this chat. You can change that under my name at the top." : "It’s live, and sign-up works on phones. You can undo it for 30 days." });
}
function refuse(c) {
  const a = c.ask; c.ask = null; let files;
  if (a.type === "email") { const key = uid(), raw = `To: ${a.to}\nSubject: ${a.subject}\n\n${a.body}`; uploads.set(key, { name: "Email draft.txt", kind: "Draft", size: sizeOf(raw.length), raw }); files = [key]; }
  later(c, a.type === "question" ? "You skipped the question" : a.type === "email" ? "You chose not to send it" : "You didn’t allow this", { by: a.by, files, text: a.type === "question" ? "No problem. I’ll use my best guess and tell you what I picked." : a.type === "email" ? "Okay, I didn’t send it. Here’s the draft, in case you change your mind." : "Okay, nothing went live." }, a.type === "question" ? "check" : "close");
}

/* ---------- small layers: menu, tooltip, toast ---------- */
let popFrom = null;
function showPop(from, html, where = "up", at) {
  const same = popFrom === from && !pop.hidden; hidePop(); if (same && !at) return;
  popFrom = from; pop.innerHTML = html; pop.hidden = false; from?.setAttribute?.("aria-expanded", "true"); hideTip();
  const b = at ? { left: at[0], right: at[0], top: at[1], bottom: at[1] } : from.getBoundingClientRect(), w = pop.offsetWidth, h = pop.offsetHeight;
  let x = where === "up-end" || where === "down-end" ? b.right - w : b.left, y = where.startsWith("up") ? b.top - h - 8 : b.bottom + 6;
  if (y < 8) y = Math.min(b.bottom + 6, innerHeight - h - 8); if (y + h > innerHeight - 8) y = Math.max(8, b.top - h - 8);
  pop.style.left = `${Math.max(8, Math.min(x, innerWidth - w - 8))}px`; pop.style.top = `${y}px`;
  ($("input,[aria-checked=true],.mi:not([disabled]),button", pop))?.focus({ preventScroll: true });
}
function hidePop(back) { if (pop.hidden) return; pop.hidden = true; popFrom?.setAttribute?.("aria-expanded", "false"); if (back) popFrom?.isConnected && popFrom.focus?.(); popFrom = null; }
let popActs = [];
function menu(from, items, where, at) {
  popActs = items.map((i) => i?.run);
  showPop(from, `<div class="menu" role="menu">${items.map((it, i) => (it ? it.html ?? `<button class="mi" role="menuitem" data-mi="${i}" ${it.off ? "disabled" : ""}>${it.av ?? icon(it.icon)}<span class="l">${esc(it.label)}${it.note ? `<small>${esc(it.note)}</small>` : ""}</span>${it.key ? `<kbd>${it.key}</kbd>` : ""}</button>` : "<hr>")).join("")}</div>`, where, at);
}
pop.addEventListener("click", (e) => { const b = e.target.closest("[data-mi]"); if (b) { const run = popActs[b.dataset.mi]; hidePop(true); run?.(); } });
pop.addEventListener("keydown", (e) => {
  if (!["ArrowDown", "ArrowUp", "Home", "End"].includes(e.key)) return;
  const all = $$(".mi:not([disabled]),.levels [aria-checked=true]", pop), i = all.indexOf(document.activeElement); if (!all.length) return;
  e.preventDefault(); all[e.key === "Home" ? 0 : e.key === "End" ? all.length - 1 : (i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length].focus();
});
document.addEventListener("pointerdown", (e) => { if (!pop.hidden && !pop.contains(e.target) && !popFrom?.contains?.(e.target)) hidePop(); if (!suggest.contains(e.target) && e.target !== input) hideSuggest(); });
let tipTimer; const hideTip = () => { clearTimeout(tipTimer); tip.hidden = true; };
function tipFor(el, wait) {
  hideTip(); if (!el?.dataset.tip || el.getAttribute("aria-expanded") === "true") return;
  tipTimer = setTimeout(() => { if (!el.isConnected) return; tip.textContent = el.dataset.tip; tip.hidden = false; const b = el.getBoundingClientRect(), right = S.fold && side.contains(el); tip.style.left = `${right ? b.right + 8 : Math.max(6, Math.min(b.left + b.width / 2 - tip.offsetWidth / 2, innerWidth - tip.offsetWidth - 6))}px`; tip.style.top = `${right ? b.top + b.height / 2 - tip.offsetHeight / 2 : b.top > 44 ? b.top - tip.offsetHeight - 6 : b.bottom + 6}px`; }, wait);
}
if (matchMedia("(hover:hover)").matches) document.addEventListener("pointerover", (e) => tipFor(e.target.closest?.("[data-tip]"), 450));
document.addEventListener("focusin", (e) => { if (e.target.matches?.("[data-tip]:focus-visible")) tipFor(e.target, 300); else hideTip(); });
document.addEventListener("pointerdown", hideTip); document.addEventListener("scroll", hideTip, true);
let toastTimer;
// A stale toast offers an Undo that would throw away whatever you send next, so sending removes it.
function hideToast(stale) { const el = $("#toast"); if (!stale || (stale === true ? el.dataset.stale : el.dataset.stale === stale)) el.classList.remove("on"); }
function toast(text, label, run, stale) {
  const el = $("#toast"), a = app.getBoundingClientRect(), m = narrow() ? a : $("#main").getBoundingClientRect(); clearTimeout(toastTimer); el.dataset.stale = stale ? S.sel : ""; el.style.left = `${m.left - a.left + m.width / 2}px`; el.style.maxWidth = `${m.width - 32}px`;
  el.innerHTML = `<span>${esc(text)}</span>${label ? `<button>${esc(label)}</button>` : ""}`; el.classList.add("on");
  const off = () => el.classList.remove("on"); if (label) $("button", el).onclick = () => { off(); run(); };
  toastTimer = setTimeout(off, label ? 6000 : 2600);
}
async function copy(text, what = "Copied") { try { await navigator.clipboard.writeText(text); toast(what); } catch { const t = document.createElement("textarea"); t.value = text; document.body.append(t); t.select(); const ok = document.execCommand("copy"); t.remove(); toast(ok ? what : "Your browser blocked copying"); } }

/* ---------- what each button in the chat does ---------- */
const later = (c, text, plan, ic = "check") => { c.msgs.push({ id: uid(), kind: "note", icon: ic, text, t: Date.now(), fresh: true }); start(c, { text: "", plan, by: [plan.by ?? speakers(c, "")[0]] }); redraw(c); };
function endEdit(c) { if (!c.editing) return; c.editing = null; Object.assign(c, c.stash); c.stash = null; if (c.id === S.sel) input.value = c.draft; }
const A = {
  copy: (m) => copy((m.text || quoteOf(cur(), m.id)).replace(/\[\[\d+\]\]/g, "")),
  copycode: (_, el) => copy($("code", el.closest(".codebox")).textContent, "Code copied"),
  steps: (m) => { m.open = !m.open; renderLog(false); },
  livesteps: () => { const r = cur().run; r.open = !r.open; renderLog(); },
  reply: (m) => { const c = cur(); endEdit(c); c.reply = m.id; renderShelf(); renderBox(); input.focus(); },
  edit: (m) => { const c = cur(); endEdit(c); c.stash = { draft: c.draft, chips: c.chips, skill: c.skill, reply: c.reply }; c.editing = m.id; c.reply = m.reply ?? null; c.draft = m.text; c.chips = [...(m.files ?? [])]; c.skill = m.skill ?? null; input.value = m.text; renderShelf(); renderBox(); input.focus(); input.setSelectionRange(m.text.length, m.text.length); },
  cancelreply: () => { const c = cur(); if (c.editing) endEdit(c); else c.reply = null; renderShelf(); renderBox(); input.focus(); },
  react: (m, el) => { const all = ["👍", "❤️", "😂", "🎉", "👀"]; popActs = all.map((e) => () => { m.react = m.react === e ? null : e; renderLog(); }); showPop(el, `<div class="menu"><div class="emo" role="group" aria-label="Reactions">${all.map((e, i) => `<button data-mi="${i}" aria-label="React with ${e}">${e}</button>`).join("")}</div></div>`); },
  unreact: (m) => { m.react = null; renderLog(); },
  again: (m) => { const c = cur(); if (away(c)) return toast("You’re offline. Try again when you’re back."); if (c.run) return toast("Wait for the reply, or stop it first"); undoSend(c); const i = c.msgs.indexOf(m), old = c.msgs, ask = c.ask; const before = [...old.slice(0, i)].reverse().find((x) => x.kind === "user"); c.msgs = old.slice(0, i); c.ask = null; start(c, m.job ?? { text: before?.text ?? "", by: [m.by ?? speakers(c, "")[0]], plan: { steps: m.steps, text: m.text, sources: m.sources, files: m.files, posters: m.posters, next: m.next, ask: ask ? () => ask : undefined } }); redraw(c); toast("Trying again", "Undo", () => { stopReply(c); c.run = null; c.msgs = old; c.ask = ask; redraw(c); }, true); },
  resend: (m) => { const c = cur(), job = { text: m.text, files: m.files, skill: m.skill, reply: m.reply }; c.msgs.splice(c.msgs.indexOf(m), 1); if (away(c) || c.run) c.queue.push(job); else deliver(c, job); redraw(c); toEnd(); },
  more: (m, el) => { const c = cur(); menu(el, [
    m.kind === "bot" && { icon: speaking === m.id ? "stop" : "speaker", label: speaking === m.id ? "Stop reading" : "Read aloud", run: () => speak(m) },
    m.kind === "user" && { icon: "reply", label: "Reply to this", run: () => A.reply(m) },
    shownBots().length > 1 && { icon: "person", label: "Send to another bot", run: () => passOn(m, el) },
    { icon: "trash", label: "Delete message", run: () => { const i = c.msgs.indexOf(m), before = c.msgs[i - 1]; c.msgs = c.msgs.filter((x) => x !== m); redraw(c); toast("Message deleted", "Undo", () => { c.msgs.splice(before ? c.msgs.indexOf(before) + 1 : 0, 0, m); redraw(c); }); } },
  ].filter(Boolean), "up"); },
  next: (m, el) => { const c = cur(); if (!m?.cut) return send(el.textContent, m?.by); resume(c, m); redraw(c); toEnd(true); },
  source: (m, el) => { const plan = m ?? cur().run?.plan, n = +el.dataset.n; showPop(el, `<div class="menu card" role="dialog" aria-label="Sources" tabindex="-1">${plan.sources.map((s, i) => `<div class="s${i === n ? " on" : ""}"><b>${esc(s.title)}</b><small>${esc(s.site)}</small><p>${esc(s.text)}</p></div>`).join("")}</div>`, "down"); },
  file: (_, el) => openPanel(`file:${el.dataset.file}`),
  poster: (m, el) => viewPoster(+el.dataset.n, m.blue),
  sendmail: () => { sendMail(cur()); if (!cur().ask) { input.focus(); toEnd(true); } },
  undosend: (_, el) => { undoSend(cur(), el.closest("[data-id]").dataset.id); redraw(cur()); toEnd(); },
  allow: () => { allow(cur()); input.focus(); toEnd(true); },
  always: () => { allow(cur(), true); input.focus(); toEnd(true); },
  refuse: () => { refuse(cur()); input.focus(); toEnd(true); },
  option: (_, el) => { const c = cur(), a = c.ask; c.ask = null; deliver(c, { text: el.textContent, by: [a.by ?? speakers(c, "")[0]], plan: { steps: [["calendar", "Checked the calendar"]], text: a.people ? `Good, **${el.textContent.split(",")[0]} people** it is. Quill and I will finish the invitation.` : `Good. I’ll plan around **${el.textContent.replace(/^./, (x) => x.toLowerCase())}** and move the rest out of the way.` } }); redraw(c); input.focus(); toEnd(true); },
  sendnow: (_, el) => { const c = cur(); if (stuck(c, c.queue[el.dataset.i])) return; const [job] = c.queue.splice(el.dataset.i, 1); stopRun(c); c.ask ? answer(c, job) : deliver(c, job); redraw(c); toEnd(true); },
  editqueue: (_, el) => { const c = cur(); endEdit(c); const [job] = c.queue.splice(el.dataset.i, 1); c.draft = [job.text, c.draft].filter(Boolean).join("\n"); c.chips = [...new Set([...(job.files ?? []), ...c.chips])]; c.skill = job.skill ?? c.skill; c.reply = job.reply ?? c.reply; input.value = c.draft; renderShelf(); renderBox(); input.focus(); },
  dropqueue: (_, el) => { const c = cur(), i = +el.dataset.i, [job] = c.queue.splice(i, 1); renderShelf(); input.focus(); toast("Message removed", "Undo", () => { c.queue.splice(i, 0, job); if (c.id === S.sel) renderShelf(); if (!c.run) { next(c); redraw(c); } }); },
  unchip: (_, el) => { cur().chips.splice(el.dataset.i, 1); renderBox(); input.focus(); },
  unskill: () => { cur().skill = null; renderBox(); input.focus(); },
};
$("#main").addEventListener("click", (e) => {
  const el = e.target.closest("[data-act]"); if (!el || !A[el.dataset.act]) return;
  const id = el.closest(".m")?.dataset.id; A[el.dataset.act](cur().msgs.find((m) => m.id === id), el);
});
// When the button you pressed is gone, typing goes on in the message box. A phone keeps its keyboard closed.
document.addEventListener("click", (e) => { if (e.target.closest?.("button")) setTimeout(() => { const at = document.activeElement; if ((at === document.body || at?.closest?.("#toast")) && !narrow() && matchMedia("(hover:hover)").matches) input.focus({ preventScroll: true }); }); });
function fitMail() {
  const mail = $(".mail", shelf); if (!mail) return;
  const stick = held(), top = mail.scrollTop;
  for (const t of $$("textarea", mail)) { t.style.height = "auto"; t.style.height = `${t.scrollHeight}px`; }
  mail.scrollTop = top; moreBelow(mail); if (stick) toEnd();
}
const moreBelow = (t) => t.classList.toggle("more", t.scrollHeight - t.scrollTop - t.clientHeight > 4);
shelf.addEventListener("input", (e) => { const a = cur().ask; if (a && e.target.name) { a[e.target.name] = e.target.name === "subject" ? e.target.value.replace(/\n/g, " ") : e.target.value; fitMail(); edge(); } });
shelf.addEventListener("scroll", (e) => { if (e.target.matches?.(".mail")) moreBelow(e.target); }, true);
shelf.addEventListener("keydown", (e) => { if (e.target.name === "subject" && e.key === "Enter") e.preventDefault(); });
function passOn(m, el) { menu($(`[data-id="${m.id}"] [data-act=more]`, log) ?? el, shownBots().filter((b) => b.id !== S.sel).map((b) => ({ av: avatar(b), label: b.name, run: () => { const c = chatOf(b.id); c.draft = `${c.draft ? `${c.draft}\n\n` : ""}${(m.text ?? "").replace(/\[\[\d+\]\]/g, "")}`.trim(); c.chips = [...new Set([...c.chips, ...(m.files ?? [])])]; select(b.id); toast(`Added to your message to ${b.name}`); } })), "up"); }
let speaking = null;
function speak(m) {
  if (!window.speechSynthesis) return toast("Your browser can’t read aloud");
  speechSynthesis.cancel(); if (speaking === m.id) return (speaking = null);
  const u = new SpeechSynthesisUtterance(m.text.replace(/```[\s\S]*?```/g, " Code. ").replace(/\[\[\d+\]\]|[*#`|>-]/g, " ")); u.onend = u.onerror = () => { if (speaking === m.id) speaking = null; };
  speaking = m.id; speechSynthesis.speak(u); toast("Reading aloud", "Stop", () => { speechSynthesis.cancel(); speaking = null; });
}

/* ---------- typing ---------- */
input.addEventListener("input", () => { const c = cur(); c.draft = input.value; renderBox(); lookUp(); });
let options = [], on = 0, token = null;
function lookUp() {
  const before = input.value.slice(0, input.selectionStart), m = before.match(/(^|\s)([@/])([\w-]*)$/);
  if (!m) return hideSuggest();
  const q = m[3].toLowerCase(); token = { from: before.length - m[3].length - 1, to: before.length };
  options = m[2] === "@" ? shownBots().filter((b) => !b.group && b.id !== S.sel && b.name.toLowerCase().startsWith(q)).map((b) => ({ av: avatar(b), label: b.name, note: b.role, insert: `@${b.name} ` })) : SKILLS.filter((s) => s.name.toLowerCase().includes(q)).map((s) => ({ av: icon("star"), label: s.name, note: s.note, skill: s.name }));
  on = 0; if (!options.length) return hideSuggest(); drawSuggest();
}
function drawSuggest() {
  suggest.innerHTML = options.map((o, i) => `<div class="mi${i === on ? " on" : ""}" role="option" id="opt${i}" aria-selected="${i === on}" data-i="${i}">${o.av}<span class="l">${esc(o.label)}<small>${esc(o.note)}</small></span></div>`).join("");
  suggest.hidden = false; input.setAttribute("aria-expanded", "true"); input.setAttribute("aria-activedescendant", `opt${on}`); $(".on", suggest)?.scrollIntoView({ block: "nearest" });
}
function hideSuggest() { suggest.hidden = true; input.setAttribute("aria-expanded", "false"); input.removeAttribute("aria-activedescendant"); }
function choose(i) {
  const o = options[i], c = cur(), v = input.value, put = o.insert ?? "";
  input.value = v.slice(0, token.from) + put + v.slice(token.to); if (o.skill) c.skill = o.skill;
  c.draft = input.value; input.focus(); input.setSelectionRange(token.from + put.length, token.from + put.length); hideSuggest(); renderBox();
}
suggest.addEventListener("pointerdown", (e) => { const b = e.target.closest("[data-i]"); if (b) { e.preventDefault(); choose(+b.dataset.i); } });
input.addEventListener("keydown", (e) => {
  const c = cur(); if (e.isComposing) return;
  if (!suggest.hidden) {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { e.preventDefault(); on = (on + (e.key === "ArrowDown" ? 1 : -1) + options.length) % options.length; return drawSuggest(); }
    if (e.key === "Enter" || e.key === "Tab") { e.preventDefault(); return choose(on); }
    if (e.key === "Escape") { e.stopPropagation(); return hideSuggest(); }
  }
  if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); return send(); }
  if (e.key === "ArrowUp" && !e.altKey && !input.value) { const m = [...c.msgs].reverse().find((x) => x.kind === "user"); if (m) { e.preventDefault(); A.edit(m); } }
  if (e.key === "Backspace" && !input.value) { if (c.chips.length) c.chips.pop(); else c.skill = null; renderBox(); }
});
composer.addEventListener("submit", (e) => { e.preventDefault(); });
$("#go").addEventListener("click", () => { const c = cur(); if (c.run && !hasText(c)) { stopRun(c); next(c); redraw(c); input.focus(); } else { send(); input.focus(); } });
$("#box").addEventListener("pointerdown", (e) => { if (e.target.id === "box" || e.target.id === "tools" || e.target.className === "grow") { e.preventDefault(); input.focus(); } });

/* ---------- files ---------- */
const sizeOf = (n) => (n < 1024 ? `${n} B` : n < 1048576 ? `${Math.round(n / 1024)} KB` : `${(n / 1048576).toFixed(1)} MB`);
function addFiles(files) {
  const c = cur();
  for (const f of files) {
    if (f.size > 25 * 1048576) { toast(`${f.name} is larger than 25 MB`); continue; }
    const key = uid(), item = { name: f.name || "Pasted image.png", kind: f.type.startsWith("image/") ? "Image" : /pdf/.test(f.type) ? "PDF" : "File", size: sizeOf(f.size) }; uploads.set(key, item); c.chips.push(key);
    if (item.kind === "Image" || /^text|json|csv/.test(f.type)) { const r = new FileReader(); r.onload = () => { if (item.kind === "Image") item.img = r.result; else item.raw = r.result.slice(0, 20000); if (c.id === S.sel) renderBox(); }; item.kind === "Image" ? r.readAsDataURL(f) : r.readAsText(f); }
  }
  renderBox(); input.focus();
}
$("#file").addEventListener("change", (e) => { addFiles(e.target.files); e.target.value = ""; });
input.addEventListener("paste", (e) => {
  const files = [...e.clipboardData.files], text = e.clipboardData.getData("text");
  if (files.length) { e.preventDefault(); return addFiles(files); }
  if (text.length > 1500) { e.preventDefault(); addFiles([new File([text], "Pasted text.txt", { type: "text/plain" })]); toast("Long text added as a file"); }
});
let depth = 0; const main = $("#main"), hasFiles = (e) => [...(e.dataTransfer?.types ?? [])].includes("Files");
main.addEventListener("dragenter", (e) => { if (hasFiles(e)) { depth++; $("#drop").hidden = false; } });
main.addEventListener("dragleave", (e) => { if (hasFiles(e) && --depth <= 0) { depth = 0; $("#drop").hidden = true; } });
addEventListener("dragover", (e) => e.preventDefault());
addEventListener("drop", (e) => { e.preventDefault(); depth = 0; $("#drop").hidden = true; if (main.contains(e.target) && e.dataTransfer.files.length) addFiles(e.dataTransfer.files); });
$("#plus").addEventListener("click", (e) => menu(e.currentTarget, [
  { icon: "paperclip", label: "Add files or photos", run: () => $("#file").click() },
  { icon: "page", label: "Add “Launch brief.md”", note: "From your files", run: () => { const c = cur(); if (!c.chips.includes("brief")) c.chips.push("brief"); renderBox(); input.focus(); } },
  null,
  { icon: "star", label: "Use a skill", key: "/", run: () => type("/") },
  { icon: "person", label: "Bring in another bot", key: "@", run: () => type("@") },
]));
function type(ch) { const v = input.value; input.value = `${v}${v && !/\s$/.test(v) ? " " : ""}${ch}`; cur().draft = input.value; input.focus(); input.setSelectionRange(input.value.length, input.value.length); renderBox(); lookUp(); }

/* ---------- model ---------- */
const stars = new Set(["opus"]);
function modelPop(q = "") {
  const c = cur(), m = MODELS.find((x) => x.id === c.model), hits = MODELS.filter((x) => `${x.name} ${x.by}`.toLowerCase().includes(q.toLowerCase())).sort((a, b) => stars.has(b.id) - stars.has(a.id));
  return `${hits.map((x) => `<div class="mrow"><button class="mi" data-model="${x.id}" role="radio" aria-checked="${x.id === c.model}"><span class="l">${esc(x.name)}<small>${esc(x.note)}</small></span>${x.id === c.model ? icon("check") : ""}</button><button class="ib sm" data-star="${x.id}" aria-pressed="${stars.has(x.id)}" aria-label="Keep ${esc(x.name)} at the top" data-tip="Keep at the top">${icon("pin")}</button></div>`).join("") || '<p class="lab">No model with that name</p>'}${m.levels === false ? "" : `<div class="lab" id="lv">Effort</div><div class="levels" role="radiogroup" aria-labelledby="lv">${["Low", "Medium", "High"].map((l) => `<button role="radio" aria-checked="${c.level === l}" tabindex="${c.level === l ? 0 : -1}" data-level="${l}">${l}</button>`).join("")}</div>`}`;
}
$("#model").addEventListener("click", (e) => showPop(e.currentTarget, `<div class="menu models" role="dialog" aria-label="Choose a model"><input id="model-find" placeholder="Find a model" aria-label="Find a model"><div id="model-list">${modelPop()}</div></div>`, "up-end"));
const drawModels = (focus) => { $("#model-list").innerHTML = modelPop($("#model-find").value); $(focus)?.focus(); renderBox(); };
pop.addEventListener("input", (e) => { if (e.target.id === "model-find") drawModels(); });
pop.addEventListener("click", (e) => {
  const c = cur(), d = e.target.closest("[data-model],[data-star],[data-level]")?.dataset; if (!d) return;
  if (d.model) { c.model = d.model; renderBox(); hidePop(true); next(c); redraw(c); if (c.run) toast("The new model starts with your next message"); }
  if (d.star) { stars.has(d.star) ? stars.delete(d.star) : stars.add(d.star); drawModels(`[data-star="${d.star}"]`); }
  if (d.level) { c.level = d.level; drawModels(`[data-level="${d.level}"]`); }
});
pop.addEventListener("keydown", (e) => { const l = e.target.dataset.level; if (l && /Arrow(Left|Right)/.test(e.key)) { const all = ["Low", "Medium", "High"], n = (all.indexOf(l) + (e.key === "ArrowRight" ? 1 : 2)) % 3; cur().level = all[n]; drawModels(`[data-level="${all[n]}"]`); } });

/* ---------- dictation (sample text: the mock-up never listens) ---------- */
let dictation = null;
$(".wave").innerHTML = Array.from({ length: 70 }, (_, i) => `<i style="--h:${(0.25 + 0.7 * Math.abs(Math.sin(i * 1.7) * Math.cos(i * 0.6))).toFixed(2)};--d:${-((i * 137) % 900)}ms"></i>`).join("");
function startDictation() { if (dictation) return endDictation(true); const t0 = Date.now(); $("#tools").hidden = input.hidden = true; $("#dictate").hidden = false; $("#dictate-time").textContent = "0:00"; dictation = setInterval(() => { const s = Math.floor((Date.now() - t0) / 1000); $("#dictate-time").textContent = `${Math.floor(s / 60)}:${String(s % 60).padStart(2, "0")}`; }, 250); $("#dictate-yes").focus(); say("Dictating"); edge(); }
function endDictation(use) { clearInterval(dictation); dictation = null; $("#tools").hidden = input.hidden = false; $("#dictate").hidden = true; if (use) { const c = cur(); c.draft = input.value = `${c.draft}${c.draft && !/\s$/.test(c.draft) ? " " : ""}${DICTATION}`; toast("Sample text. The mock-up doesn’t use your microphone."); } renderBox(); input.focus(); }
$("#mic").onclick = startDictation; $("#dictate-no").onclick = () => endDictation(false); $("#dictate-yes").onclick = () => endDictation(true);

/* ---------- find in chat ---------- */
function openFind() { S.find = { q: "", at: 0 }; $("#find").hidden = false; $("#find-input").value = ""; $("#find-count").textContent = ""; $("#find-input").focus(); }
function closeFind(back) { if (!S.find) return; S.find = null; $("#find").hidden = true; unmark(); if (back) $("#find-open").focus(); }
function unmark() { $$("mark", log).forEach((m) => { const p = m.parentNode; m.replaceWith(...m.childNodes); p.normalize(); }); }
function markFound(go = true) {
  unmark(); const q = S.find.q.toLowerCase(), hits = [];
  // Each block is searched as one run of text, so a match may cross bold, links and code.
  if (q) for (const box of $$(".md :is(p,li,td,th,h1,h2,h3,blockquote,pre),.bubble", log)) {
    const w = document.createTreeWalker(box, NodeFilter.SHOW_TEXT, (n) => (n.parentElement.closest(".src,.codebox header") ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT)), nodes = [];
    while (w.nextNode()) nodes.push(w.currentNode);
    const text = nodes.map((n) => n.data).join("").toLowerCase(), found = [];
    for (let at = -1; (at = text.indexOf(q, at + 1)) >= 0; at += q.length - 1) found.push([at, at + q.length]);
    let end = text.length;
    for (const n of nodes.reverse()) {
      const from = end - n.length; end = from;
      for (const f of [...found].reverse()) {
        const x = Math.max(f[0], from) - from, y = Math.min(f[1], from + n.length) - from; if (x >= y || x < 0) continue;
        const mid = n.splitText(x); mid.splitText(y - x); const m = document.createElement("mark"); mid.replaceWith(m); m.append(mid); (f.marks ??= []).unshift(m);
      }
    }
    hits.push(...found.map((f) => f.marks));
  }
  S.find.n = hits.length; S.find.at = hits.length ? (S.find.at + hits.length) % hits.length : 0;
  $("#find-count").textContent = q ? (hits.length ? `${S.find.at + 1} of ${hits.length}` : "No matches") : ""; $("#find-up").disabled = $("#find-down").disabled = hits.length < 2;
  const on = hits[S.find.at]; on?.forEach((m) => m.classList.add("on")); if (go) on?.[0].scrollIntoView({ block: "center", behavior: still() ? "instant" : "smooth" });
}
const stepFind = (d) => { S.find.at += d; markFound(); };
$("#find-open").onclick = () => (S.find ? closeFind(true) : openFind()); $("#find-close").onclick = () => closeFind(true); $("#find-up").onclick = () => stepFind(-1); $("#find-down").onclick = () => stepFind(1);
$("#find-input").oninput = (e) => { S.find.q = e.target.value; S.find.at = 0; markFound(); };
$("#find-input").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); stepFind(e.shiftKey ? -1 : 1); } };

/* ---------- side panel: about the bot, files, one file ---------- */
let panelFrom = null;
function openPanel(what) { panelFrom = document.activeElement; S.panel = S.panel === what ? null : what; renderPanel(); if (S.panel) $("#panel-close")?.focus({ preventScroll: true }); }
function closePanel() { S.panel = null; renderPanel(); (panelFrom?.isConnected ? panelFrom : input).focus({ preventScroll: true }); }
const filesOf = (c) => [...new Set(c.msgs.flatMap((m) => m.files ?? []))].reverse();
let panelFiles = "";
function renderPanel() {
  panel.hidden = !S.panel; if (!S.panel) return;
  const c = cur(), bot = botOf(c.id), key = S.panel.startsWith("file:") && S.panel.slice(5), files = filesOf(c), head = (title, back, extra = "") => `<header>${back ? `<button class="ib" data-p="files" aria-label="All files">${icon("chevronLeft")}</button>` : ""}<h2>${esc(title)}</h2>${extra}<button class="ib" id="panel-close" data-p="close" aria-label="Close">${icon("close")}</button></header>`;
  panelFiles = files.join();
  const fileList = files.map((k) => fileCard(fileOf(k), k)).join("") || `<p class="note" style="margin-top:0">Files that you and ${esc(bot.name)} share show up here.</p>`;
  panel.setAttribute("aria-label", key ? "File" : S.panel === "files" ? "Files" : `About ${bot.name}`);
  if (key) { const f = fileOf(key); panel.innerHTML = head(f.name, true, `<button class="ib" data-p="copyfile" aria-label="Copy the text" data-tip="Copy text">${icon("copy")}</button><button class="ib" data-p="usefile" aria-label="Ask for a change" data-tip="Ask for a change">${icon("edit")}</button>`) + `<div class="in">${f.img ? `<img class="full" src="${f.img}" alt="${esc(f.name)}">` : f.md ? `<div class="md">${md(f.md)}</div>` : f.raw ? `<div class="md"><p style="white-space:pre-wrap">${esc(f.raw)}</p></div>` : '<p class="note">The mock-up can’t show this kind of file.</p>'}</div>`; return; }
  if (S.panel === "files") { panel.innerHTML = head("Files") + `<div class="in">${fileList}</div>`; return; }
  const tog = (k, label, v) => `<button class="tog" role="switch" aria-checked="${v}" data-p="tog" data-k="${k}"><span>${label}</span><i></i></button>`;
  panel.innerHTML = head("About") + `<div class="in"><div class="who2">${avatar(bot, moodOf(bot, c))}<b>${esc(bot.name)}</b><p>${esc(bot.role)}</p></div><p style="margin:16px 0 8px">${esc(bot.about)}</p>${bot.group ? `<h3>In this chat</h3>${bot.group.map((id) => `<button class="mi" data-p="go" data-id="${id}" style="margin-left:-11px;width:calc(100% + 22px)">${avatar(botOf(id))}<span class="l">${esc(botOf(id).name)}<small>${esc(botOf(id).role)}</small></span></button>`).join("")}` : ""}<h3>Settings for this chat</h3>${tog("notify", "Tell me when it replies", c.notify)}${tog("careful", "Ask me before it sends or publishes", c.careful)}<h3>Files</h3>${fileList}<h3>More</h3><div class="btns" style="margin:0"><button class="pill" data-p="rename">Rename</button><button class="pill" data-p="clear">Clear this chat</button></div></div>`;
}
panel.addEventListener("click", (e) => {
  const f = e.target.closest("[data-act=file]"); if (f) { S.panel = `file:${f.dataset.file}`; renderPanel(); return $("#panel-close").focus(); }
  const b = e.target.closest("[data-p]"), c = cur(); if (!b) return;
  const key = S.panel.slice(5);
  ({ close: closePanel, files: () => { S.panel = "files"; renderPanel(); $("#panel-close").focus(); }, go: () => select(b.dataset.id), rename: () => nameDialog(botOf(c.id)), clear: () => clearChat(c),
    tog: () => { const k = b.dataset.k; c[k] = !c[k]; b.setAttribute("aria-checked", c[k]); },
    copyfile: () => { const x = fileOf(key); copy(x.md ?? x.raw ?? x.name); }, usefile: () => { if (!c.chips.includes(key)) c.chips.push(key); if (narrow()) S.panel = null; renderPanel(); renderBox(); input.focus(); } })[b.dataset.p]?.();
});
$("#identity").onclick = () => openPanel("about"); $("#files-open").onclick = () => openPanel("files");
function clearChat(c) { undoSend(c); endEdit(c); const old = { msgs: c.msgs, ask: c.ask, asks: c.asks, queue: c.queue, after: c.after, reply: c.reply }, busy = paused(c); stopReply(c); c.reply = null; c.run = c.ask = null; c.msgs = []; c.queue = []; c.after = []; c.asks = []; S.panel = null; renderPanel(); redraw(c); toast("Chat cleared", "Undo", () => { stopReply(c); c.run = null; Object.assign(c, old); if (busy) start(c, busy); redraw(c); }, true); }

/* ---------- dialogs ---------- */
function openDialog(html, cls = "") { dialog.className = cls; dialog.innerHTML = html; dialog.showModal(); }
dialog.addEventListener("click", (e) => { if (e.target === dialog || e.target.closest("[data-x]")) dialog.close(); });
function viewPoster(n, blue) {
  const draw = () => { openDialogBody(`<div class="poster">${poster(n, blue?.includes(n))}</div><div class="btns"><button class="ib" id="pv" aria-label="Previous poster">${icon("chevronLeft")}</button><span style="font-size:14px">${n + 1} of 3</span><button class="ib" id="nx" aria-label="Next poster">${icon("chevronRight")}</button><span class="grow"></span><button class="pill" id="use">Ask for a change</button><button class="pill main" data-x>Close</button></div>`); $("#pv").onclick = () => { n = (n + 2) % 3; draw(); $("#pv").focus(); }; $("#nx").onclick = () => { n = (n + 1) % 3; draw(); $("#nx").focus(); }; $("#use").onclick = () => { dialog.close(); const c = cur(); c.draft = input.value = `${c.draft.trim() ? `${c.draft.trimEnd()}\n` : ""}In poster ${n + 1}, `; renderBox(); input.focus(); }; };
  const openDialogBody = (h) => { if (dialog.open) dialog.innerHTML = h; else openDialog(h, "view"); }; draw();
  dialog.onkeydown = (e) => { if (e.key === "ArrowRight") $("#nx")?.click(); if (e.key === "ArrowLeft") $("#pv")?.click(); };
}
function nameDialog(bot) { openDialog(`<form method="dialog"><h2>Rename ${esc(bot.name)}</h2><input class="f" id="nm" aria-label="Name" maxlength="24" required value="${esc(bot.name)}"><div class="btns"><button type="button" class="pill" data-x>Cancel</button><button class="pill main">Save</button></div></form>`); $("#nm").select(); named((name) => { bot.name = name; renderList(); renderChat(); }); }
// A name of only spaces is no name.
const named = (run) => { $('form', dialog).onsubmit = (e) => { const name = $('#nm').value.trim(); if (!name) { e.preventDefault(); $('#nm').value = ''; return $('#nm').reportValidity(); } run(name); }; };
function newBot() {
  let shape = "nova", tone = TONES[6];
  openDialog(`<form method="dialog"><h2>New bot</h2><input class="f" id="nm" placeholder="Name" aria-label="Name" maxlength="24" required><div class="pick" id="shapes" role="group" aria-label="Look"></div><input class="f" id="job" placeholder="What should it help with?" aria-label="What should it help with?" maxlength="120"><div class="btns"><button type="button" class="pill" data-x>Cancel</button><button class="pill main">Add bot</button></div></form>`);
  const draw = () => ($("#shapes").innerHTML = ["nova", "pebble", "kite", "crest", "drop", "gem", "clover", "petal"].map((s, i) => `<button type="button" data-s="${s}" data-t="${TONES[(i + 6) % 9]}" aria-label="${s}" aria-pressed="${s === shape}">${avatar({ id: s, shape: s, tone: TONES[(i + 6) % 9] }, "idle", 38)}</button>`).join("")); draw();
  $("#shapes").onclick = (e) => { const b = e.target.closest("[data-s]"); if (b) { shape = b.dataset.s; tone = b.dataset.t; draw(); $(`[data-s=${shape}]`).focus(); } };
  named((name) => { const bot = { id: uid(), name, shape, tone, role: "Your bot", about: $("#job").value.trim() || "Ready for its first message." }; bots.push(bot); chats.set(bot.id, newChat(bot)); select(bot.id); });
}
function newGroup() {
  const picked = new Set(); openDialog(`<form method="dialog"><h2>New group</h2><input class="f" id="nm" placeholder="Name" aria-label="Name" maxlength="24" required><div class="pick" role="group" aria-label="Bots" style="max-height:290px;overflow:auto;gap:2px">${shownBots().filter((b) => !b.group).map((b) => `<button type="button" class="mi" data-b="${b.id}" aria-pressed="false">${avatar(b)}<span class="l">${esc(b.name)}<small>${esc(b.role)}</small></span></button>`).join("")}</div><div class="btns"><button type="button" class="pill" data-x>Cancel</button><button class="pill main" id="mk" disabled>Choose two or more</button></div></form>`);
  dialog.querySelector(".pick").onclick = (e) => { const b = e.target.closest("[data-b]"); if (!b) return; const id = b.dataset.b; picked.has(id) ? picked.delete(id) : picked.add(id); b.setAttribute("aria-pressed", picked.has(id)); $("#mk").disabled = picked.size < 2; $("#mk").textContent = picked.size < 2 ? "Choose two or more" : "Make group"; };
  named((name) => { const bot = { id: uid(), name, group: [...picked], role: "Group chat", about: [...picked].map((id) => botOf(id).name).join(", ") }; bots.push(bot); chats.set(bot.id, newChat(bot)); select(bot.id); });
}
const KEYS = [["Send", "Enter"], ["New line", "Shift Enter"], ["Edit your last message", "↑"], ["Stop the bot", "Esc"], ["Search bots and chats", "Ctrl K"], ["Find in this chat", "Ctrl F"], ["Collapse the sidebar", "Ctrl B"], ["Dictate", "Ctrl D"], ["Next or previous chat", "Alt ↓ ↑"]];
const keysDialog = () => openDialog(`<h2>Keyboard shortcuts</h2><div class="md"><table style="width:100%"><tbody>${KEYS.map(([a, b]) => `<tr><td>${a}</td><td class="r">${b}</td></tr>`).join("")}</tbody></table></div><div class="btns"><button class="pill main" data-x>Close</button></div>`);

/* ---------- sidebar controls ---------- */
list.addEventListener("click", (e) => { const r = e.target.closest(".row"); if (!r) return; const q = S.search?.trim(); select(r.dataset.id); if (q && $(".hit", r)) { closeSearch(); openFind(); $("#find-input").value = S.find.q = q; markFound(); } else if (S.search != null) closeSearch(); });
list.addEventListener("keydown", (e) => { if (!/^Arrow(Up|Down)$/.test(e.key) || e.altKey) return; e.preventDefault(); const all = $$(".row", list), i = all.indexOf(document.activeElement); all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length]?.focus(); });
list.addEventListener("scroll", () => { peek(); cut(); });
list.addEventListener("contextmenu", (e) => {
  const r = e.target.closest(".row"); if (!r) return; e.preventDefault(); const b = botOf(r.dataset.id), c = chatOf(b.id);
  menu(r, [{ icon: "pin", label: b.top ? "Unpin" : "Pin to the top", run: () => { b.top = !b.top; bots.sort((x, y) => !!y.top - !!x.top); renderList(); } }, { icon: "bell", label: c.unread ? "Mark as read" : "Mark as unread", run: () => { c.unread = !c.unread; renderList(); } }, { icon: "edit", label: "Rename", run: () => nameDialog(b) }, null, { icon: "trash", label: "Clear this chat", run: () => clearChat(c) }, { icon: "eyeOff", label: "Hide from the list", off: shownBots().length < 2, run: () => { b.hidden = true; if (S.sel === b.id) select(shownBots()[0].id, true); else renderList(); toast(`${b.name} is hidden`, "Undo", () => { b.hidden = false; renderList(); }); } }], "down", [e.clientX || r.getBoundingClientRect().left + 60, e.clientY || r.getBoundingClientRect().bottom]);
});
function openSearch() { if (S.fold) setFold(false); if (narrow()) app.classList.remove("in-chat"); S.search = ""; $("#search-box").hidden = false; $("#search-open").hidden = $("#fold").hidden = true; $("#search").value = ""; $("#search").focus(); }
function closeSearch(back) { S.search = null; $("#search-box").hidden = true; $("#search-open").hidden = $("#fold").hidden = false; renderList(); if (back) $("#search-open").focus(); }
$("#search-open").onclick = openSearch; $("#search-close").onclick = () => closeSearch(true);
$("#search").oninput = (e) => { S.search = e.target.value; renderList(); };
$("#search").onkeydown = (e) => { if (e.key === "Enter") { e.preventDefault(); $(".row", list)?.click(); } if (e.key === "ArrowDown") { e.preventDefault(); $(".row", list)?.focus(); } };
function setFold(v) { S.fold = v; app.classList.toggle("fold", v); $("#fold").setAttribute("aria-label", v ? "Open sidebar" : "Collapse sidebar"); $("#fold").dataset.tip = `${v ? "Open" : "Collapse"} sidebar  Ctrl B`; renderList(); }
$("#fold").onclick = () => setFold(!S.fold);
$("#back").onclick = () => { app.classList.remove("in-chat"); renderList(); $(".row[aria-current]", list)?.focus(); };
$("#new").onclick = (e) => menu(e.currentTarget, [{ icon: "bot", label: "New bot", run: newBot }, { icon: "people", label: "New group", run: newGroup }]);
$("#account").onclick = (e) => menu(e.currentTarget, [!$("#update-badge") ? { icon: "check", label: "Skydocked is up to date", off: true } : { icon: "update", label: "Update Skydocked", note: "Ready to install", run: () => { $("#update-badge").remove(); toast("Skydocked is up to date"); } }, { icon: root.dataset.theme === "dark" ? "sun" : "moon", label: root.dataset.theme === "dark" ? "Use light colors" : "Use dark colors", run: () => { root.dataset.theme = root.dataset.theme === "dark" ? "light" : "dark"; controls(); } }, { icon: "keyboard", label: "Keyboard shortcuts", run: keysDialog }]);

/* ---------- mock-up controls ---------- */
const SETS = [
  ["bots", "Bots", [[1, "1"], [7, "7"], [30, "30"]]], ["day", "Day", [["quiet", "Quiet"], ["normal", "Normal"], ["busy", "Busy"]]],
  ["size", "Size", [["desktop", "Full"], ["phone", "Phone"]]], ["theme", "", [["light", "Light"], ["dark", "Dark"]]], ["tint", "", [["stone", "Stone"], ["dusk", "Dusk"]]], ["motion", "", [["full", "Motion"], ["reduced", "No motion"]]], ["offline", "", [[false, "Online"], [true, "Offline"]]],
];
const valueOf = (k) => (k in S ? S[k] : root.dataset[k]);
function controls() { $("#controls").innerHTML = `<b>Mock-up</b><button id="try" aria-haspopup="menu">Things to try</button>${SETS.map(([k, label, opts]) => `<span class="set" role="group" aria-label="${label || k}">${label ? `<span>${label}</span>` : ""}${opts.map(([v, t], i) => `<button data-set="${k}" data-i="${i}" aria-pressed="${String(valueOf(k)) === String(v)}">${t}</button>`).join("")}</span>`).join("")}`; }
// Each example first puts its chat back to the state it describes.
const goTo = (id, ready, run) => () => {
  if (S.offline) { S.offline = false; for (const c of chats.values()) next(c); }
  if (!chatOf(id) || (ready && !ready(chatOf(id)))) { if (!chatOf(id) || S.day === "quiet") { S.day = "normal"; S.bots = 7; begin(); } else { stopTimers(chatOf(id)); seed(id); } }
  controls(); select(id); run?.();
};
const TRY = [
  ["See a bot work, then stop it", "Quill. The round button stops it", goTo("quill", (c) => c.run)], ["Write while a bot works", "Your message waits above the box", goTo("quill", (c) => c.run, () => { cur().draft = input.value = "Add a line about parking"; renderBox(); })],
  ["Answer a bot", "Tally wants to send an email", goTo("tally", (c) => c.ask?.type === "email" && !c.run)], ["Ask for a comparison", "Watch the work and the answer", goTo("marlow", (c) => !c.run && !c.ask, () => send("Compare three caterers"))],
  ["Get asked before something goes live", "Sprocket waits for your yes", goTo("sprocket", (c) => c.careful && !c.run && !c.ask, () => { const c = cur(); stopReply(c); c.run = null; send("Put it live"); })], ["Open a picture", "Juno made three posters", goTo("juno", (c) => c.msgs.some((m) => m.posters))], ["Talk to two bots", "Type @ to pick who answers", goTo("crew")], ["Start an empty chat", "Fern is resting", goTo("fern", (c) => !c.msgs.length && !c.run)],
];
$("#controls").addEventListener("click", (e) => {
  if (e.target.id === "try") return menu(e.target, TRY.map(([label, note, run]) => ({ icon: "chevronRight", label, note, run })), "down");
  const d = e.target.dataset; if (!d.set) return;
  const [k, , opts] = SETS.find((s) => s[0] === d.set), v = opts[d.i][0];
  if (k in S) S[k] = v; else root.dataset[k] = v;
  if (k === "bots" || k === "day") { begin(); S.panel = null; closeFind(); renderList(); renderChat(); }
  if (k === "size") { $("#stage").classList.toggle("phone", v === "phone"); if (v === "phone") { setFold(false); app.classList.add("in-chat"); } renderList(); renderChat(); }
  if (k === "offline") { for (const c of chats.values()) next(c); redraw(cur()); }
  controls(); $(`[data-set="${k}"][data-i="${d.i}"]`).focus();
});

/* ---------- keys for the whole page ---------- */
document.addEventListener("keydown", (e) => {
  const mod = (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey, k = e.key.toLowerCase(); if (dialog.open) return;
  const run = mod && { k: openSearch, f: () => (S.find ? $("#find-input").select() : openFind()), b: () => !narrow() && setFold(!S.fold), d: startDictation }[k];
  if (run) { e.preventDefault(); return run(); }
  if (e.altKey && /^Arrow(Up|Down)$/.test(e.key)) { e.preventDefault(); const all = shownBots(), i = all.findIndex((b) => b.id === S.sel); select(all[(i + (e.key === "ArrowDown" ? 1 : -1) + all.length) % all.length].id); return $(".row[aria-current]", list)?.scrollIntoView({ block: "nearest" }); }
  if (e.key !== "Escape") return;
  const c = cur();
  if (!pop.hidden) hidePop(true); else if (dictation) endDictation(false); else if (S.search != null) closeSearch(true); else if (S.find) closeFind(true); else if (S.panel) closePanel(); else if (c.reply || c.editing) A.cancelreply(); else if (c.run) { stopRun(c); next(c); redraw(c); }
});
$("#jump").onclick = () => toEnd(true); scroller.addEventListener("scroll", () => { pinned = held(); seen = scroller.scrollTop; jump(); }, { passive: true });
new ResizeObserver(() => { peek(); cut(); }).observe(side);
let wide = 0; new ResizeObserver(() => { if (composer.clientWidth !== wide) { wide = composer.clientWidth; fitMail(); grow(); } edge(); }).observe(composer);
new ResizeObserver(() => { if (held()) toEnd(); jump(); }).observe(scroller);

root.dataset.theme ||= matchMedia("(prefers-color-scheme:dark)").matches ? "dark" : "light"; root.dataset.tint = "stone"; root.dataset.motion = "full";
app.classList.add("in-chat"); begin(); controls(); renderList(); renderChat(); setFold(false);
document.fonts?.ready.then(() => { grow(); cut(); toEnd(); }); if (!narrow()) input.focus({ preventScroll: true });
