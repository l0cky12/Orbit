import { useEffect, useState } from "react";
import { toBase64 } from "../../core/attachments/files";
import type { Bot } from "../../core/types";
import { useWorld } from "../../ui/session";
import { avatarGeometry } from "../Avatar";

const WIDTH = 640;
const HEIGHT = 360;

// One limited-range BT.601 frame. Average chroma across each 2×2 square.
// The guest browser loops this still, so the desktop never needs a camera.
function i420(rgba: Uint8ClampedArray) {
  const area = WIDTH * HEIGHT;
  const out = new Uint8Array(area * 3 / 2);
  let u = area;
  let v = area + area / 4;
  const offsets = [0, 1, WIDTH, WIDTH + 1];
  for (let y = 0; y < HEIGHT; y += 2) {
    for (let x = 0; x < WIDTH; x += 2) {
      let cb = 0, cr = 0;
      for (const offset of offsets) {
        const p = y * WIDTH + x + offset;
        const r = rgba[p * 4]!, g = rgba[p * 4 + 1]!, b = rgba[p * 4 + 2]!;
        out[p] = Math.round(16 + 0.257 * r + 0.504 * g + 0.098 * b);
        cb += -0.148 * r - 0.291 * g + 0.439 * b;
        cr += 0.439 * r - 0.368 * g - 0.071 * b;
      }
      out[u++] = Math.round(128 + cb / 4);
      out[v++] = Math.round(128 + cr / 4);
    }
  }
  return toBase64(out);
}

async function renderFrame(bot: Bot) {
  const canvas = document.createElement("canvas");
  canvas.width = WIDTH;
  canvas.height = HEIGHT;
  const ctx = canvas.getContext("2d")!;
  const background = ctx.createRadialGradient(320, 145, 40, 320, 145, 350);
  background.addColorStop(0, "#374462");
  background.addColorStop(1, "#10141e");
  ctx.fillStyle = background;
  ctx.fillRect(0, 0, WIDTH, HEIGHT);
  ctx.save();
  ctx.translate(210, 38);
  ctx.scale(2.2, 2.2);
  if (bot.photo) {
    if (!bot.photo.startsWith("data:image/jpeg;base64,")) throw new Error("Invalid photo");
    const image = new Image();
    image.src = bot.photo;
    await image.decode();
    ctx.beginPath();
    ctx.arc(50, 50, 50, 0, Math.PI * 2);
    ctx.clip();
    ctx.drawImage(image, 0, 0, 100, 100);
  } else {
    const { d, ex, ey, egg } = avatarGeometry(bot);
    const style = getComputedStyle(document.documentElement);
    ctx.fillStyle = style.getPropertyValue("--bot-" + bot.color).trim();
    ctx.fill(new Path2D(d));
    ctx.translate(ex, ey);
    for (const x of egg ? [-19, 19] : [-12, 12]) {
      if (egg) {
        ctx.beginPath();
        ctx.arc(x, 0, 17, 0, Math.PI * 2);
        ctx.fillStyle = "ivory";
        ctx.fill();
        ctx.lineWidth = 3.5;
        ctx.strokeStyle = "#211e1b";
        ctx.stroke();
      }
      ctx.beginPath();
      ctx.ellipse(x, 0, 6.3, 10, 0, 0, Math.PI * 2);
      ctx.fillStyle = style.getPropertyValue(bot.color === "white" ? "--plain-eye" : "--avatar-eye").trim();
      ctx.fill();
      ctx.beginPath();
      ctx.arc(x + 2, -4.5, 2.2, 0, Math.PI * 2);
      ctx.fillStyle = "white";
      ctx.fill();
    }
  }
  ctx.restore();
  ctx.fillStyle = "#f5f7ff";
  ctx.textAlign = "center";
  ctx.font = '600 28px "Orbit Sans", sans-serif';
  ctx.fillText("AI note taker", WIDTH / 2, 307);
  return { preview: canvas.toDataURL(), avatarFrame: i420(ctx.getImageData(0, 0, WIDTH, HEIGHT).data) };
}

type Frame = Awaited<ReturnType<typeof renderFrame>>;

// An edit, another meeting or a change to an unsupported mode revokes consent.
// Never silently replace a photo the owner already previewed.
export function useAvatarVideo(botId: string, enabled: boolean, meeting: string, busy: boolean) {
  const bot = useWorld(world => world.bots.find(each => each.id === botId));
  const [selected, select] = useState<{ key: string; frame?: Frame; failed?: boolean } | null>(null);
  const key = enabled && meeting && bot ? JSON.stringify([meeting, botId, bot.shape, bot.color, bot.photo, bot.templateId]) : "";
  if (selected && selected.key !== key) select(null);
  const preparing = !!selected && !selected.frame && !selected.failed;
  useEffect(() => {
    if (!bot || !key || !preparing) return;
    let current = true;
    void renderFrame(bot).then(
      frame => { if (current) select({ key, frame }); },
      () => { if (current) select({ key, failed: true }); },
    );
    return () => { current = false; };
  }, [bot, key, preparing]);
  return {
    options: selected?.frame ? { avatarFrame: selected.frame.avatarFrame } : {},
    blocked: !!selected && !selected.frame,
    control: key && <div className="meet-video">
      <label className="meet-choice">
        <input type="checkbox" disabled={busy} checked={!!selected} onChange={() => select(selected ? null : { key })} />
        Share avatar as video in Meet
      </label>
      {selected && <>
        {preparing && <p role="status">Preparing avatar…</p>}
        {selected.failed && <p role="alert">Couldn’t prepare the avatar. Change it or turn off avatar video.</p>}
        {selected.frame && <img src={selected.frame.preview} alt="Avatar video preview" />}
        <p>Others can see this image when video is on. Check the preview in Chrome. Your webcam and mic stay blocked.</p>
      </>}
    </div>,
  };
}
