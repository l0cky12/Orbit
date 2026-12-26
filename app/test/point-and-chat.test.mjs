import assert from "node:assert/strict";
import { test } from "node:test";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { load } from "./vite.mjs";

const at = (file) => load(`/src/components/point-and-chat/${file}`);
const { parseAnswer } = await at("annotations.ts");
const { boundsOf, contain, dockOf, placeNotes, project } = await at("geometry.ts");
const { arrowPaths, boxPath, sketchPath } = await at("paths.ts");
const { look, solidOf } = await at("solid.ts");
const { createOverlay } = await at("overlay.ts");
const { listen } = await at("speech.ts");
const { Annotations } = await at("AnnotationLayer.tsx");
const { Pill } = await at("Pill.tsx");

const viewport = { width: 1280, height: 800 };
const frame = { x: 0, y: 0, ...viewport };
const pill = { x: 350, y: 16, width: 580, height: 120 };
const pointer = { kind: "pointer", x: 0.25, y: 0.5, label: "Click here", color: "accent" };
const card = { kind: "card", x: 0.5, y: 0.5, step: 2, title: "Open the menu", body: "It holds the rest.", color: "blue" };
const cube = { kind: "box", size: [1, 1, 1], position: [0, 0, 0], color: "red", label: "Cube" };
const model = { kind: "model3d", x: 0.8, y: 0.6, title: "A cube", caption: "Turn it.", parts: [cube] };
const answerWith = (...annotations) => ({ text: "Here it is.", annotations, dropped: 0 });
const overlaps = (a, b) => a.x < b.x + b.width && b.x < a.x + a.width && a.y < b.y + b.height && b.y < a.y + a.height;

test("an answer from agentd is read with every kind of annotation", () => {
  const answer = answerWith(
    pointer,
    { kind: "circle", x: 0.5, y: 0.5, radius: 0.1, color: "red" },
    { kind: "box", x: 0.1, y: 0.1, width: 0.2, height: 0.2, label: "Panel", color: "green" },
    { kind: "arrow", from: { x: 0, y: 0 }, to: { x: 1, y: 1 }, color: "teal" },
    { kind: "freehand", points: [{ x: 0, y: 0 }, { x: 1, y: 1 }], color: "pink" },
    card,
    { ...model, parts: [cube, { kind: "mesh", vertices: [[0, 0, 0], [1, 1, 1]], edges: [[0, 1]], faces: [], position: [0, 0, 0], color: "blue" }] },
  );
  assert.deepEqual(parseAnswer(answer), answer);
});

test("an annotation that could not be drawn is refused", () => {
  const mesh = { kind: "mesh", vertices: [[0, 0, 0]], edges: [[0, 4]], faces: [], position: [0, 0, 0], color: "blue" };
  const refused = [
    [{ ...pointer, x: 1.2 }, /annotations\[0\]\.x is not from 0 to 1/],
    [{ ...pointer, color: "url(evil)" }, /color is not one of/],
    [{ kind: "script" }, /kind is not a known kind/],
    [{ ...model, parts: [mesh] }, /joins a vertex it does not have/],
    [{ ...model, parts: [{ ...cube, size: [1, 1] }] }, /size is not three numbers/],
  ];
  for (const [annotation, reason] of refused) assert.throws(() => parseAnswer(answerWith(annotation)), reason);
});

test("a point keeps its place in the picture at every window size and scale", () => {
  const picture = { width: 3840, height: 2160 };
  for (const [width, height] of [[1920, 1080], [2560, 1440], [1536, 864], [1000, 1000], [3000, 500]]) {
    const shown = contain(picture, { width, height });
    assert.ok(Math.abs(shown.width / shown.height - 16 / 9) < 1e-9);
    assert.ok(shown.width <= width + 1e-9 && shown.height <= height + 1e-9);
    assert.deepEqual(project({ x: 0, y: 0 }, shown), { x: shown.x, y: shown.y });
    const middle = project({ x: 0.5, y: 0.5 }, shown);
    assert.ok(Math.abs(middle.x - width / 2) < 1e-9 && Math.abs(middle.y - height / 2) < 1e-9);
  }
});

test("a picture with another shape than the window gets even bars", () => {
  assert.deepEqual(contain({ width: 200, height: 100 }, { width: 400, height: 400 }), { x: 0, y: 100, width: 400, height: 200 });
});

test("the radius of a circle is a fraction of the width on both axes", () => {
  assert.deepEqual(boundsOf({ kind: "circle", x: 0.5, y: 0.5, radius: 0.1, color: "red" }, frame), { x: 512, y: 272, width: 256, height: 256 });
});

test("the pill makes way for what it would cover", () => {
  const mark = (x, y) => ({ x: x - 5, y: y - 5, width: 10, height: 10 });
  assert.equal(dockOf([mark(640, 40)], viewport), "bottom");
  assert.equal(dockOf([mark(40, 40)], viewport), "top");
  assert.equal(dockOf([mark(640, 780)], viewport), "top");
  assert.equal(dockOf([mark(640, 40), mark(640, 780)], viewport), "top");
});

test("notes stay in the window and clear of each other, their targets and the pill", () => {
  const spots = [[0, 0], [1279, 799], [640, 60], [640, 400], [660, 410], [650, 420]];
  const targets = spots.map(([x, y]) => ({ x, y, width: 0, height: 0 }));
  const placed = placeNotes(targets.map((target) => ({ target, size: { width: 288, height: 90 } })), [pill], viewport);
  for (const [i, note] of placed.entries()) {
    assert.ok(note.x >= 0 && note.y >= 0 && note.x + note.width <= viewport.width && note.y + note.height <= viewport.height);
    assert.ok(!overlaps(note, pill), `note ${i} covers the pill`);
    for (const other of placed.slice(i + 1)) assert.ok(!overlaps(note, other), `note ${i} covers another note`);
  }
});

test("paths start and end where the annotation says", () => {
  const { shaft, head } = arrowPaths({ x: 10, y: 20 }, { x: 110, y: 20 });
  assert.match(shaft, /^M10\.0 20\.0Q.* 110\.0 20\.0$/);
  assert.match(head, /L110\.0 20\.0L/);
  assert.equal(sketchPath([{ x: 0, y: 0 }, { x: 5, y: 5 }]), "M0.0 0.0L5.0 5.0");
  assert.match(sketchPath([{ x: 0, y: 0 }, { x: 5, y: 5 }, { x: 9, y: 0 }]), /^M0\.0 0\.0Q.*L9\.0 0\.0$/);
  assert.doesNotMatch(boxPath({ x: 0, y: 0, width: 2, height: 1 }), /NaN|Infinity/);
});

test("every shape of a model stays inside its card from every side", () => {
  const size = { width: 276, height: 210 };
  for (const kind of ["box", "sphere", "cylinder", "cone", "pyramid", "torus"]) {
    const solids = [{ ...cube, kind, size: [3, 1, 2], position: [4, -2, 0] }].map(solidOf);
    for (const yaw of [0, 1, 2.5, 4]) {
      for (const pitch of [-1.5, 0, 0.7]) {
        const { shapes, labels } = look(solids, { yaw, pitch }, size);
        assert.ok(shapes.length > 0 && labels.length === 1);
        for (const { points, light } of shapes) {
          assert.ok(light >= 0 && light <= 1);
          assert.ok(points.every(({ x, y }) => x >= 0 && x <= size.width && y >= 0 && y <= size.height), `${kind} leaves the card`);
        }
      }
    }
  }
});

test("the nearest side of a model is drawn last, and turning it brings another to the front", () => {
  const solids = [cube, { ...cube, position: [0, 0, 3], color: "blue" }].map(solidOf);
  const front = (yaw) => look(solids, { yaw, pitch: 0 }, viewport).shapes.at(-1).color;
  assert.equal(front(0), "blue");
  assert.equal(front(Math.PI), "red");
});

test("up in a model is up on the screen", () => {
  const { labels } = look([{ ...cube, position: [0, 2, 0], label: "top" }, { ...cube, label: "bottom" }].map(solidOf), { yaw: 0, pitch: 0 }, viewport);
  const [top, bottom] = labels;
  assert.ok(top.at.y < bottom.at.y);
});

const render = (annotations) => renderToStaticMarkup(createElement(Annotations, { annotations, frame, viewport, pill }));

test("the overlay draws every kind of annotation", () => {
  const html = render([
    pointer,
    { kind: "circle", x: 0.7, y: 0.5, radius: 0.05, label: "This one", color: "red" },
    { kind: "box", x: 0.1, y: 0.1, width: 0.1, height: 0.1, color: "green" },
    { kind: "arrow", from: { x: 0.2, y: 0.8 }, to: { x: 0.4, y: 0.9 }, label: "Drag", color: "teal" },
    { kind: "freehand", points: [{ x: 0, y: 0 }, { x: 0.1, y: 0.1 }], color: "pink" },
    card,
    model,
  ]);
  for (const kind of ["pointer", "circle", "box", "arrow", "freehand", "card", "model3d"]) assert.match(html, new RegExp(`data-kind="${kind}"`));
  for (const words of ["Click here", "This one", "Drag", "Open the menu", "It holds the rest.", "A cube", "Turn it."]) assert.ok(html.includes(words));
  assert.match(html, /class="pac-pointer"[^>]*left:320px;top:400px/);
  assert.match(html, /<span class="pac-step">2<\/span>/);
  assert.match(html, /<canvas[^>]*role="slider"/);
});

test("text from the model is never read as markup", () => {
  const html = render([{ ...card, title: "<img src=x onerror=alert(1)>" }]);
  assert.ok(!html.includes("<img"));
  assert.ok(html.includes("&lt;img"));
});

const idle = { phase: "ready", picture: null, answer: null, trouble: null };
const renderPill = (state) => renderToStaticMarkup(createElement(Pill, { state: { ...idle, ...state }, actions: {}, dock: "top" }));

test("the pill shows what is happening", () => {
  assert.match(renderPill({}), /placeholder="Ask about your screen"/);
  assert.doesNotMatch(renderPill({}), /Clear|Capture again/);
  assert.match(renderPill({ phase: "asking" }), /Looking at your screen/);
  assert.match(renderPill({ answer: { ...answerWith(), dropped: 2 } }), /Here it is\..*2 drawings were not valid.*Clear.*Capture again/s);
  const uncaptured = renderPill({ phase: "uncaptured", trouble: "Install grim." });
  assert.match(uncaptured, /Install grim\..*Capture again/s);
  assert.doesNotMatch(uncaptured, />Clear</);
});

const picture = { width: 10, height: 10 };
const serviceWith = (changes) => ({
  capture: async () => picture,
  show: async () => {},
  ask: async () => answerWith(pointer),
  captureAgain: async () => {},
  dismiss: async () => {},
  ...changes,
});
const troubleOf = (error) => error.message;

test("the window is shown only after the capture, also when that failed", async () => {
  const order = [];
  const show = async () => void order.push("shown");
  const good = createOverlay(serviceWith({ capture: async () => (order.push("captured"), picture), show }), troubleOf);
  await good.open();
  assert.deepEqual(order, ["captured", "shown"]);
  assert.equal(good.get().phase, "ready");

  const bad = createOverlay(serviceWith({ capture: () => Promise.reject(new Error("Install grim.")), show }), troubleOf);
  await bad.open();
  assert.deepEqual(order, ["captured", "shown", "shown"]);
  assert.deepEqual(bad.get(), { phase: "uncaptured", picture: null, answer: null, trouble: "Install grim." });
});

test("one question is asked at a time, and its answer can be cleared", async () => {
  const asked = [];
  const overlay = createOverlay(serviceWith({ ask: async (question, image) => (asked.push([question, image]), answerWith(pointer)) }), troubleOf);
  await overlay.ask("too early");
  await overlay.open();
  await overlay.ask("   ");
  await Promise.all([overlay.ask(" Where? "), overlay.ask("And this?")]);
  assert.deepEqual(asked, [["Where?", picture]]);
  assert.deepEqual(overlay.get().answer, answerWith(pointer));
  overlay.clear();
  assert.equal(overlay.get().answer, null);
  assert.equal(overlay.get().picture, picture);
});

test("a failed question says why and can be asked again", async () => {
  let fails = true;
  const ask = async () => {
    if (fails) throw new Error("The model is busy.");
    return answerWith();
  };
  const overlay = createOverlay(serviceWith({ ask }), troubleOf);
  await overlay.open();
  await overlay.ask("Where?");
  assert.equal(overlay.get().trouble, "The model is busy.");
  assert.equal(overlay.get().phase, "ready");
  fails = false;
  await overlay.ask("Where?");
  assert.equal(overlay.get().trouble, null);
  assert.equal(overlay.get().answer.text, "Here it is.");
});

const listenWith = (Recognizer) => {
  const events = [];
  globalThis.webkitSpeechRecognition = Recognizer;
  try {
    const session = listen({
      onText: (text) => events.push(["text", text]),
      onDone: (text) => events.push(["done", text]),
      onUnavailable: () => events.push(["unavailable"]),
    });
    return { session, events };
  } finally {
    delete globalThis.webkitSpeechRecognition;
  }
};
class FakeRecognition {
  static last;
  constructor() {
    FakeRecognition.last = this;
  }
  start() {}
  stop() {
    this.onend();
  }
  abort() {
    this.onend();
  }
}

test("without speech recognition or a microphone the pill is told so", () => {
  assert.deepEqual(listenWith(undefined), { session: null, events: [["unavailable"]] });
  const { events } = listenWith(FakeRecognition);
  FakeRecognition.last.onerror({ error: "not-allowed" });
  FakeRecognition.last.onend();
  assert.deepEqual(events, [["unavailable"]]);
});

test("speech is reported while it is heard and once when the button is released", () => {
  const { session, events } = listenWith(FakeRecognition);
  FakeRecognition.last.onresult({ results: [[{ transcript: "where is " }], [{ transcript: "export" }]] });
  session.stop();
  assert.deepEqual(events, [["text", "where is export"], ["done", "where is export"]]);
  const cancelled = listenWith(FakeRecognition);
  cancelled.session.cancel();
  assert.deepEqual(cancelled.events, []);
});
