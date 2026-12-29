import assert from "node:assert/strict";
import { test } from "node:test";
import { load } from "./vite.mjs";

const { arranged, emptyLayout, groupsOf, moveEntry, withoutBot, placesIn, stepOf } = await load("/src/core/arrangement.ts");

const bot = (id, extra = {}) => ({ id, name: id, ...extra });
const b = (id) => ({ kind: "bot", id });
const r = (id) => ({ kind: "room", id });
const shown = (groups) => groups.map(({ name, entries }) => `${name || "-"}: ${entries.map(({ kind, id }) => (kind === "room" ? `#${id}` : id)).join(" ")}`);

/** Saves a change the way the sidebar does, and reads it back. */
function save({ bots, rooms, layout }, groups) {
  const places = placesIn(groups, layout);
  return { rooms, bots: arranged(bots, places.bots), layout: { ...layout, sections: groups.map(({ name }) => name).filter(Boolean), rooms: places.rooms } };
}
const look = ({ bots, rooms, layout }) => groupsOf(bots, rooms, layout);
const move = (state, entry, spot) => save(state, moveEntry(look(state), entry, spot));

const start = () => ({ bots: [bot("chief", { primary: true }), bot("a"), bot("b"), bot("pin", { pinned: true }), bot("c")], rooms: ["r1", "r2"], layout: emptyLayout });

test("without sections there is one group, with rooms after the Bots", () => {
  assert.deepEqual(shown(look(start())), ["-: a b c #r1 #r2"]);
});

test("a new section starts empty and moves nothing", () => {
  const state = start();
  const layout = { ...state.layout, sections: ["Work", "Home"] };
  assert.deepEqual(shown(look({ ...state, layout })), ["Work: ", "Home: ", "-: a b c #r1 #r2"]);
});

test("Bots and rooms move between each other, and the pinned Bots keep their places", () => {
  let state = start();
  state = move(state, r("r2"), { section: "", before: b("b") });
  assert.deepEqual(shown(look(state)), ["-: a #r2 b c #r1"]);
  state = move(state, b("c"), { section: "", before: b("a") });
  assert.deepEqual(shown(look(state)), ["-: c a #r2 b #r1"]);
  state = move(state, r("r1"), { section: "", before: b("c") });
  assert.deepEqual(shown(look(state)), ["-: #r1 c a #r2 b"]);
  assert.deepEqual(state.bots.map(({ id }) => id), ["chief", "c", "a", "pin", "b"]);
});

test("a room stays in its place when the Bot above it moves away", () => {
  let state = start();
  state = move(state, r("r1"), { section: "", before: b("b") });
  state = move(state, b("a"), { section: "", before: null });
  assert.deepEqual(shown(look(state)), ["-: #r1 b c #r2 a"]);
});

test("every order of cards reads back the way it was saved", () => {
  const cards = [b("a"), b("b"), b("c"), r("r1"), r("r2")];
  const orders = (list) => (list.length < 2 ? [list] : list.flatMap((each, at) => orders(list.toSpliced(at, 1)).map((rest) => [each, ...rest])));
  for (const order of orders(cards)) {
    for (const cut of [0, 2, 5]) {
      const groups = [{ name: "Work", entries: order.slice(0, cut) }, { name: "", entries: order.slice(cut) }];
      assert.deepEqual(shown(look(save(start(), groups))), shown(groups));
    }
  }
});

test("a step goes through the sections and ends at both ends", () => {
  let state = { ...start(), rooms: [], layout: { ...emptyLayout, sections: ["Work"] } };
  const step = (by) => {
    const spot = stepOf(look(state), b("a"), by);
    if (spot) state = move(state, b("a"), spot);
    return shown(look(state));
  };
  assert.deepEqual(step(-1), ["Work: a", "-: b c"]);
  assert.equal(stepOf(look(state), b("a"), -1), null);
  assert.deepEqual(step(1), ["Work: ", "-: a b c"]);
  assert.deepEqual(step(1), ["Work: ", "-: b a c"]);
  assert.deepEqual(step(1), ["Work: ", "-: b c a"]);
  assert.equal(stepOf(look(state), b("a"), 1), null);
});

test("sections from an older version show, and a room keeps its place while agentd has not listed it", () => {
  const state = { ...start(), bots: [bot("a"), bot("b", { section: "Work" })] };
  assert.deepEqual(shown(look(state)), ["Work: b", "-: a #r1 #r2"]);
  const moved = move(state, r("r1"), { section: "Work", before: null });
  const offline = move({ ...moved, rooms: [] }, b("a"), { section: "Work", before: null });
  assert.deepEqual(shown(look({ ...offline, rooms: ["r1", "r2"] })), ["Work: b #r1 a", "-: #r2"]);
});

test("a room keeps its place when the Bot above it is pinned, archived or deleted", () => {
  const state = move(start(), r("r1"), { section: "", before: b("c") });
  assert.deepEqual(shown(look(state)), ["-: a b #r1 c #r2"]);
  const change = (patch) => ({ ...state, bots: state.bots.map((each) => (each.id === "b" ? { ...each, ...patch } : each)) });
  for (const patch of [{ pinned: true }, { hidden: true }]) {
    assert.deepEqual(shown(look(change(patch))), ["-: a #r1 c #r2"]);
    const moved = move(change(patch), r("r2"), { section: "", before: b("a") });
    assert.deepEqual(shown(look(moved)), ["-: #r2 a #r1 c"]);
  }
  const deleted = { ...state, layout: withoutBot(state.bots, state.layout, "b"), bots: state.bots.filter(({ id }) => id !== "b") };
  assert.deepEqual(shown(look(deleted)), ["-: a #r1 c #r2"]);
  const top = { ...deleted, layout: withoutBot(deleted.bots, deleted.layout, "a"), bots: deleted.bots.filter(({ id }) => id !== "a") };
  assert.deepEqual(shown(look(top)), ["-: #r1 c #r2"]);
});
