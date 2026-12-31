import type {
  App, Bot, Color, EventItem, Item, LibraryItem, NewItem, RoutineRun, Scene, Sender, Suggestion, TextItem, TimeItem,
} from "./types";

const text = (from: Sender, md: string, extra?: Pick<TextItem, "author" | "reaction" | "replyTo">): Omit<TextItem, "id"> =>
  ({ kind: "text", from, md, ...extra });
const time = (label: string): Omit<TimeItem, "id"> => ({ kind: "time", label });
const event = (icon: EventItem["icon"], lead: string, detail: string): Omit<EventItem, "id"> => ({ kind: "event", icon, lead, detail });
const suggestRoutine: Suggestion = { icon: "clock", label: "Create a routine" };
const asleep = { state: "asleep" } as const;


const bots: readonly Bot[] = [
  {
    id: "pip", name: "Pip", shape: "pebble", color: "white", primary: true,
    preview: "The 2 PM moved to 3. I shifted your focus block.",
    about: "Runs the morning brief, keeps the calendar honest, and hands work to the other Bots.",
    routines: [
      { id: "r1", title: "Morning brief", when: "Weekdays at 7:30 AM", on: true },
      { id: "r2", title: "Friday wrap-up", when: "Fridays around 4:00 PM", on: false },
    ],
    tasks: [{ title: "Collecting replies for Thursday's offsite", step: "4 of 6 people answered", progress: 0.66 }],
    suggestions: [{ icon: "calendar", label: "Add to meeting" }],
    computer: { state: "awake", label: "Reading the offsite thread" },
    voice: { name: "Alder", speed: 1 }, language: "Auto-detect",
  },
  {
    id: "marlow", name: "Marlow", shape: "drift", color: "green", unread: true,
    preview: "A3 it is. You'll have two directions this afternoon.",
    about: "Draws posters, signs and simple brand pieces, and always shows you two directions.",
    routines: [], tasks: [], suggestions: [suggestRoutine], computer: asleep,
    voice: { name: "Alder", speed: 1 }, language: "Auto-detect",
  },
  {
    id: "quill", name: "Quill", shape: "petal", color: "purple", unread: true,
    preview: "Done. The digest comes every weekday at 8.",
    about: "Reads long reports and brings back the parts that matter, with sources.",
    routines: [{ id: "r3", title: "Battery news digest", when: "Every weekday at 8:00 AM", on: true }],
    tasks: [], suggestions: [suggestRoutine], computer: asleep,
    voice: { name: "Wren", speed: 1.1 }, language: "English",
  },
  {
    id: "tally", name: "Tally", shape: "trefoil", color: "blue",
    preview: "What should I leave alone?",
    about: "Tracks subscriptions and receipts, and finds cheaper options.",
    routines: [], tasks: [], suggestions: [suggestRoutine], computer: asleep,
    voice: { name: "Alder", speed: 1 }, language: "Auto-detect",
  },
  {
    id: "sprocket", name: "Sprocket", shape: "gem", color: "orange", unread: true,
    preview: "Tests pass. The pull request is ready for you.",
    about: "Fixes small bugs in the Tidepool repo and opens pull requests for review.",
    routines: [{ id: "r4", title: "Nightly dependency check", when: "Every day at 2:00 AM", on: true }],
    tasks: [{ title: "Backfilling tests for the tide parser", step: "Running the suite", progress: 0.4 }],
    suggestions: [suggestRoutine],
    computer: { state: "awake", label: "Running cargo test" },
    voice: { name: "Flint", speed: 1.2 }, language: "English",
  },
  {
    id: "juno", name: "Juno", shape: "ripple", color: "pink",
    preview: "The night train has two lower berths left.",
    about: "Plans trips, compares routes, and keeps the packing list.",
    routines: [], tasks: [], suggestions: [suggestRoutine], computer: asleep,
    voice: { name: "Marisol", speed: 1 }, language: "Español",
  },
  {
    id: "fern", name: "Fern", shape: "clover", color: "teal", resting: true,
    preview: "Frost on Thursday. Bring the basil inside.",
    about: "Looks after the balcony garden and the watering schedule.",
    routines: [{ id: "r5", title: "Frost check", when: "Every evening at 6:00 PM", on: true }],
    tasks: [], suggestions: [], computer: asleep,
    voice: { name: "Wren", speed: 1 }, language: "Auto-detect",
  },
  {
    id: "launch-crew", name: "Launch crew", shape: "tile", color: "amber", shared: true,
    preview: "Marlow: New hero image is in the Library.",
    about: "A shared room for the Tidepool 2.0 launch, with Marlow, Quill and Sprocket.",
    routines: [], tasks: [], suggestions: [], computer: asleep,
    voice: { name: "Alder", speed: 1 }, language: "Auto-detect",
  },
];

const conversations: Readonly<Record<string, readonly NewItem[]>> = {
  marlow: [
    time("Today 10:24 AM"),
    text("user", "The neighborhood seed swap is three weeks out and we still have no poster. Can you take that on?"),
    text("bot", "Happy to. Two quick questions before I draw anything."),
    {
      kind: "question", title: "Where will people see it?", subtitle: "Pick as many as you like", state: "skipped",
      options: ["Shop windows", "The library noticeboard", "On a phone", "Handed out as a flyer"],
    },
    text("user", "Mostly shop windows, so it has to read from across the street. One big drawing, the date and the address. Please skip the leafy borders, every garden event has those. If it goes well I'll ask for a matching sign for the gate."),
    {
      kind: "question", title: "Which size should I set up first?", state: "answered", answer: [0],
      options: ["A3 for windows", "A4 for the noticeboard", "Square for sharing"],
    },
    text("bot", "A3 it is. You'll have two directions this afternoon, one drawn by hand and one built from very large type. Does it still start at 10 in the morning?"),
  ],

  tally: [
    time("Today 8:45 AM"),
    text("user", "My bills crept up again. Can you work out what changed?"),
    text("bot", "You're paying **$38 more** than last month. It comes from three places:\n\n- Internet, $15, because the first-year price ended\n- The gym, $14, for a new locker fee\n- Cloud storage, $9, for the next size up"),
    {
      kind: "question", title: "Where should I start?", state: "answered", answer: [0],
      options: ["Ask for a better internet price", "Drop the gym locker", "Just keep watching"],
    },
    text("bot", "I'll draft that message. One more question, so I don't suggest cuts you'd regret."),
    {
      kind: "question", title: "What should I leave alone?", subtitle: "Pick as many as you like",
      state: "open", multi: true, other: true, answer: [],
      options: ["Music and podcasts", "Cloud storage", "The gym", "Magazines", "The phone plan"],
    },
  ],

  sprocket: [
    time("Today 9:12 AM"),
    text("user", "The tide chart shows yesterday's high tide after midnight. Can you find out why?"),
    text("bot", "On it. I'll start with the date handling in the parser."),
    {
      kind: "tool", title: "Traced the bug in tidepool", app: "terminal", state: "done", took: "48s",
      steps: [
        { label: "Read src/tides/parse.rs", done: true },
        { label: "Ran cargo test tides", detail: "14 passed, 1 failed", done: true },
        { label: "Compared station time with UTC", done: true },
      ],
    },
    text("bot", "Found it. The parser reads the station's **local** time as UTC, so entries after midnight land on the wrong day.\n\n```rust\nfn station_day(entry: &Entry, offset: FixedOffset) -> NaiveDate {\n    // Convert first, then take the date.\n    entry.at.with_timezone(&offset).date_naive()\n}\n```\n\nWhat changes:\n- `station_day` converts before it takes the date\n- The chart groups by station day, not UTC day\n- One new test covers a 12:20 AM high tide"),
    text("user", "Nice find. Open a pull request please", { reaction: "🎉" }),
    {
      kind: "approval", app: "Repo", icon: "terminal", state: "open",
      title: "Allow Sprocket to open a pull request?",
      body: "Push branch fix/station-day to tidepool and request a review from you",
      detail: "3 files changed, 41 additions, 6 deletions. The branch does not touch main.",
      rule: "Pull requests in tidepool",
    },
  ],

  quill: [
    time("Yesterday 5:20 PM"),
    text("user", "Compare the three home battery reports I dropped in the Library. Keep it short"),
    { kind: "tool", title: "Read 3 reports", app: "page", state: "done", took: "2m 10s",
      steps: [
        { label: "Opened Harbor Cell field study.pdf", done: true },
        { label: "Opened Lumen Pack review.pdf", done: true },
        { label: "Opened Northgrid cost model.xlsx", done: true },
      ] },
    text("bot", "### Short version\nHarbor Cell lasts longest. Lumen Pack costs the least per year.\n\n| Battery | Capacity | Rated cycles | Cost per year |\n| --- | --- | --- | --- |\n| Harbor Cell | 13.2 kWh | 8,000 | $410 |\n| Lumen Pack | 10.0 kWh | 6,000 | $335 |\n| Northgrid One | 12.8 kWh | 5,500 | $465 |\n\n> The Northgrid numbers come from the maker, not an outside lab."),
    { kind: "files", from: "bot", items: [{ name: "Home battery comparison.pdf", type: "PDF", size: "1.2 MB", tone: "purple" }] },
    time("Today 8:00 AM"),
    text("user", "Send me something like this every weekday"),
    event("clock", "Created routine", "Battery news digest"),
    text("bot", "Done. The digest comes every weekday at 8. If nothing new turns up, I'll stay quiet."),
  ],

  pip: [
    time("Today 7:30 AM"),
    text("bot", "Good morning. Three things for today:\n\n1. **Design review** at 11, with Rosa and Theo\n2. **Dentist** at 2 PM, about 20 minutes away\n3. Quill's battery comparison is ready to read"),
    text("user", "Move my focus block if the dentist runs late"),
    text("bot", "Will do. I'll watch the clinic's messages from 1:30."),
    time("Today 12:48 PM"),
    text("bot", "The 2 PM moved to 3. I shifted your focus block to 4:15 and told @Marlow the review notes will come after that.", { reaction: "👍" }),
    text("user", "perfect"),
    text("user", "Can you draft a note to Rosa about it?"),
    {
      kind: "draft", app: "Mail", icon: "mail", state: "open", title: "To Rosa Lindqvist", lead: "Subject", leadValue: "Notes a little later today",
      body: "Hi Rosa,\n\nMy afternoon shifted by an hour, so the design notes will reach you around 5:30 instead of 4. Nothing else changes.\n\nThanks for your patience.",
      action: "Send message",
    },
  ],

  juno: [
    time("Tue, Dec 15"),
    { kind: "meeting", meeting: "demo-launch", catchUp: 1, text: "Here is the call so far." },
    { kind: "meeting", meeting: "demo-launch", text: "The report of the call is ready." },
    { kind: "meeting", meeting: "demo-failed", text: "The report of the call could not be written." },
    { kind: "meeting", meeting: "demo-local", text: "The transcript of the call is on this computer." },
    { kind: "meeting", meeting: "demo-deleted", text: "The report of the call is ready." },
    time("Today 1:15 PM"),
    text("user", "Find me a night train to the coast for the 14th"),
    text("bot", "Two good options. The Meridian leaves later and has a dining car."),
    { kind: "images", from: "bot", items: [
      { name: "Meridian route", scene: "coast" }, { name: "Lower berth", scene: "berth" }, { name: "Morning arrival", scene: "dawn" },
    ] },
    text("bot", "The night train has two lower berths left. Want me to hold one until 6 PM?"),
  ],

  fern: [
    time("Today 6:00 PM"),
    text("bot", "Frost on Thursday. Bring the basil inside.\n\n- [x] Cover the lemon tree\n- [ ] Move the basil to the kitchen\n- [ ] Skip watering on Wednesday"),
  ],

  "launch-crew": [
    time("Today 10:40 AM"),
    text("bot", "New hero image is in the Library. I kept the harbor photo and moved the headline up.", { author: "marlow" }),
    text("bot", "Two reviewers asked about offline mode. I added a line to the FAQ.", { author: "quill" }),
    text("user", "Looks great, both of you"),
  ],
};

const file = (name: string, type: string, tone: Color, group: string, size: string): LibraryItem => ({ name, type, tone, group, size, filter: "files" });
const page = (name: string, group: string): LibraryItem => ({ name, type: "Page", tone: "blue", group, filter: "pages" });
const media = (name: string, scene: Scene, group: string): LibraryItem => ({ name, type: "Image", scene, group, filter: "media" });

const library: Readonly<Record<string, readonly LibraryItem[]>> = {
  marlow: [],
  quill: [
    file("Home battery comparison.pdf", "PDF", "purple", "Yesterday", "1.2 MB"),
    file("Harbor Cell field study.pdf", "PDF", "red", "Yesterday", "4.8 MB"),
    page("Battery glossary", "Last week"),
    file("Northgrid cost model.xlsx", "XLSX", "green", "Last week", "320 KB"),
    media("Cycle life chart.png", "chart", "Older"),
    page("Reading list", "Older"),
  ],
  pip: [
    page("Morning brief, Tuesday", "Today"),
    file("Offsite replies.csv", "CSV", "green", "Today", "6 KB"),
    media("Seating plan.png", "plan", "Yesterday"),
    page("Offsite agenda", "Older"),
    file("Travel policy.pdf", "PDF", "red", "Older", "890 KB"),
    media("Harbor venue.jpg", "coast", "Older"),
    file("Vendor quotes.xlsx", "XLSX", "green", "Older", "210 KB"),
    page("Notes for Rosa", "Older"),
    file("Budget draft.docx", "DOCX", "blue", "Older", "74 KB"),
  ],
  sprocket: [
    page("Tide parser notes", "Today"),
    file("coverage.html", "HTML", "orange", "Today", "58 KB"),
    file("bench-before.json", "JSON", "grey", "Older", "12 KB"),
  ],
  juno: [
    media("Meridian route.png", "coast", "Today"),
    media("Morning arrival.jpg", "dawn", "Today"),
    page("Packing list", "Older"),
  ],
};

export const apps: readonly App[] = [
  { name: "Mail", icon: "mail", note: "Read, draft and send", on: true },
  { name: "Calendar", icon: "calendar", note: "See and move events", on: true },
  { name: "Repo", icon: "terminal", note: "Branches and pull requests", on: true },
  { name: "Notes", icon: "page", note: "Search and write pages", on: false },
  { name: "Browser", icon: "globe", note: "Open and read pages", on: false },
];
export const account = { name: "Sam Okafor", plan: "Local profile" } as const;

const WEEKDAYS = [1, 2, 3, 4, 5];
const EVERY_DAY = [0, ...WEEKDAYS, 6];

function lastTime(before: number, hour: number, days: readonly number[] = EVERY_DAY): number {
  const time = new Date(before);
  do time.setDate(time.getDate() - 1);
  while (!days.includes(time.getDay()));
  return time.setHours(hour, 0, 0, 0);
}

interface PastRun extends RoutineRun {
  readonly items: readonly NewItem[];
}

function pastRuns(now: number): readonly PastRun[] {
  const friday = lastTime(now, 16, [5]);
  const night = lastTime(now, 2);
  const wrapUp = { app: "Mail", icon: "mail", kind: "approval", title: "Send the wrap-up to the team?", rule: "Send mail" } as const;
  return [
    {
      id: "run-wrap-up-1", routineId: "r2", startedAt: lastTime(friday, 16, [5]), outcome: "completed",
      items: [
        { kind: "tool", title: "Read the week's notes", app: "page", state: "done", took: "9s", steps: [{ label: "Opened 7 pages", done: true }] },
        { ...wrapUp, state: "denied" },
        text("bot", "Understood. I kept the wrap-up as a page and sent nothing."),
      ],
    },
    {
      id: "run-wrap-up-2", routineId: "r2", startedAt: friday, outcome: "completed",
      items: [
        { kind: "tool", title: "Read the week's notes", app: "page", state: "done", took: "7s", steps: [{ label: "Opened 5 pages", done: true }] },
        { ...wrapUp, state: "allowed" },
        { kind: "tool", title: "Sent the wrap-up", app: "mail", state: "done", took: "2s", steps: [{ label: "Sent to 6 people", done: true }] },
        text("bot", "The wrap-up went out to the team."),
      ],
    },
    {
      id: "run-digest", routineId: "r3", startedAt: lastTime(now, 8, WEEKDAYS), outcome: "completed",
      items: [
        { kind: "tool", title: "Read 12 news pages", app: "globe", state: "done", took: "31s", steps: [{ label: "Kept 2 stories about home batteries", done: true }] },
        text("bot", "Two stories today. Both are about cheaper cells, and neither changes the comparison."),
      ],
    },
    {
      id: "run-dependencies-1", routineId: "r4", startedAt: lastTime(night, 2), outcome: "completed",
      items: [
        { kind: "tool", title: "Checked 48 packages", app: "terminal", state: "done", took: "22s", steps: [{ label: "Found 1 update", done: true }] },
        { kind: "approval", app: "Repo", icon: "terminal", state: "denied", title: "Allow Sprocket to update a package?", rule: "Package updates in tidepool" },
        text("bot", "Understood. The package stays on its current version."),
      ],
    },
    {
      id: "run-dependencies-2", routineId: "r4", startedAt: night, outcome: "stopped",
      items: [
        { kind: "tool", title: "Checking 48 packages", app: "terminal", state: "done", took: "Stopped", steps: [{ label: "Read the lockfile", done: true }, { label: "Look for updates" }] },
        { kind: "note", label: "Stopped" },
      ],
    },
    {
      id: "run-frost", routineId: "r5", startedAt: lastTime(now, 18), outcome: "completed",
      items: [
        { kind: "tool", title: "Read the forecast", app: "globe", state: "done", took: "3s", steps: [{ label: "Frost on Thursday", done: true }] },
        text("bot", "Frost on Thursday. Bring the basil inside."),
      ],
    },
  ];
}

const timed = (items: readonly NewItem[], at: number | undefined): readonly NewItem[] =>
  items.map((item) => ((item.kind === "tool" || item.kind === "approval") && at !== undefined ? { ...item, at } : item));

export const sample = () => {
  const now = Date.now();
  const today = Math.min(now, new Date(now).setHours(9, 12, 0, 0));
  const chatTimes: Readonly<Record<string, number>> = { sprocket: today, quill: lastTime(now, 17) };
  let serial = 0;
  const numbered = (items: readonly NewItem[]): readonly Item[] => items.map((item) => ({ ...item, id: `m${serial++}` }));
  return {
    bots,
    conversations: Object.fromEntries(Object.entries(conversations).map(([id, items]) => [id, numbered(timed(items, chatTimes[id]))])),
    library,
    apps,
  };
};

export function sampleWithRuns() {
  const chats = sample();
  const runs = pastRuns(Date.now());
  const inRuns = runs.map(({ id, startedAt, items }) =>
    [id, timed(items, startedAt).map((item, index): Item => ({ ...item, id: `${id}-${index}` }))] as const);
  return {
    ...chats,
    conversations: { ...chats.conversations, ...Object.fromEntries(inRuns) },
    runs: runs.map(({ items: _, ...run }) => run),
  };
}
