export const EXTRA = { screen: '<rect x="3" y="4.5" width="18" height="12" rx="2.5"/><path d="M9 20h6M12 16.5V20"/>', folder: '<path d="M3.5 7a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2V17a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>', out: '<path d="M8 16 16.5 7.5M9.5 7.5h7v7"/>', play: '<path d="M8 5.5v13l10.5-6.5z" fill="currentColor"/>', pause: '<path d="M8.5 6v12M15.5 6v12" stroke-width="3"/>', bellOff: '<path d="M6.5 10a5.5 5.5 0 0 1 9-4.2M17.5 11c0 4 1.5 5 1.5 6H8M10 20h4M4 4l16 16"/>', blank: "", sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="3.5"/><path d="M9.5 4.5v15"/>', chevronLeft: '<path d="m15 5-7 7 7 7"/>', arrowDown: '<path d="M12 5v14M6 13l6 6 6-6"/>' };
export const BOTS = [
  { id: "pip", name: "Pip", shape: "tile", tone: "#2b2b2b", role: "Chief of staff", about: "Keeps your day in order and passes work to the other bots.", top: true },
  { id: "marlow", name: "Marlow", shape: "bean", tone: "#14c16f", role: "Research and planning", about: "Finds options, compares them and books things once you agree." },
  { id: "quill", name: "Quill", shape: "petal", tone: "#925cff", role: "Writing", about: "Drafts and edits in your voice." },
  { id: "tally", name: "Tally", shape: "trefoil", tone: "#1d84ff", role: "Money and invoices", about: "Tracks invoices. Asks before anything is sent or paid." },
  { id: "sprocket", name: "Sprocket", shape: "gem", tone: "#ff6712", role: "Code", about: "Fixes bugs and looks after the website." },
  { id: "juno", name: "Juno", shape: "ripple", tone: "#ff3397", role: "Design", about: "Makes images, posters and layouts." },
  { id: "fern", name: "Fern", shape: "clover", tone: "#12b8a6", role: "Habits and health", about: "Checks in with you. Resting until you write.", resting: true },
  { id: "crew", name: "Launch crew", group: ["marlow", "quill"], role: "Group chat", about: "Marlow and Quill work on the launch together." },
];
export const MORE_NAMES = ["Atlas","Bramble","Cleo","Dash","Echo","Figgy","Gus","Hopper","Iris","Jasper","Koda","Lumen","Mabel","Nix","Otto","Poppy","Rune","Sable","Theo","Uma","Vesper","Wren"];
export const TONES = ["#14c16f","#925cff","#1d84ff","#ff6712","#ff3397","#12b8a6","#f9323f","#fa9716","#a36d3a"];
export const MODELS = [
  { id: "opus", name: "Opus 5.6", by: "Claude", note: "Hard problems and long work" },
  { id: "sonnet", name: "Sonnet 5.6", by: "Claude", note: "Everyday work" },
  { id: "astra", name: "GPT 6.3 Astra", by: "OpenAI", note: "Careful reasoning" },
  { id: "grok", name: "Grok 4.6", by: "xAI", note: "Fast answers" },
  { id: "local", name: "On this computer", by: "Local", note: "Private, works offline", levels: false },
];
export const SKILLS = [
  { id: "brief", name: "Write a brief", note: "One page, ready to share" },
  { id: "compare", name: "Compare options", note: "A table with a clear pick" },
  { id: "summary", name: "Summarize", note: "The short version of a file or chat" },
  { id: "plan", name: "Plan my day", note: "Asks what matters first" },
  { id: "email", name: "Draft an email", note: "You approve it before it goes" },
  { id: "fix", name: "Fix a bug", note: "Finds the cause, then shows the change" },
];
export const FILES = {
  brief: { from: "quill", name: "Launch brief.md", kind: "Document", size: "4 KB", md: `# Launch brief\n\n**Date:** Thursday 21 January, 6 pm\n**Place:** Harbor Hall, upstairs room\n\n## What we are launching\nA calmer home for the bots you work with. People see who is working, who needs them, and nothing else.\n\n## Who is coming\n- 40 customers from the early group\n- 12 partners\n- The whole team\n\n## The evening\n1. Doors and drinks at 6 pm\n2. A ten-minute demo at 6:45 pm\n3. Questions, then food\n\n## Still open\n- Who gives the demo\n- Whether we record it` },
  budget: { from: "marlow", name: "Launch budget.csv", kind: "Table", size: "1 KB", md: `| Item | Planned | Spent |\n|---|---:|---:|\n| Room | $1,800 | $600 |\n| Food and drinks | $1,450 | $0 |\n| Posters | $220 | $220 |\n| Sound | $300 | $0 |\n| **Total** | **$3,770** | **$820** |` },
};
const VENUES = [
  { site: "harborhall.example", short: "Harbor Hall", title: "Harbor Hall: room hire", text: "The upstairs room holds 80 people standing. Evening hire is $1,800, with sound included until 10 pm." },
  { site: "citylisting.example", short: "City listing", title: "Evening venues near the station", text: "Harbor Hall and the Glasshouse are both within a ten-minute walk of the station." },
  { site: "glasshouse.example", short: "The Glasshouse", title: "The Glasshouse: events", text: "Holds 120 people. Evening hire starts at $2,600. Outside caterers are not allowed." },
];
const CATERERS = [
  { site: "harborkitchen.example", short: "Harbor Kitchen", title: "Harbor Kitchen: evening menus", text: "Hot food for 65 people is $1,250, with two staff. The kitchen is next door to Harbor Hall." },
  { site: "harborkitchen.example/visits", short: "Site visits", title: "Harbor Kitchen: see the room first", text: "We visit the room before every event, free of charge." },
  { site: "goodcrumb.example", short: "Good Crumb", title: "Good Crumb: cold plates", text: "Cold plates for 65 people are $980, delivered and set out. No kitchen needed." },
];
export const now = Date.now(), MIN = 60000;
const U = (text, ago, x) => ({ kind: "user", text, t: now - ago * MIN, ...x });
export const B = (text, ago, x) => ({ kind: "bot", text, t: now - ago * MIN, ...x });
export const EMAIL = () => ({ type: "email", title: "Send this reminder?", to: "accounts@northwind.example", subject: "Invoice 1042 is two weeks overdue", body: "Hi,\n\nInvoice 1042 for $2,400 was due on 18 December. Could you let me know when we can expect the payment?\n\nThanks,\nSam" });
const QUESTION = () => ({ type: "question", title: "What matters most today?", options: ["Finish the launch plan", "Clear my inbox", "Time to think, no meetings"] });
export const SEED = {
  pip: () => [
    U("What did I miss this morning?", 62),
    B(`Three things moved, and one needs you.\n\n| Bot | What happened | You |\n|---|---|---|\n| Marlow | Booked a viewing at Harbor Hall | Nothing to do |\n| Quill | Started the launch brief | Nothing to do |\n| **Tally** | **Wants to send a payment reminder** | **Say yes or no** |\n\nYour first meeting is at 2 pm, so you have a clear stretch until then.`, 61, { secs: 9, steps: [["people", "Checked in with Marlow, Quill and Tally"], ["calendar", "Read today’s calendar"]], next: ["Plan my day", "Pass something to Quill"] }),
  ],
  marlow: () => [
    U("We need a room for the launch. About 50 people, near the station, under $2,000.", 48),
    B(`**Harbor Hall** is the best fit. It’s the only one of the three that meets all your limits. [[0]]\n\n### How they compare\n\n| Room | Holds | Evening price | Walk from station |\n|---|---:|---:|---:|\n| **Harbor Hall** | 80 | $1,800 | 8 min |\n| The Glasshouse | 120 | $2,600 | 6 min |\n| Mill Street Studio | 45 | $950 | 21 min |\n\n- **Sound is included** at Harbor Hall until 10 pm. [[0]]\n- **The Glasshouse** is over budget and doesn’t allow outside caterers. [[2]]\n- **Mill Street Studio** is cheap, but too small for 50.\n\nHarbor Hall has Thursday 21 January free. I can ask them to hold it.`, 47, { secs: 75, sources: VENUES, steps: [["search", "Searched for evening venues near the station"], ["globe", "Read 3 pages"], ["bars", "Compared price, size and distance"]] }),
    U("Can you take care of this today?", 12),
    B("Done. Harbor Hall is holding Thursday 21 January until Friday noon, and you have a viewing tomorrow at 10. I put the costs in a table. Anything else?", 11, { secs: 31, files: ["budget"], steps: [["mail", "Wrote to Harbor Hall"], ["calendar", "Added the viewing to your calendar"], ["page", "Made Launch budget.csv"]], next: ["Draft the invitation", "What could go wrong?", "Find a caterer"] }),
  ],
  quill: () => [U("Write the launch brief. Keep it to one page, and use what Marlow found.", 1)],
  tally: () => [
    U("Is anyone late paying us?", 26),
    B("One. **Northwind** owes $2,400 on invoice 1042, which was due on 18 December. Everyone else is up to date.\n\nI wrote a reminder. Read it below, and change anything you like before it goes.", 25, { secs: 14, steps: [["page", "Checked 23 open invoices"], ["edit", "Wrote a reminder for Northwind"]] }),
  ],
  sprocket: () => [
    U("The sign-up button does nothing on phones. Can you look?", 130),
    B("Found it. An invisible banner sat on top of the button on narrow screens and took the taps. This lets taps through until the banner shows:\n\n```css\n.banner {\n  pointer-events: none;\n}\n\n.banner.is-open {\n  pointer-events: auto;\n}\n```\n\nI tried it at `390px` and `768px`, and sign-up works on both. Nothing is live yet.", 126, { secs: 204, steps: [["globe", "Opened the site at phone size"], ["search", "Found what covered the button"], ["edit", "Changed banner.css"], ["check", "Signed up on two screen sizes"]] }),
    U("Great, put it live.", 9, { failed: "Sprocket lost its connection to the website, so nothing went live." }),
  ],
  juno: () => [
    U("Can you try a few posters for the launch? Simple shapes, no photos.", 20),
    B("Here are three. The first reads best from across a room. The third works well as a small square online.", 3, { secs: 48, posters: true, steps: [["edit", "Sketched 9 ideas"], ["star", "Kept the 3 strongest"]], next: ["Make the first one blue", "Which would you pick?"] }),
  ],
  fern: () => [],
  crew: () => [
    U("@Marlow @Quill can you two sort out the invitation?", 34),
    B("The date is **Thursday 21 January, 6 pm**, at Harbor Hall. It holds 80, so we can invite about 65 and expect 50.", 33, { by: "marlow", secs: 12, steps: [["calendar", "Checked the hold at Harbor Hall"]] }),
    B("Thanks, Marlow. Here’s the invitation:\n\n> **Come and see what we’ve been building.**\n> Thursday 21 January, 6 pm, Harbor Hall. Drinks, a ten-minute demo, and good company.\n\nSam, shall I add a plus-one?", 31, { by: "quill", secs: 18, steps: [["edit", "Wrote three versions"]], next: ["Yes, add a plus-one", "No, keep it small"] }),
  ],
};
export const STARTERS = { fern: ["Help me sleep better", "Remind me to take breaks", "Plan an easy week of walks"], any: ["Compare three options", "Draft an email", "Plan my day"] };
// Each canned answer: a test on the message, then the work it shows and the reply it gives.
export const ANSWERS = [
  { on: /^remind me/i, steps: [["clock", "Set a reminder"]], text: "Done. I’ll remind you here in this chat. Tell me if you want a different time." },
  { on: /^which would you pick/i, text: "**The first one** for the wall, because it reads best from across a room. I’d use the third one online.", next: ["Make the first one blue"] },
  { on: /^help me sleep better/i, text: "Start with two small things this week:\n\n- **Same bedtime.** Pick one you can keep on weekends too.\n- **Phone out of the bedroom.** Charge it in the kitchen.\n\nI can ask you each morning how you slept.", next: ["Remind me to take breaks"] },
  { on: /easy week of walks/i, steps: [["calendar", "Read your calendar"]], text: "Here’s an easy week. Each walk fits a gap you already have.\n\n| Day | When | How long |\n|---|---|---:|\n| Monday | Before lunch | 15 min |\n| Wednesday | After your last call | 20 min |\n| Saturday | Morning, by the harbor | 40 min |" },
  { on: /^pass something to quill/i, text: "What should I pass on? Write it here with **@Quill**, and Quill answers in this chat." },
  { on: /plus-one/i, steps: [["edit", "Changed the invitation"]], text: "Done. Guests can now bring one person. Harbor Hall holds 80 people, so I’ll close the list when it’s full, guests included.", next: ["No, keep it small"] },
  { on: /keep it small/i, text: "Okay, no plus-ones. The list stays at 65 people." },
  { on: /hold the date/i, steps: [["mail", "Asked Harbor Kitchen"]], text: "Harbor Kitchen is holding Thursday 21 January for you until Friday noon." },
  { on: /^show me the cheapest/i, text: "**Good Crumb**, at $980. You get cold plates and a simple setup, so nobody needs a kitchen." },
  { on: /^make it shorter/i, steps: [["edit", "Cut the brief"]], text: "Here’s the short version:\n\n> **Launch, Thursday 21 January, 6 pm.** Harbor Hall, upstairs room. Drinks at 6, a ten-minute demo at 6:45, then questions and food.\n\nStill open: who gives the demo, and whether we record it.", next: ["I’ll give the demo"] },
  { on: /i.ll give the demo/i, text: "Great, you’re down for the demo at 6:45 pm. It’s ten minutes, so two run-throughs the day before should be enough." },
  { on: /^who should give the demo/i, text: "You should. You know the product best, and ten minutes is enough.", next: ["I’ll give the demo"] },
  { on: /plan my day|ask me/i, steps: [["calendar", "Read today’s calendar"]], ask: QUESTION, text: "I can plan around one thing. Pick it below." },
  { on: /e-?mail|reminder\b|invitation|pay/i, steps: [["search", "Looked up the details"], ["edit", "Wrote a draft"]], ask: () => ({ type: "email", title: "Send this email?", to: "guests@launch.example", subject: "You’re invited: Thursday 21 January", body: "Hi,\n\nCome and see what we’ve been building. Thursday 21 January, 6 pm, at Harbor Hall.\n\nSam" }), text: "Here’s a draft. Change anything you like before it goes." },
  { on: /compare|table|options|cater/i, steps: [["search", "Searched for options"], ["globe", "Read 3 pages"], ["bars", "Compared them"]], sources: CATERERS, text: "**The first one** is the safest choice. [[0]]\n\n| Option | Cost | Best for |\n|---|---:|---|\n| **Harbor Kitchen** | $1,250 | Hot food, near the room |\n| Good Crumb | $980 | Cold plates, simple setup |\n| Fig & Co | $1,700 | A full dinner |\n\n- It’s the only one that can come and see the room first. [[1]]\n- Good Crumb saves $270 if you’re happy with cold food. [[2]]\n\nShall I ask them to hold the date?", next: ["Yes, hold the date", "Show me the cheapest"] },
  { on: /code|bug|fix|script|live/i, steps: [["search", "Found the cause"], ["edit", "Changed one file"], ["check", "Ran the checks"]], text: "Fixed. The date was read in the wrong time zone, so evening events jumped to the next day.\n\n```js\nconst day = new Intl.DateTimeFormat(\"en\", {\n  dateStyle: \"full\",\n  timeZone: event.timeZone,\n}).format(event.start);\n```\n\nThe 14 checks pass." },
  { on: /brief|write|document|file|summar/i, steps: [["search", "Read the chat"], ["edit", "Wrote the first draft"], ["check", "Cut it to one page"]], files: ["brief"], text: "The brief is ready, and it fits on one page. Two things are still open: who gives the demo, and whether we record it.", next: ["Make it shorter", "I’ll give the demo"] },
  { on: /poster|image|picture|blue|draw/i, steps: [["edit", "Sketched 9 ideas"], ["star", "Kept the 3 strongest"]], posters: true, text: "Here’s a new set. Open one to see it larger." },
  { on: /go wrong|risk|long/i, steps: [["search", "Went through the plan"], ["clock", "Checked the dates"]], text: "Three things could hurt the evening. Only the first needs you this week.\n\n### 1. The hold runs out on Friday\nHarbor Hall keeps the room until noon. After that, someone else can take it. **Decide after tomorrow’s viewing.**\n\n### 2. Nobody owns the demo\nTen minutes is short, and it needs two run-throughs. Pick a person by Monday, so there’s time to practice.\n\n### 3. Too many people say yes\nThe room holds 80. With 65 invitations you’re safe, even if everyone comes and a few bring a guest.\n\nThe weather, the sound and the food all have a simple backup, so I wouldn’t spend time on them now.", next: ["Remind me on Friday morning", "Who should give the demo?"] },
];
export const PLAIN = ["Got it. I’ll keep that in mind for the launch.\n\nThis is a sample reply, because the mock-up has no real bot behind it. Try asking me to **compare options**, **draft an email**, **fix a bug** or **plan your day** to see the other kinds of answer.", "Sure. That fits with what we have so far, and nothing else needs to change.\n\nThis is a sample reply. Type `/` to pick a skill, or `@` to bring in another bot."];
export const DICTATION = "Could you find a caterer for about fifty people and compare the three best options";
