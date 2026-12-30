import { useEffect, useRef, useState } from "react";
import {
  poses, bodySize, eyeHeight, eyeWidth, fps, hdFps, idle, previewPose, reactionPoses, videoHeight, videoWidth, type AvatarSource,
} from "../../core/avatar-motion";
import { toBase64 } from "../../core/attachments/files";
import type { Bot } from "../../core/types";
import { useWorld } from "../../ui/session";
import { avatarGeometry } from "../Avatar";

function layer(width: number, height: number) {
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  return canvas.getContext("2d")!;
}

// Limited-range BT.601. Transparent overlays carry one opacity sample for
// each Y, U and V sample. Weight chroma by coverage to avoid dark fringes.
async function i420(ctx: CanvasRenderingContext2D, hd: boolean, overlay = false) {
  const { width, height } = ctx.canvas;
  const rgba = ctx.getImageData(0, 0, width, height).data;
  const area = width * height;
  const size = area * 3 / 2;
  const out = new Uint8Array(overlay ? size * 2 : size);
  let u = area;
  let v = area + area / 4;
  const offsets = [0, 1, width, width + 1];
  for (let y = 0; y < height; y += 2) {
    for (let x = 0; x < width; x += 2) {
      let cb = 0, cr = 0, coverage = 0;
      for (const offset of offsets) {
        const p = y * width + x + offset;
        const r = rgba[p * 4]!, g = rgba[p * 4 + 1]!, b = rgba[p * 4 + 2]!, a = rgba[p * 4 + 3]!;
        out[p] = Math.round(16 + 0.257 * r + 0.504 * g + 0.098 * b);
        if (overlay) out[size + p] = a;
        coverage += a;
        cb += (-0.148 * r - 0.291 * g + 0.439 * b) * a;
        cr += (0.439 * r - 0.368 * g - 0.071 * b) * a;
      }
      if (overlay) out[size + u] = out[size + v] = Math.round(coverage / 4);
      out[u++] = Math.round(128 + cb / (coverage || 1));
      out[v++] = Math.round(128 + cr / (coverage || 1));
    }
  }
  if (!hd) return toBase64(out);
  // Lossless compression keeps HD animation within the local API's 1 MiB limit.
  const compressed = new Blob([out]).stream().pipeThrough(new CompressionStream("deflate"));
  return toBase64(new Uint8Array(await new Response(compressed).arrayBuffer()));
}

async function renderFrame(bot: Bot, animate: boolean, hd: boolean, dance: boolean, speed: number) {
  const factor = hd ? 2 : 1;
  const width = videoWidth * factor;
  const height = videoHeight * factor;
  const scene = layer(width, height);
  scene.scale(factor, factor);
  const background = scene.createRadialGradient(320, 145, 40, 320, 145, 350);
  background.addColorStop(0, "#374462");
  background.addColorStop(1, "#10141e");
  scene.fillStyle = background;
  scene.fillRect(0, 0, videoWidth, videoHeight);
  scene.fillStyle = "#f5f7ff";
  scene.textAlign = "center";
  scene.font = '600 28px "Orbit Sans", sans-serif';
  scene.fillText("AI note taker", videoWidth / 2, 307);

  const body = layer(bodySize * factor, bodySize * factor);
  const eyes = layer(eyeWidth * factor, eyeHeight * factor);
  const scale = bodySize * factor / 100;
  body.scale(scale, scale);
  const { d, ex, ey, egg } = avatarGeometry(bot);
  const x = Math.round(ex * scale - eyes.canvas.width / 2);
  const y = Math.round(ey * scale - eyes.canvas.height / 2);
  const photo = bot.photo;
  if (photo) {
    if (!photo.startsWith("data:image/jpeg;base64,")) throw new Error("Invalid photo");
    const image = new Image();
    image.src = photo;
    await image.decode();
    body.beginPath();
    body.arc(50, 50, 50, 0, Math.PI * 2);
    body.clip();
    body.drawImage(image, 0, 0, 100, 100);
  } else {
    const style = getComputedStyle(document.documentElement);
    body.fillStyle = style.getPropertyValue("--bot-" + bot.color).trim();
    body.fill(new Path2D(d));
    body.translate(ex, ey);
    eyes.translate(eyes.canvas.width / 2, eyes.canvas.height / 2);
    eyes.scale(scale, scale);
    for (const offset of egg ? [-19, 19] : [-12, 12]) {
      if (egg) {
        body.beginPath();
        body.arc(offset, 0, 17, 0, Math.PI * 2);
        body.fillStyle = "ivory";
        body.fill();
        body.lineWidth = 3.5;
        body.strokeStyle = "#211e1b";
        body.stroke();
      }
      eyes.beginPath();
      eyes.ellipse(offset, 0, 6.3, 10, 0, 0, Math.PI * 2);
      eyes.fillStyle = style.getPropertyValue(bot.color === "white" ? "--plain-eye" : "--avatar-eye").trim();
      eyes.fill();
      eyes.beginPath();
      eyes.arc(offset + 2, -4.5, 2.2, 0, Math.PI * 2);
      eyes.fillStyle = "white";
      eyes.fill();
    }
  }
  const sequence = hd ? idle : poses;
  const reaction = hd && animate ? reactionPoses(dance, speed) : [];
  function draw(ctx: CanvasRenderingContext2D, frame: number) {
    // Demonstrate one speech response during the preview.
    const tick = frame % sequence.length;
    const pose = hd ? previewPose(tick, reaction) : sequence[tick]!;
    const left = hd && !animate ? (width - body.canvas.width) / 2 : pose.x;
    ctx.drawImage(scene.canvas, 0, 0);
    ctx.drawImage(body.canvas, left, pose.y);
    if (!photo) ctx.drawImage(eyes.canvas, left + x + pose.gazeX,
      pose.y + y + pose.gazeY + Math.round((eyes.canvas.height - pose.eyeRows) / 2), eyes.canvas.width, pose.eyeRows);
  }
  let avatarFrame: AvatarSource;
  if (animate) {
    const layers = {
      poses: sequence, background: await i420(scene, hd), body: await i420(body, hd, true),
      ...(!photo && { eyes: { x, y, pixels: await i420(eyes, hd, true) } }),
    };
    avatarFrame = hd ? { ...layers, hd: true, reaction } : layers;
  } else {
    const still = layer(width, height);
    draw(still, 0);
    avatarFrame = hd ? { hd: true, still: await i420(still, true) } : await i420(still, false);
  }
  return { draw, avatarFrame, animate, width, height, rate: hd ? hdFps : fps };
}

type Frame = Awaited<ReturnType<typeof renderFrame>>;

function Preview({ frame }: { frame: Frame }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    const ctx = canvas.current!.getContext("2d")!;
    frame.draw(ctx, 0);
    if (!frame.animate) return;
    const start = performance.now();
    let last = 0;
    let timer: number;
    function tick() {
      const index = Math.floor((performance.now() - start) * frame.rate / 1000);
      if (index !== last) frame.draw(ctx, index);
      last = index;
      timer = requestAnimationFrame(tick);
    }
    timer = requestAnimationFrame(tick);
    return () => cancelAnimationFrame(timer);
  }, [frame]);
  return <canvas ref={canvas} width={frame.width} height={frame.height} role="img" aria-label="Avatar video preview" />;
}

// Each new invitation or Add meeting form starts with video on. Keep an
// explicit opt-out across edits, mode changes and failed submissions.
export function useAvatarVideo(botId: string, enabled: boolean, busy: boolean, motion = false, supportsHD = false) {
  const bot = useWorld(world => world.bots.find(each => each.id === botId));
  const [share, setShare] = useState(true);
  const [move, setMove] = useState(() => !matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [dance, setDance] = useState(true);
  const [speed, setSpeed] = useState(1);
  const hd = supportsHD && typeof CompressionStream !== "undefined";
  const animate = motion && move;
  const [result, setResult] = useState<{ key: string; frame?: Frame } | null>(null);
  const key = enabled && share && bot ? JSON.stringify([botId, bot.shape, bot.color, bot.photo, bot.templateId, animate, hd, dance, speed]) : "";
  // Discard stale renders immediately, including while a replacement JPEG decodes.
  const current = key && result?.key === key ? result : null;
  useEffect(() => {
    if (!bot || !key || current) return;
    let cancelled = false;
    void renderFrame(bot, animate, hd, dance, speed).then(
      frame => { if (!cancelled) setResult({ key, frame }); },
      () => { if (!cancelled) setResult({ key }); },
    );
    return () => { cancelled = true; };
  }, [bot, key, current, animate, hd, dance, speed]);
  return {
    options: current?.frame ? { avatarFrame: current.frame.avatarFrame } : {},
    blocked: !!key && !current?.frame,
    control: enabled && bot && <div className="meet-video">
      <label className="meet-choice">
        <input type="checkbox" disabled={busy} checked={share} onChange={() => setShare(!share)} />
        Share avatar as video in Meet
      </label>
      {share && <>
        {motion && <label className="meet-choice">
          <input type="checkbox" disabled={busy} checked={move} onChange={() => setMove(!move)} />
          Animate avatar
        </label>}
        {hd && animate && <label className="meet-choice">
          <input type="checkbox" disabled={busy} checked={dance} onChange={() => setDance(!dance)} />
          Dance when people speak
        </label>}
        {hd && animate && dance && <label className="meet-choice meet-tempo">
          Dance speed
          <select disabled={busy} value={speed} onChange={event => setSpeed(Number(event.target.value))}>
            {[1, 1.25, 1.5].map(value => <option key={value} value={value}>{value}×</option>)}
          </select>
        </label>}
        {!current && <p role="status">Preparing avatar…</p>}
        {current && !current.frame && <p role="alert">Couldn’t prepare the avatar. Change it or turn off avatar video.</p>}
        {current?.frame && <Preview frame={current.frame} />}
        {hd && animate && <p>The preview simulates speech. New captions trigger {dance ? "a short dance" : "a gentle nod"}.</p>}
        <p>Meet and other participants can see this video. Your webcam and mic stay blocked.</p>
      </>}
    </div>,
  };
}
