import { parseAnswer } from "./annotations";
import type { ScreenService } from "./overlay";
import { canvasOf } from "./picture";

const [WIDTH, HEIGHT] = [1600, 1000];
const LATENCY = 700;
const FONT = "Inter, system-ui, sans-serif";

const SAMPLE = {
  text: "This is a sample answer. Press Export to share the drawing, but first check the size and pick a finish. The parts stack from the base up to the lamp.",
  annotations: [
    { kind: "pointer", x: 0.84, y: 0.187, label: "Press Export", color: "accent" },
    { kind: "circle", x: 0.185, y: 0.367, radius: 0.045, label: "Check the size", color: "orange" },
    { kind: "box", x: 0.125, y: 0.52, width: 0.13, height: 0.2, label: "Pick a finish", color: "green" },
    { kind: "arrow", from: { x: 0.34, y: 0.86 }, to: { x: 0.445, y: 0.755 }, label: "The base sits flat", color: "pink" },
    { kind: "freehand", points: [{ x: 0.42, y: 0.8 }, { x: 0.46, y: 0.815 }, { x: 0.5, y: 0.8 }, { x: 0.54, y: 0.815 }, { x: 0.58, y: 0.8 }], color: "purple" },
    { kind: "card", x: 0.5, y: 0.41, step: 1, title: "Start with the shade", body: "Everything else is measured from its lower edge.", color: "blue" },
    {
      kind: "model3d", x: 0.5, y: 0.6, title: "How the lamp fits together", caption: "Drag to look around it.",
      parts: [
        { kind: "cylinder", size: [2, 0.3, 2], position: [0, -1.6, 0], color: "teal", label: "Base" },
        { kind: "cylinder", size: [0.25, 2.2, 0.25], position: [0, -0.4, 0], color: "amber" },
        { kind: "cone", size: [2.4, 1.3, 2.4], position: [0, 1.2, 0], color: "red", label: "Shade" },
      ],
    },
  ],
  dropped: 0,
};

/** A made-up drawing app, so the preview has something to point at. */
function drawDesktop(): HTMLCanvasElement {
  const [canvas, context] = canvasOf(WIDTH, HEIGHT);
  const block = (color: string, x: number, y: number, width: number, height: number, radius: number | number[] = 0) => {
    context.fillStyle = color;
    context.beginPath();
    context.roundRect(x, y, width, height, radius);
    context.fill();
  };
  const write = (text: string, x: number, y: number, size = 17, color = "#3b4252") => {
    context.fillStyle = color;
    context.font = `500 ${size}px ${FONT}`;
    context.fillText(text, x, y);
  };

  const wall = context.createLinearGradient(0, 0, WIDTH, HEIGHT);
  wall.addColorStop(0, "#31456a");
  wall.addColorStop(1, "#7a5c74");
  context.fillStyle = wall;
  context.fillRect(0, 0, WIDTH, HEIGHT);

  block("#f7f8fa", 160, 110, 1280, 800, 14);
  block("#e6e9ef", 160, 110, 1280, 120, [14, 14, 0, 0]);
  write("Desk lamp", 190, 152, 22);
  write("File   Edit   View   Arrange", 190, 200);
  block("#2f6fde", 1270, 164, 140, 46, 10);
  write("Export", 1311, 194, 18, "#ffffff");

  block("#eef0f4", 160, 230, 300, 680, [0, 0, 0, 14]);
  write("Size", 190, 320, 15, "#7b8494");
  write("24 × 40 cm", 246, 374, 20);
  write("Finish", 208, 505, 15, "#7b8494");
  for (const [i, [name, color]] of [["Clay", "#c96f4a"], ["Sage", "#8aa67e"], ["Slate", "#5c6b80"]].entries()) {
    block(color ?? "", 216, 540 + i * 58, 40, 40, 8);
    write(name ?? "", 274, 566 + i * 58);
  }

  block("#ffffff", 490, 260, 920, 620, 8);
  context.fillStyle = "#c96f4a";
  context.beginPath();
  context.moveTo(740, 320);
  context.lineTo(860, 320);
  context.lineTo(930, 480);
  context.lineTo(670, 480);
  context.fill();
  block("#b9925a", 790, 480, 20, 220);
  block("#4d7f86", 690, 700, 220, 50, 12);
  return canvas;
}

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));

export const sampleScreen: ScreenService = {
  capture: () => Promise.resolve(drawDesktop()),
  show: () => Promise.resolve(),
  async ask() {
    await wait(LATENCY);
    return parseAnswer(SAMPLE);
  },
  captureAgain: () => Promise.resolve(location.reload()),
  dismiss: () => Promise.resolve(location.assign(location.pathname)),
};
