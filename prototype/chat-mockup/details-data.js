/* What each example bot has: a cloud computer, a library, routines and skills. The pictures are drawn, so the page stays one file. */
const svg = (label, body, box = "0 0 320 200") => `<svg viewBox="${box}" role="img" aria-label="${label}" preserveAspectRatio="xMidYMid slice">${body}</svg>`;
const T = (x, y, size, fill, text, weight = 500, extra = "") => `<text x="${x}" y="${y}" font-size="${size}" fill="${fill}" font-weight="${weight}" font-family="Skydocked Sans,sans-serif" ${extra}>${text}</text>`;
const bar = (x, y, w, h = 4, fill = "#d9d6ce") => `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${fill}"/>`;

/* Pictures in the libraries */
const hall = (label, sky, glow) => svg(label, `<rect width="320" height="200" fill="#4a3427"/><path d="M0 150h320v50H0z" fill="#8a6243"/><path d="M0 200 120 150h80l120 50z" fill="#a4774f"/>${[36, 128, 220].map((x) => `<path d="M${x} 132V62a32 32 0 0 1 64 0v70z" fill="${sky}"/><path d="M${x} 110q32-14 64 0v22H${x}z" fill="#2f5d73"/><path d="M${x + 32} 30v102M${x} 84h64" stroke="#4a3427" stroke-width="3"/>`).join("")}<path d="M0 0h320v14H0z" fill="#33231a"/>${[68, 160, 252].map((x) => `<path d="M${x} 14v16" stroke="#1d130d" stroke-width="2"/><circle cx="${x}" cy="35" r="7" fill="${glow}"/><circle cx="${x}" cy="35" r="17" fill="${glow}" opacity=".22"/>`).join("")}`);
const stage = (label) => svg(label, `<rect width="320" height="200" fill="#231a33"/><path d="M0 0h54q14 90-12 158H0zM320 0h-54q-14 90 12 158h42z" fill="#8f2f45"/><path d="m120 0-46 150h80zM200 0l46 150h-80z" fill="#ffd98a" opacity=".2"/><path d="M0 150h320v50H0z" fill="#6b4630"/><rect x="146" y="108" width="30" height="42" rx="3" fill="#b98352"/><path d="M161 108V88" stroke="#ddd" stroke-width="2.5"/><circle cx="161" cy="85" r="4.5" fill="#eee"/>`);
const door = (label) => svg(label, `<rect width="320" height="200" fill="#9fc6d6"/><rect x="40" y="26" width="240" height="150" fill="#c9694c"/><path d="M40 26h240v16H40z" fill="#a24e36"/><path d="M128 176V98a32 32 0 0 1 64 0v78z" fill="#22423d"/><path d="M160 66v110" stroke="#c9694c" stroke-width="2"/>${[62, 224].map((x) => `<rect x="${x}" y="76" width="36" height="52" rx="3" fill="#ffe3a6"/><path d="M${x + 18} 76v52M${x} 102h36" stroke="#a24e36" stroke-width="2.5"/>`).join("")}<path d="M0 176h320v24H0z" fill="#77736b"/>${T(160, 38, 9, "#ffe9d6", "HARBOR HALL", 700, 'text-anchor="middle" letter-spacing="2"')}`);
const map = (label) => svg(label, `<rect width="320" height="200" fill="#ece7d9"/><path d="M0 150q90-34 170 0t150-14v64H0z" fill="#a9d3df"/><path d="M0 60h320M0 112h320M70 0v140M160 0v146M250 0v138" stroke="#fff" stroke-width="10"/><rect x="82" y="12" width="66" height="36" rx="4" fill="#cfe0b8"/><path d="M70 60h90v52h66" fill="none" stroke="#5b3bd6" stroke-width="5" stroke-linecap="round" stroke-dasharray="1 9"/><circle cx="70" cy="60" r="8" fill="#1b1a18"/><path d="M226 116q-15-17-15-27a15 15 0 0 1 30 0q0 10-15 27z" fill="#e2452f"/><circle cx="226" cy="89" r="5.5" fill="#fff"/>`);
const swatches = (label) => svg(label, `<rect width="320" height="200" fill="#f3efe4"/>${["#f2542d", "#1f2a44", "#f6c945", "#14342b", "#ff8fa3", "#3d2c8d"].map((c, i) => `<rect x="${18 + (i % 3) * 97}" y="${18 + Math.floor(i / 3) * 84}" width="90" height="77" rx="8" fill="${c}"/>`).join("")}`);
const phone = (label) => svg(label, `<rect width="320" height="200" fill="#dfe6ee"/><rect x="112" y="16" width="96" height="200" rx="15" fill="#15181d"/><rect x="118" y="23" width="84" height="190" rx="10" fill="#fff"/><rect x="127" y="44" width="52" height="8" rx="4" fill="#1b1a18"/>${bar(127, 60, 66)}${bar(127, 69, 48)}<rect x="127" y="92" width="66" height="20" rx="10" fill="#ff6712"/><circle cx="196" cy="102" r="26" fill="none" stroke="#e2452f" stroke-width="5"/>`);

const pic = (name, art, size, from, day) => ({ name, kind: "Picture", size, from, day, art: () => art(name) });
const pdf = (name, size, from, day, md) => ({ name, kind: "PDF", size, from, day, md });
const doc = (name, kind, size, from, day, md) => ({ name, kind, size, from, day, md });
/* `from` is "you" or the bot that made the file. */
export const ITEMS = {
  hall: pic("Upstairs room.jpg", (n) => hall(n, "#f0a66b", "#ffe2a0"), "2.1 MB", "marlow", "Today"),
  tour: { name: "Room walk-through.mp4", kind: "Video", size: "18 MB", long: "0:42", from: "marlow", day: "Today", art: () => hall("Room walk-through", "#7fa9d6", "#fff1c9") },
  stage: pic("Stage.jpg", stage, "1.8 MB", "marlow", "Today"),
  prices: pdf("Harbor Hall prices.pdf", "340 KB", "marlow", "Today", "# Harbor Hall\n\n**Room hire, winter season**\n\n| Room | Holds | Evening |\n|---|---:|---:|\n| Upstairs room | 80 | $1,800 |\n| Main hall | 220 | $4,200 |\n| Garden room | 40 | $1,100 |\n\nSound is included until 10 pm."),
  route: pic("Walk from the station.png", map, "620 KB", "marlow", "Today"),
  front: pic("Front door.jpg", door, "2.4 MB", "you", "Yesterday"),
  contract: pdf("Hire agreement.pdf", "210 KB", "you", "Yesterday", "# Hire agreement\n\n**Between** Harbor Hall and Sam Okafor\n\n1. The room is free from 4 pm for setup.\n2. Guests leave by 11 pm.\n3. A third of the price is paid up front.\n4. Outside caterers are welcome.\n\nNot signed yet."),
  guests: doc("Guest list.csv", "Table", "3 KB", "you", "Yesterday", "| Group | Invited | Coming |\n|---|---:|---:|\n| Early customers | 40 | 31 |\n| Partners | 12 | 9 |\n| Team | 13 | 13 |"),
  rooms: doc("Room shortlist.md", "Document", "2 KB", "marlow", "Monday", "# Room shortlist\n\n1. **Harbor Hall.** Meets every limit.\n2. **The Glasshouse.** Over budget.\n3. **Mill Street Studio.** Too small for 50."),
  call: doc("Call with Harbor Hall.m4a", "Audio", "4.6 MB", "marlow", "Monday"),
  voice: doc("Voice and tone.md", "Document", "3 KB", "you", "Last week", "# Voice and tone\n\n- Write like you talk.\n- One idea in each sentence.\n- No exclamation marks."),
  oldbrief: pdf("Spring launch brief.pdf", "180 KB", "you", "Last week", "# Spring launch brief\n\nLast year’s brief. Use the shape, not the words."),
  invoice: pdf("Invoice 1042.pdf", "96 KB", "tally", "18 December", "# Invoice 1042\n\n**Northwind**\n\n| Item | Amount |\n|---|---:|\n| Design work, November | $2,400 |\n\nDue on 18 December."),
  ledger: doc("Open invoices.csv", "Table", "6 KB", "tally", "Today", "| Customer | Amount | Due |\n|---|---:|---|\n| Northwind | $2,400 | 18 December |\n| Alder & Co | $900 | 12 January |\n| Fieldhouse | $1,250 | 20 January |"),
  bug: pic("Button on a phone.png", phone, "410 KB", "you", "Today"),
  board: pic("Color board.png", swatches, "880 KB", "you", "Yesterday"),
};
export const LIBRARY = { marlow: ["hall", "tour", "stage", "prices", "route", "front", "contract", "guests", "rooms", "call"], quill: ["voice", "oldbrief"], tally: ["ledger", "invoice"], sprocket: ["bug"], juno: ["poster0", "poster1", "poster2", "board"] };

export const ROUTINES = {
  pip: [{ name: "Morning summary", task: "List what moved and what needs me.", days: "day", at: "08:00", did: "3 things moved, 1 needed you.", result: "Three things moved since yesterday:\n\n- Quill is writing the launch brief.\n- Sprocket checked the website. All pages load.\n- Tally has a reminder ready, and **it needs your yes**.", on: true }],
  marlow: [
    { name: "Friday launch brief", task: "Send me a one-page brief about the launch.", days: "5", at: "09:00", did: "Sent you a one-page brief.", result: "Here is the launch brief on one page:\n\n- The date and the place are set.\n- The plan for the evening is ready.\n- **Still open:** who gives the demo.", on: true },
    { name: "Weekly project recap", task: "List the open questions of the project.", days: "1", at: "16:00", did: "Listed 4 open questions.", result: "Four questions are still open:\n\n1. Who gives the demo?\n2. How many people do we invite?\n3. Which poster do we print?\n4. When do the invitations go out?", on: true },
    { name: "Watch room prices", task: "Tell me when the price of a room changes.", days: "day", at: "12:00", did: "No change.", result: "I checked the room prices. Nothing changed since the last run.", ran: "2 December", on: false },
  ],
  tally: [{ name: "Check for late invoices", task: "Find invoices that are past their date.", days: "weekday", at: "09:00", did: "Found 1 late invoice.", result: "I found one late invoice. Nothing else is past its date.", on: true }],
  sprocket: [{ name: "Check the website", task: "Open every page and tell me if one fails.", days: "hour", at: "", did: "All pages load.", result: "I opened every page of the website. They all load.", on: true }],
};
/* When a routine runs. `days` is "hour", "day", "weekday" or the number of a weekday, where Sunday is 0. */
const WEEK = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
export const DAYS = [["hour", "Every hour"], ["day", "Every day"], ["weekday", "Every weekday"], ...[1, 2, 3, 4, 5, 6, 0].map((n) => [String(n), `Every ${WEEK[n]}`])];
const clock = (t) => t.toLocaleTimeString([], { hour: "numeric", minute: "2-digit" });
export const whenOf = (r) => DAYS.find(([k]) => k === r.days)[1] + (r.days === "hour" ? "" : ` at ${clock(new Date(`2026-01-01T${r.at}`))}`);
/* The nearest run after now (way 1) or before now (way -1). */
export function runOf(r, way) {
  const now = new Date(), t = new Date(now);
  if (r.days === "hour") { t.setMinutes(way > 0 ? 60 : 0, 0, 0); return { t, text: `${t.getDate() === now.getDate() ? "Today" : "Tomorrow"}, ${clock(t)}` }; }
  const [h, m] = r.at.split(":");
  for (let n = 0; ; n += way) {
    t.setTime(now); t.setDate(now.getDate() + n); t.setHours(h, m, 0, 0);
    const d = t.getDay(), fits = r.days === "day" || (r.days === "weekday" ? d % 6 : d === +r.days);
    if (fits && (t - now) * way > 0) return { t, text: `${{ 0: "Today", 1: "Tomorrow", [-1]: "Yesterday", 7: `Next ${WEEK[d]}` }[n] ?? (way > 0 ? WEEK[d] : `Last ${WEEK[d]}`)}, ${clock(t)}` };
  }
}
export const BOT_SKILLS = { pip: ["plan", "summary", "email"], marlow: ["compare", "brief", "summary", "plan", "email"], quill: ["brief", "summary", "email"], tally: ["email", "summary"], sprocket: ["fix", "summary"], juno: ["brief"], fern: ["plan"] };

/* Cloud computers. `open` is what the screen shows. A computer with no entry has never been used and is asleep. */
const frame = (title, body, paper = "#fbfbf9") => `<rect x="26" y="20" width="268" height="158" rx="9" fill="#0005"/><rect x="26" y="17" width="268" height="158" rx="9" fill="${paper}"/><path d="M26 26a9 9 0 0 1 9-9h250a9 9 0 0 1 9 9v9H26z" fill="#e4e1da"/><circle cx="37" cy="26" r="2.6" fill="#b9b4a8"/><circle cx="46" cy="26" r="2.6" fill="#b9b4a8"/><circle cx="55" cy="26" r="2.6" fill="#b9b4a8"/><rect x="92" y="21" width="136" height="10" rx="5" fill="#fbfbf9"/>${T(160, 28.3, 6, "#5d5a53", title, 500, 'text-anchor="middle"')}${body}`;
const DARK = "#1b1a18", GREY = "#77736a";
export const COMPUTERS = {
  pip: { open: "Calendar", tint: ["#4a4f5c", "#22252d"], body: frame("calendar.example", `${T(40, 52, 9, DARK, "Today", 700)}${[0, 1, 2, 3, 4].map((i) => `${T(40, 69 + i * 21, 6, GREY, `${9 + i}:00`)}<path d="M62 ${66 + i * 21}h218" stroke="#e4e1da"/>`).join("")}<rect x="64" y="69" width="150" height="15" rx="3" fill="#dcd4ff"/>${T(70, 79, 6.5, "#3b2a8f", "Launch check-in", 600)}<rect x="64" y="111" width="190" height="34" rx="3" fill="#cdeedd"/>${T(70, 122, 6.5, "#0c5a37", "Viewing at Harbor Hall", 600)}`) },
  marlow: { open: "Harbor Hall’s website", tint: ["#1f7a55", "#0d2f28"], body: frame("harborhall.example", `<svg x="26" y="35" width="268" height="62" viewBox="0 20 320 74" preserveAspectRatio="xMidYMid slice">${hall("", "#f0a66b", "#ffe2a0").replace(/^<svg[^>]*>|<\/svg>$/g, "")}</svg>${T(40, 114, 10.5, DARK, "The upstairs room", 700)}${T(40, 125, 6.5, GREY, "Holds 80. Evening hire $1,800, sound included until 10 pm.")}<rect x="40" y="134" width="74" height="30" rx="5" fill="#f1f0ec"/>${T(47, 145, 5.5, GREY, "Your hold")}${T(47, 156, 7, DARK, "Thu 21 January", 650)}<rect x="120" y="134" width="74" height="30" rx="5" fill="#f1f0ec"/>${T(127, 145, 5.5, GREY, "Viewing")}${T(127, 156, 7, DARK, "Tomorrow, 10:00", 650)}<rect x="226" y="142" width="54" height="15" rx="7.5" fill="#1f7a55"/>${T(253, 151.6, 6.5, "#fff", "Held", 650, 'text-anchor="middle"')}`) },
  quill: { open: "Launch brief", tint: ["#6b45c6", "#261a4a"], body: frame("Launch brief", `${T(82, 60, 13, DARK, "Launch brief", 700)}${T(82, 74, 6.5, GREY, "Thursday 21 January, 6 pm. Harbor Hall.")}${[152, 140, 156, 96].map((w, i) => bar(82, 86 + i * 9, w)).join("")}${T(82, 137, 8, DARK, "Who is coming", 700)}${[120, 104, 74].map((w, i) => bar(82, 145 + i * 9, w)).join("")}`) },
  tally: { open: "Open invoices", tint: ["#1f66b8", "#0c2547"], body: frame("Open invoices", `${["Customer", "Amount", "Due"].map((t, i) => T([40, 150, 214][i], 52, 6.5, GREY, t)).join("")}${[["Northwind", "$2,400", "18 December"], ["Alder &amp; Co", "$900", "12 January"], ["Fieldhouse", "$1,250", "20 January"], ["Lumen Studio", "$640", "28 January"]].map((r, i) => `${i ? "" : '<rect x="32" y="58" width="256" height="20" rx="4" fill="#fdebd0"/>'}${r.map((t, j) => T([40, 150, 214][j], 71 + i * 23, 7.5, i || j !== 2 ? DARK : "#8a4b00", t, j ? 500 : 650)).join("")}`).join("")}`) },
  sprocket: { open: "Terminal", tint: ["#a3501c", "#35190b"], body: frame("website", [["$ npm test", "#f1efe9"], ["✓ sign-up works on a phone", "#7fdca4"], ["✓ banner lets taps through", "#7fdca4"], ["14 passed", "#a8a397"], ["$ ▍", "#f1efe9"]].map(([t, c], i) => `<text x="40" y="${54 + i * 15}" font-size="8" fill="${c}" font-family="ui-monospace,monospace">${t}</text>`).join(""), "#1b1a18") },
  juno: { open: "Poster 1", tint: ["#b02c70", "#3c0f29"], body: frame("Poster 1", `<rect x="26" y="35" width="268" height="140" fill="#dedbd3"/><rect x="118" y="42" width="84" height="126" fill="#f2542d"/><circle cx="160" cy="96" r="27" fill="#fff1d6"/><path d="M133 96a27 27 0 0 0 54 0z" fill="#1f2a44"/>${T(127, 145, 9, "#1f2a44", "Come and see", 800)}<rect x="34" y="44" width="16" height="74" rx="5" fill="#fbfbf9"/>${[54, 70, 86, 102].map((y) => `<circle cx="42" cy="${y}" r="3.6" fill="#77736a"/>`).join("")}`) },
};
export function screen(id, name, box) {
  const c = COMPUTERS[id], [a, b] = c?.tint ?? ["#3a3c42", "#1d1e22"], g = `wall-${id}`;
  return svg(`The screen of ${name}’s computer`, `<defs><linearGradient id="${g}" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="${a}"/><stop offset="1" stop-color="${b}"/></linearGradient></defs><rect x="-90" width="500" height="200" fill="url(#${g})"/>${c?.body ?? (box ? "" : T(160, 100, 9, "#ffffffb0", "Nothing open yet", 500, `text-anchor="middle"`))}<rect x="122" y="183" width="76" height="12" rx="6" fill="#fff3"/>${[135, 151, 167, 183].map((x, i) => `<rect x="${x - 4}" y="185" width="8" height="8" rx="2.4" fill="${["#fff", "#ffd98a", "#9fd8ff", "#c9f2d8"][i]}"/>`).join("")}`, box);
}

/* "Change routine “Name”: every day at 10" in a chat. Returns the reply and what to do with the routine, or nothing for another message. */
export const CHANGES = /^\s*Change routine [“"]/im;
export function changeOf(routines, text) {
  const plain = (s) => s.replace(/[“”]/g, '"'), all = plain(text), r = routines.find((x) => all.includes(plain(`Change routine “${x.name}”`))); if (!r) return;
  const mark = plain(`Change routine “${r.name}”`), want = text.slice(all.indexOf(mark) + mark.length).replace(/^[\s:]+/, "").trim(), name = `**${r.name.replace(/[*`]/g, "")}**`;
  if (!want) return { text: `What should I change about ${name}? Write it after the name, such as “every Monday at 10:00”, “pause it” or “delete it”.` };
  const is = (words) => new RegExp(`^(please )?(${words})( (it|this|this routine|the routine))?[.!]*$`, "i").test(want);
  if (is("delete|remove")) return { text: `I deleted ${name}. It won’t run again.`, drop: r };
  if (is("pause|stop|turn off|turn it off")) return { text: `${name} is paused. It won’t run until you turn it on again.`, r, set: { on: false } };
  if (is("resume|start|turn on|turn it on")) return { text: `${name} is on again. Next run: ${runOf(r, 1).text}.`, r, set: { on: true } };
  const to = want.match(/^(?:please )?(?:rename it to|rename to|call it) [“"]?(.{1,40}?)[”"]?[.!]*$/i);
  if (to) return { text: `${name} is now called **${to[1].replace(/[*`]/g, "")}**.`, r, set: { name: to[1] } };
  const day = WEEK.findIndex((d) => new RegExp(`\\b${d}s?\\b`, "i").test(want));
  const days = /\b(every hour|hourly)\b/i.test(want) ? "hour" : /\bweekdays?\b/i.test(want) ? "weekday" : day >= 0 ? String(day) : /\b(every ?day|daily|every morning|every evening)\b/i.test(want) ? "day" : null;
  const at = timeIn(want);
  if (!days && !at) return { text: `Done. From the next run, ${name} follows this: “${want}”`, r, set: { task: want } };
  const set = { days: days ?? (r.days === "hour" ? "day" : r.days) }; set.at = set.days === "hour" ? "" : at ?? (r.at || "09:00");
  const now = { ...r, ...set };
  return { text: `Done. ${name} now runs ${whenOf(now).replace("Every", "every")}. ${r.on ? `Next run: ${runOf(now, 1).text}.` : "It’s still paused."}`, r, set };
}
/* "10", "10:15", "5 pm", "noon" as "HH:MM". Without am or pm, 1 to 6 mean the afternoon. */
function timeIn(text) {
  if (/\bnoon\b/i.test(text)) return "12:00"; if (/\bmidnight\b/i.test(text)) return "00:00";
  const [, h, m, half] = text.match(/\b(\d{1,2}):(\d\d)\s*([ap]\.?m)?/i) ?? text.match(/\b(\d{1,2})()\s*([ap]\.?m)\b/i) ?? text.match(/\b(?:at|to) (\d{1,2})()()\b(?!\s*\w)/i) ?? [];
  if (!h || +h > (half ? 12 : 23) || +(m || 0) > 59 || (half && +h === 0)) return null;
  const hour = half ? (+h % 12) + (/^p/i.test(half) ? 12 : 0) : !m && +h > 0 && +h < 7 ? +h + 12 : +h;
  return `${String(hour).padStart(2, "0")}:${m || "00"}`;
}
