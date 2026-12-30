import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { createNative } = await load("/src/native/core.ts");

const settled = () => new Promise((resolve) => setTimeout(resolve, 5));
const schedule = { kind: "interval", everySeconds: 3600 };
const listingOf = (id, botId) => ({
  routines: [{ id, botId, title: "Read the news", prompt: "Read the news", schedule, paused: false }],
  runs: [{ id: `turn-${id}`, routineId: id, sessionId: `run-${id}`, startedAt: "2026-12-01T09:00:00.000Z", outcome: "completed" }],
});

/** The shell sends listings to whoever followed last, but one that is already on its way still reaches an earlier follower. */
async function startOverWith(listing) {
  const followers = [];
  const core = createNative({
    shell: {
      follow: async () => {},
      followRoutines: async (onListing) => void followers.push(onListing),
      resetConversations: async () => {},
    },
    saved: { read: () => undefined, write() {} },
    onRefused() {}, onArrived() {}, onTrouble: assert.fail, onNews() {}, onTurnEnded() {},
  });
  core.followRoutines();
  await core.load();
  const botId = core.snapshot().bots[0].id;
  const shown = () => {
    const { bots, runs } = core.snapshot();
    return { routines: bots.flatMap(({ routines }) => routines.map(({ id }) => id)), runs: runs.map(({ id }) => id) };
  };
  const [early] = followers;
  early(listing(botId));
  const before = shown();
  core.reset();
  await settled();
  const seen = [shown()];
  core.subscribe(() => seen.push(shown()));
  return { botId, before, seen, shown, late: early, fresh: (next) => followers.at(-1)(next) };
}

const nothing = { routines: [], runs: [] };

test("a listing read before Start over does not bring a routine back when it arrives after it", async () => {
  const { botId, before, seen, late } = await startOverWith((bot) => listingOf("old", bot));
  assert.deepEqual(before, { routines: ["old"], runs: ["run-old"] });
  late(listingOf("old", botId));
  for (const each of seen) assert.deepEqual(each, nothing);
});

test("a routine that Skydocked had not listed yet does not appear after Start over either", async () => {
  const { botId, seen, late } = await startOverWith(() => ({ routines: [], runs: [] }));
  late(listingOf("just-made", botId));
  for (const each of seen) assert.deepEqual(each, nothing);
});

test("a routine made after Start over shows under a Bot that had one before, and a late listing does not replace it", async () => {
  const { botId, shown, late, fresh } = await startOverWith((bot) => listingOf("old", bot));
  fresh(listingOf("new", botId));
  assert.deepEqual(shown(), { routines: ["new"], runs: ["run-new"] });
  late(listingOf("old", botId));
  assert.deepEqual(shown(), { routines: ["new"], runs: ["run-new"] });
});

test("only fresh listings affect routines and runs in any delivery order after reset", async () => {
  for (let mask = 0; mask < 8; mask++) {
    const { botId, late, fresh, shown } = await startOverWith(bot => listingOf("old", bot));
    let expected = nothing;
    for (let i = 0; i < 3; i++) {
      const id = `routine-${i}`;
      if (mask & (1 << i)) {
        fresh(listingOf(id, botId));
        expected = { routines: [id], runs: [`run-${id}`] };
      } else {
        late(listingOf(id, botId));
      }
      assert.deepEqual(shown(), expected, `fresh mask ${mask}, delivery ${i}`);
    }
  }
});
