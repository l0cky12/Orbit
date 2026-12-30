import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';

const videoWidth = 640;
const videoHeight = 360;
const bodySize = 220;
const eyeWidth = 144;
const eyeHeight = 60;
const fps = 20;

export const bubblewrap = '/usr/bin/bwrap';
const area = videoWidth * videoHeight;
const base64 = (bytes: number) => z.string().length(bytes * 4 / 3).regex(/^[A-Za-z0-9+/]+$/);
const background = base64(area * 3 / 2);
// Each overlay is planar I420 followed by matching opacity planes. Bound
// everything here, including placement. The client cannot supply a video file.
export const AvatarFrame = z.union([background, z.strictObject({
  background, body: base64(bodySize * bodySize * 3),
  poses: z.array(z.strictObject({
    x: z.int().min(200).max(220), y: z.int().min(10).max(44),
    gazeX: z.int().min(-12).max(12), gazeY: z.int().min(-6).max(6),
    eyeRows: z.int().min(2).max(eyeHeight),
  })).length(6 * fps),
  eyes: z.strictObject({
    pixels: base64(eyeWidth * eyeHeight * 3),
    x: z.int().min(0).max(bodySize - eyeWidth),
    y: z.int().min(0).max(bodySize - eyeHeight),
  }).optional(),
})]);

export type AvatarSource = z.infer<typeof AvatarFrame>;

function overlay(out: Buffer, layer: Buffer, width: number, height: number, left: number, top: number, rows = height) {
  const opacity = layer.length / 2;
  let source = 0;
  let target = 0;
  for (const scale of [1, 2, 2]) {
    const stride = videoWidth / scale;
    const w = width / scale;
    const h = height / scale;
    const count = Math.round(rows / scale);
    const start = target + Math.round(top / scale) * stride + Math.round(left / scale);
    for (let row = 0; row < count; row++) {
      const from = source + Math.floor((row + .5) * h / count) * w;
      const to = start + row * stride;
      for (let col = 0; col < w; col++) {
        const a = layer[opacity + from + col]!;
        if (a) out[to + col] = Math.round((layer[from + col]! * a + out[to + col]! * (255 - a)) / 255);
      }
    }
    source += w * h;
    target += stride * videoHeight / scale;
  }
}

// Write one frame at a time. Chromium loops the file independently of the
// desktop's timer throttling, even when Skydocked is on another workspace.
async function* video(frame: AvatarSource) {
  if (typeof frame === 'string') {
    yield Buffer.from('YUV4MPEG2 W640 H360 F5:1 Ip A1:1 C420jpeg\nFRAME\n');
    yield Buffer.from(frame, 'base64');
    return;
  }
  const base = Buffer.from(frame.background, 'base64');
  const body = Buffer.from(frame.body, 'base64');
  const eyes = frame.eyes && Buffer.from(frame.eyes.pixels, 'base64');
  yield Buffer.from(`YUV4MPEG2 W640 H360 F${fps}:1 Ip A1:1 C420jpeg\n`);
  const buffer = Buffer.alloc(6 + base.length);
  buffer.write('FRAME\n');
  const out = buffer.subarray(6);
  for (const pose of frame.poses) {
    base.copy(out);
    overlay(out, body, bodySize, bodySize, pose.x, pose.y);
    if (frame.eyes && eyes) {
      const x = pose.x + frame.eyes.x + pose.gazeX;
      const y = pose.y + frame.eyes.y + pose.gazeY + Math.round((eyeHeight - pose.eyeRows) / 2);
      overlay(out, eyes, eyeWidth, eyeHeight, x, y, pose.eyeRows);
    }
    yield buffer;
  }
}

export async function avatarBrowser(profile: string, program: string, args: string[], frame: AvatarSource) {
  const file = join(profile, 'avatar.y4m');
  await writeFile(file, video(AvatarFrame.parse(frame)), { mode: 0o600, flag: 'wx' });
  // Keep real camera and sound devices out of the guest process even if
  // a Chromium build ignores the file source. Never retry outside bwrap.
  const source = '/dev/skydocked-avatar.y4m';
  return {
    program: bubblewrap,
    args: [
      '--die-with-parent', '--unshare-pid', '--bind', '/', '/', '--proc', '/proc', '--dev', '/dev',
      '--ro-bind', file, source, '--', program, ...args,
      '--disable-features=WebRtcPipeWireCamera', '--use-fake-device-for-media-stream',
      '--use-file-for-fake-video-capture=' + source,
    ],
    env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null', PIPEWIRE_REMOTE: '/dev/null', PULSE_SERVER: 'unix:/dev/null' },
  };
}
