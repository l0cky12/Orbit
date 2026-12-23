import type { IconName } from "../lib/icon-paths";
import type { Mood, NewItem } from "./types";

/** What a scripted reply can do. Every wait ends early when the turn is stopped or replaced. */
export interface Turn {
  wait(ms: number): Promise<void>;
  status(state: Mood, label: string): void;
  /** Adds an item and returns its id. */
  push(item: NewItem): string;
  say(md: string): void;
  think(ms?: number, label?: string): Promise<void>;
  work(job: { title: string; app: IconName; steps: readonly string[]; took: string }): Promise<void>;
  showPictures(itemId: string): void;
}
export type Script = (turn: Turn) => Promise<void>;

const SCRIPTS: readonly (readonly [RegExp, Script])[] = [
  [/\b(mockup|banner|image|picture|photo|poster|draw)\b/i, async (turn) => {
    await turn.think();
    turn.status("working", "Drafting");
    const shot = turn.push({ kind: "images", from: "bot", items: [{ name: "Direction A.png", scene: "dawn", pending: true }, { name: "Direction B.png", scene: "coast", pending: true }] });
    await turn.wait(2200);
    turn.showPictures(shot);
    await turn.wait(700);
    turn.say("Two directions to start. **A** is warmer and leaves the left third open for a headline. **B** is calmer. Which one feels closer?");
  }],
  [/\b(email|e-mail|send|message|invite)\b/i, async (turn) => {
    await turn.think(1700, "Drafting");
    turn.push({
      kind: "draft", app: "Mail", icon: "mail", state: "open", title: "To Harbor Print Co.", lead: "Subject", leadValue: "Tidepool poster run",
      body: "Hi there,\n\nCould you quote 200 A2 posters on uncoated stock, delivered by the 14th? The artwork is ready to go.\n\nThanks,\nSam", action: "Send",
    });
  }],
  [/\b(run|test|tests|build|fix|bug|code|function|script)\b/i, async (turn) => {
    await turn.think(1300);
    await turn.work({ title: "Checking the project", app: "terminal", steps: ["Read the failing case", "Change one line", "Run the suite"], took: "4s" });
    await turn.think(700);
    turn.say("Fixed. The parser dropped the last tide of the day because the range was exclusive.\n\n```rust\nfor tide in tides.range(start..=end) {\n    table.push(tide.height);\n}\n```\n\nAll 48 tests pass.");
  }],
  [/\b(every|remind|schedule|routine|daily|weekly)\b/i, async (turn) => {
    await turn.think();
    turn.push({ kind: "question", title: "When should this run?", state: "open", other: true, options: ["Every weekday morning", "Every Friday afternoon", "Only when I ask"] });
  }],
  [/\b(buy|order|book|pay|delete|remove|publish)\b/i, async (turn) => {
    await turn.think(1400);
    turn.push({
      kind: "approval", app: "Browser", icon: "globe", state: "open", title: "Submit the form on harborprint.example?",
      body: "This places the request you just described.", detail: "Form fields: name, quantity, delivery date. No payment details are included.", rule: "Submit forms",
    });
  }],
  [/\b(report|page|document|doc|write|summary|summarise|summarize|notes|plan)\b/i, async (turn) => {
    await turn.think(1200, "Exploring");
    await turn.work({ title: "Putting it together", app: "page", steps: ["Gather the notes", "Write a first pass", "Check the numbers"], took: "3s" });
    turn.push({ kind: "files", from: "bot", items: [{ name: "First pass", type: "Page", size: "3 min read", tone: "blue" }] });
    await turn.wait(500);
    turn.say("Here is a first pass. The open questions are at the end so they are easy to find.");
  }],
];
const SMALL_TALK = [
  "Got it. I'll start with the part that is hardest to undo, then show you before I go further.",
  "That works. Two things would help me: who is this for, and when do you need it?",
  "Makes sense. I'd keep it small first:\n\n1. Agree on the outcome\n2. Try one version\n3. Look at it together",
  "Good question. Short answer, yes. The longer answer depends on how often you expect it to change.",
];
let talked = 0;

export const replyTo = (text: string): Script =>
  SCRIPTS.find(([pattern]) => pattern.test(text))?.[1] ??
  (async (turn) => {
    await turn.think(1600);
    turn.say(SMALL_TALK[talked++ % SMALL_TALK.length] ?? "");
  });

export const replyToAnswer = (words: readonly string[]): Script => async (turn) => {
  await turn.think();
  turn.say(`${words.join(" and ")}. Good, that gives me enough to begin. I'll check in when there is something to look at.`);
};

export const greet = (name: string): Script => async (turn) => {
  await turn.think(1200);
  turn.say(`Hi, I'm ${name}. I'm new here, so tell me a little about what you need.`);
  await turn.wait(700);
  turn.push({
    kind: "question", title: "What should I help with first?", subtitle: "Pick as many as you like", state: "open", multi: true, other: true,
    options: ["Writing and editing", "Research", "Planning my week", "Keeping an eye on things"],
  });
};
