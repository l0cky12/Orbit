import { useEffect, useState } from "react";
import {
  poses, bodySize, eyeHeight, eyeWidth, idle, reaction, videoHeight, videoWidth, type AvatarSource,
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

async function renderFrame(bot: Bot, animate: boolean, hd: boolean): Promise<AvatarSource> {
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
  if (animate) {
    const layers = {
      poses: sequence, background: await i420(scene, hd), body: await i420(body, hd, true),
      ...(!photo && { eyes: { x, y, pixels: await i420(eyes, hd, true) } }),
    };
    return hd ? { ...layers, hd: true, reaction } : layers;
  }

  const pose = sequence[0]!;
  const left = (width - body.canvas.width) / 2;
  scene.resetTransform();
  scene.drawImage(body.canvas, left, pose.y);
  if (!photo) scene.drawImage(eyes.canvas, left + x, pose.y + y);
  const still = await i420(scene, hd);
  return hd ? { hd: true, still } : still;
}

export function useAvatarVideo(botId: string, enabled: boolean, motion = false, supportsHD = false) {
  const bot = useWorld(world => world.bots.find(each => each.id === botId));
  const hd = supportsHD && typeof CompressionStream !== "undefined";
  const animate = motion && !matchMedia("(prefers-reduced-motion: reduce)").matches;
  const [result, setResult] = useState<{ key: string; frame?: AvatarSource } | null>(null);
  const key = enabled && bot ? JSON.stringify([botId, bot.shape, bot.color, bot.photo, bot.templateId, animate, hd]) : "";
  // Discard stale renders immediately, including while a replacement JPEG decodes.
  const current = key && result?.key === key ? result : null;
  useEffect(() => {
    if (!bot || !key || current) return;
    let cancelled = false;
    void renderFrame(bot, animate, hd).then(
      frame => { if (!cancelled) setResult({ key, frame }); },
      () => { if (!cancelled) setResult({ key }); },
    );
    return () => { cancelled = true; };
  }, [bot, key, current, animate, hd]);
  return {
    options: current?.frame ? { avatarFrame: current.frame } : {},
    blocked: !!key && !current,
    failed: !!current && !current.frame,
  };
}
