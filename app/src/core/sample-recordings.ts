import type { RecordingChange } from "./meeting-report";
import type { Line, Meeting, OpenMeeting, Recordings, Report } from "./recordings";

const MINUTE = 60_000;

const launch: Report = {
  title: "Tidepool 2.0 launch plan",
  attendees: ["You", "Tern", "Kelp", "Skerry"],
  talk: 168,
  rest: 12,
  topics: [
    {
      title: "Launch date and rollout", minutes: 50,
      points: [
        { kind: "decided", text: "Tidepool 2.0 opens to everyone on March 2", at: 6 * MINUTE, details: ["Tern wanted February 16, but the store review takes up to 10 days", "The beta group gets it on February 23"] },
        { kind: "fact", text: "The new tide chart draws in 0.4 seconds, down from 2.1", at: 19 * MINUTE, details: [] },
        { kind: "open", text: "whether the old app keeps working after June", at: 41 * MINUTE, details: ["About 900 people still use version 1"] },
      ],
    },
    {
      title: "November outage review", minutes: 35,
      points: [
        { kind: "fact", text: "The November 14 outage lasted 2 hours 10 minutes and hit about 40% of customers", at: 56 * MINUTE, details: ["An expired certificate on the load balancer caused it", "The alerts went to a channel that nobody watched on weekends"] },
        { kind: "decided", text: "certificates renew by themselves, with a warning 30 days before they expire", at: 68 * MINUTE, details: [] },
        { kind: "decided", text: "weekend alerts call the engineer on duty", at: 74 * MINUTE, details: [] },
      ],
    },
    {
      title: "Help assistant pilot", minutes: 40,
      points: [
        { kind: "fact", text: "The pilot answered 1,200 questions in November, and 62% needed no person", at: 92 * MINUTE, details: ["People rated its answers 4.1 out of 5, and 4.4 for a person", "Most low ratings were questions about bills, which it could not see"] },
        { kind: "decided", text: "the pilot grows to all questions in English, and bills stay with people", at: 117 * MINUTE, details: [] },
      ],
    },
    {
      title: "Sign-in and security", minutes: 25,
      points: [
        { kind: "fact", text: "Three customers asked for single sign-on before they renew", at: 134 * MINUTE, details: [] },
        { kind: "open", text: "who pays for the outside security test, at about $18,000", at: 149 * MINUTE, details: ["Kelp will ask two more companies for a price"] },
      ],
    },
    {
      title: "Budget and hiring", minutes: 18,
      points: [{ kind: "decided", text: "one more support person starts in February, and the design role waits until April", at: 163 * MINUTE, details: [] }],
    },
  ],
  nextSteps: [
    { task: "Send the beta build to the store for review", owner: "Tern", due: "February 12", why: "The review can take 10 days" },
    { task: "Turn on automatic certificate renewal", owner: "Kelp", due: "Friday", why: "It caused the November outage" },
    { task: "Write the notice for people who still use version 1", owner: "You", due: null, why: null },
    { task: "Ask two more companies for a price for the security test", owner: null, due: "end of January", why: "The first offer was $18,000" },
  ],
  notDone: [{ request: "Book a room for the launch party", by: "Skerry", why: "I only listen during a call. Nothing that is said there can make me act. Ask me here if you still want it." }],
};

const said = (minute: number, speaker: Line["speaker"], text: string) => ({ speaker, text, start: minute * MINUTE, end: minute * MINUTE + 9_000 });
const numbered = (lines: readonly Omit<Line, "id">[]): readonly Line[] => lines.map((line, id) => ({ ...line, id }));

const launchLines = numbered([
  said(0, "You", "Morning, everyone. Let's start with the launch date."),
  said(2, "Others", "I would love February 16, but the store review takes up to ten days."),
  said(6, "You", "Then we open to everyone on March 2, and the beta group gets it on February 23."),
  said(56, "Others", "The November 14 outage lasted two hours and ten minutes. The certificate had expired."),
  said(68, "You", "So certificates renew by themselves from now on, with a warning thirty days before."),
  said(117, "Others", "Let's grow the pilot to all questions in English. Bills stay with people."),
  said(163, "You", "One more support person in February. The design role waits until April."),
  said(171, "Others", "And could the Bot book a room for the launch party?"),
]);

const base = {
  bot: "juno", isMuted: false, warning: "", notice: "", hasWords: true, provider: "Codex", content: null, catchUps: [], old: null, state: "done",
} satisfies Partial<OpenMeeting>;

const past = (): readonly OpenMeeting[] => [
  {
    ...base, id: "demo-launch", title: launch.title, startedAt: "2026-12-15T15:00:00Z", endedAt: "2026-12-15T18:00:00Z", isLocal: false, report: "ready",
    content: launch, lines: launchLines,
    catchUps: [{ id: 1, at: "2026-12-15T16:20:00Z", points: ["The launch is on March 2, and the beta group starts on February 23.", "Now the group talks about the November outage. Certificates will renew by themselves."] }],
  },
  {
    ...base, id: "demo-failed", title: "Harbor map review", startedAt: "2026-12-16T16:00:00Z", endedAt: "2026-12-16T16:42:00Z", isLocal: false, report: "failed",
    lines: numbered([said(0, "Others", "The new harbor map is ready for a last look."), said(4, "You", "The ferry stops still have the old names.")]),
  },
  {
    ...base, id: "demo-local", title: null, startedAt: "2026-12-17T17:30:00Z", endedAt: "2026-12-17T17:55:00Z", isLocal: true, provider: null, report: "none",
    lines: numbered([said(0, "You", "This one stays on my computer."), said(1, "Others", "Good. Then let's talk about the offer."), said(9, "Others", "They want an answer by Thursday.")]),
  },
  {
    ...base, id: "demo-short", title: "Short call", startedAt: "2026-12-18T15:00:00Z", endedAt: "2026-12-18T15:03:00Z", isLocal: false, report: "ready",
    content: { title: "Short call", attendees: ["You"], topics: [], nextSteps: [], notDone: [], talk: 0, rest: 3 },
    lines: numbered([said(0, "You", "Can you hear me?"), said(1, "Others", "Barely. Let's try again tomorrow.")]),
  },
  {
    ...base, id: "demo-old", title: null, startedAt: "2026-11-20T15:00:00Z", endedAt: "2026-11-20T15:30:00Z", isLocal: false, report: "none", lines: [],
    old: { summary: "The group agreed on two ferry stops.\nKelp checks the timetable.", transcript: "Tern: Two stops are enough.\nKelp: I'll check the timetable." },
  },
];

const metadata = ({ content: _, lines: _lines, catchUps: _catchUps, old: _old, ...meeting }: OpenMeeting): Meeting => meeting;

/** Long enough to see each state of a finished call. */
const SAVING_MS = 700;
const WRITING_MS = 2_500;

const later = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/** Stands in for agentd in the browser demo. Nothing is recorded, and a reload brings back the first state. */
function createSampleRecordings() {
  let meetings: readonly OpenMeeting[] = [];
  let keepLocal = false;
  let profiles: Recordings["profiles"] = [];
  let activeId: string | null = null;
  let made = 0;
  const ended = new Map<string, () => void>();

  const find = (id: string) => meetings.find((meeting) => meeting.id === id) ?? null;
  const edit = (id: string, patch: Partial<OpenMeeting>) => {
    meetings = meetings.map((meeting) => (meeting.id === id ? { ...meeting, ...patch } : meeting));
  };

  async function write(id: string) {
    edit(id, { state: "writing" });
    await later(WRITING_MS);
    const meeting = find(id);
    if (!meeting) return;
    if (meeting.isLocal) return edit(id, { state: "done", report: "none", provider: null });
    const attendees = ["You", "Others"];
    const minutes = Math.max(1, Math.round((Date.parse(meeting.endedAt ?? "") - Date.parse(meeting.startedAt)) / MINUTE));
    const content: Report = {
      title: meeting.title ?? "Simulated call", attendees, talk: minutes, rest: 0, notDone: [],
      topics: [{ title: "What this call was about", minutes, points: [{ kind: "decided", text: "this demo shows how a report looks", at: 0, details: ["No sound was recorded, and no model wrote this"] }] }],
      nextSteps: [{ task: "Try a real call in the desktop app", owner: "You", due: null, why: null }],
    };
    edit(id, { state: "done", report: "ready", title: content.title, content });
  }

  async function stop(id: string) {
    if (activeId !== id) return;
    edit(id, { state: "stopping", endedAt: new Date().toISOString() });
    await later(SAVING_MS);
    activeId = null;
    ended.get(id)?.();
    ended.delete(id);
    await write(id);
  }

  function apply(action: RecordingChange) {
    switch (action.kind) {
      case "overview":
        return;
      case "keepLocal":
        keepLocal = action.on;
        return;
      case "stop":
        void stop(action.id);
        return;
      case "writeReport":
        void write(action.id);
        return;
      case "mute":
        return edit(action.id, { isMuted: action.on });
      case "local":
        return edit(action.id, { isLocal: action.on, provider: action.on ? null : base.provider });
      case "remove":
        meetings = meetings.filter(({ id }) => id !== action.id);
        return;
      case "removeProfile":
        profiles = profiles.filter(({ id }) => id !== action.id);
        return;
      default:
        action satisfies never;
    }
  }

  function overview(): Recordings {
    const active = activeId === null ? null : find(activeId);
    return {
      active: active && { ...metadata(active), recent: active.lines.slice(-3) },
      history: meetings.filter(({ id }) => id !== activeId).map(metadata).sort((a, b) => b.startedAt.localeCompare(a.startedAt)),
      keepLocal,
      profiles,
    };
  }

  return {
    showPast() {
      meetings = past();
      profiles = [{ id: "demo-profile", bot: "juno" }, { id: "demo-old-profile", bot: null }];
    },
    async act(action: RecordingChange): Promise<Recordings> {
      apply(action);
      return overview();
    },
    open: async (id: string): Promise<OpenMeeting | null> => find(id),
    /** Null while another call is recorded. `onEnd` runs when the call is over and its report is on the way. */
    start(bot: string, onEnd: (id: string) => void): string | null {
      if (activeId !== null) return null;
      const id = `demo-call-${++made}`;
      const startedAt = new Date().toISOString();
      meetings = [...meetings, {
        ...base, id, bot, title: null, startedAt, endedAt: null, state: "recording", isLocal: keepLocal, provider: keepLocal ? null : base.provider, report: "none",
        lines: numbered([said(0, "Others", "Nobody speaks here. This call is simulated.")]),
      }];
      activeId = id;
      ended.set(id, () => onEnd(id));
      return id;
    },
  };
}

export const sampleRecordings = createSampleRecordings();
