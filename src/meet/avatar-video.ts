import { randomUUID } from 'node:crypto';
import { closeSync, openSync, statfsSync, unlinkSync, writeSync } from 'node:fs';
import { inflateSync } from 'node:zlib';
import { writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import type { Logger } from '../logger.js';
import type { Screen } from './tab.js';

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
const legacy = z.union([background, z.strictObject({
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

const packed = z.string().min(4).max(900_000).base64();
const pose = z.strictObject({
  x: z.int().min(350).max(490), y: z.int().min(16).max(96),
  gazeX: z.int().min(-30).max(30), gazeY: z.int().min(-18).max(18),
  eyeRows: z.int().min(4).max(120),
});
const hdAnimation = z.strictObject({
  hd: z.literal(true), background: packed, body: packed,
  poses: z.array(pose).length(180), reaction: z.array(pose).length(60),
  eyes: z.strictObject({ pixels: packed, x: z.int().min(0).max(152), y: z.int().min(0).max(255) }).optional(),
});
export const AvatarFrame = z.union([legacy, hdAnimation, z.strictObject({ hd: z.literal(true), still: packed })]);
export type AvatarSource = z.infer<typeof AvatarFrame>;

function overlay(out: Buffer, layer: Buffer, width: number, height: number, left: number, top: number, rows = height, factor = 1) {
  const opacity = layer.length / 2;
  let source = 0;
  let target = 0;
  for (const scale of [1, 2, 2]) {
    const stride = videoWidth * factor / scale;
    const w = width / scale;
    const h = height / scale;
    const count = Math.round(rows / scale);
    const start = target + Math.round(top / scale) * stride + Math.round(left / scale);
    for (let row = 0; row < count; row++) {
      const from = source + Math.floor((row + .5) * h / count) * w;
      const to = start + row * stride;
      for (let col = 0; col < w; col++) {
        const a = layer[opacity + from + col]!;
        if (a === 255) out[to + col] = layer[from + col]!;
        else if (a) out[to + col] = Math.round((layer[from + col]! * a + out[to + col]! * (255 - a)) / 255);
      }
    }
    source += w * h;
    target += stride * videoHeight * factor / scale;
  }
}

// Write one frame at a time. Chromium loops the file independently of the
// desktop's timer throttling, even when Skydocked is on another workspace.
async function* video(frame: z.infer<typeof legacy>) {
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

export async function avatarBrowser(profile: string, program: string, args: string[], frame: AvatarSource, logger?: Logger) {
  const input = AvatarFrame.parse(frame);
  let camera: ReturnType<typeof liveCamera> | undefined;
  let file = join(profile, 'avatar.y4m');
  if (typeof input === 'string' || !('hd' in input)) {
    await writeFile(file, video(input), { mode: 0o600, flag: 'wx' });
  } else if ('still' in input) {
    const pixels = unpack(input.still, hdBytes);
    await writeFile(file, Buffer.concat([hdHeader, pixels]), { mode: 0o600, flag: 'wx' });
  } else {
    camera = liveCamera(input, logger);
    file = camera.file;
  }
  // Keep real camera and sound devices out of the guest process even if
  // a Chromium build ignores the file source. Never retry outside bwrap.
  const source = '/dev/skydocked-avatar.y4m';
  return {
    camera, program: bubblewrap,
    args: [
      '--die-with-parent', '--unshare-pid', '--bind', '/', '/', '--proc', '/proc', '--dev', '/dev',
      '--ro-bind', file, source, '--', program, ...args,
      '--disable-features=WebRtcPipeWireCamera', '--use-fake-device-for-media-stream',
      '--use-file-for-fake-video-capture=' + source,
    ],
    env: { DBUS_SESSION_BUS_ADDRESS: 'unix:path=/dev/null', PIPEWIRE_REMOTE: '/dev/null', PULSE_SERVER: 'unix:/dev/null' },
  };
}

const hdBytes = 1280 * 720 * 3 / 2;
const hdHeader = Buffer.from('YUV4MPEG2 W1280 H720 F30:1 Ip A1:1 C420jpeg\nFRAME\n');

function unpack(value: string, size: number) {
  const bytes = inflateSync(Buffer.from(value, 'base64'), { maxOutputLength: size });
  if (bytes.length !== size) throw new Error('Invalid avatar layer size');
  return bytes;
}

// Precompute opaque runs and the partially transparent edges once. Use
// the scalar path for blinks (row resampling) and unusually complex masks
// so even a checkerboard cannot allocate a separate buffer per pixel.
function prepareLayer(layer: Buffer, width: number, height: number) {
  const scalar = (out: Buffer, x: number, y: number, rows = height) =>
    overlay(out, layer, width, height, x, y, rows, 2);
  const opacity = layer.length / 2;
  let source = 0;
  let target = 0;
  const planes: { scale: number; stride: number; runs: [number, Buffer][]; edges: [number, number, number][] }[] = [];
  for (const scale of [1, 2, 2]) {
    const stride = 1280 / scale;
    const w = width / scale;
    const h = height / scale;
    const runs: [number, Buffer][] = [];
    const edges: [number, number, number][] = [];
    for (let row = 0; row < h; row++) {
      const from = source + row * w;
      const to = target + row * stride;
      for (let col = 0; col < w;) {
        const alpha = layer[opacity + from + col]!;
        if (alpha === 255) {
          const start = col++;
          while (col < w && layer[opacity + from + col] === 255) col++;
          runs.push([to + start, layer.subarray(from + start, from + col)]);
        } else {
          if (alpha) edges.push([to + col, 255 - alpha, layer[from + col]! * alpha]);
          col++;
        }
      }
      if (runs.length + edges.length > 16_384) return scalar;
    }
    planes.push({ scale, stride, runs, edges });
    source += w * h;
    target += stride * 720 / scale;
  }
  return (out: Buffer, x: number, y: number, rows = height) => {
    if (rows !== height) return scalar(out, x, y, rows);
    for (const { scale, stride, runs, edges } of planes) {
      const offset = Math.round(y / scale) * stride + Math.round(x / scale);
      for (const [i, bytes] of runs) out.set(bytes, offset + i);
      for (const [i, weight, value] of edges) {
        out[offset + i] = Math.round((value + out[offset + i]! * weight) / 255);
      }
    }
  };
}

type Animation = z.infer<typeof hdAnimation>;
type Pose = z.infer<typeof pose>;

// React to a new speaking turn, never restart a dance on every interim
// correction. The side is a gesture, independent of anyone's tile layout.
export class AvatarMotion {
  #live = false;
  #listening = false;
  #turn = 0;
  #previous: Pose | undefined;
  #from: Pose | undefined;
  #side = -1;
  #start = -Infinity;
  #last = -Infinity;

  #reset() {
    this.#previous = this.#from = undefined;
    this.#start = this.#last = -Infinity;
  }

  stopVoice() {
    if (this.#listening) this.#reset();
    this.#listening = false;
  }

  #begin(now: number) {
    this.#from = this.#previous;
    this.#side *= -1;
    this.#start = now;
    this.#last = now;
  }

  cue(turn: number, now: number) {
    if (!this.#live || !Number.isSafeInteger(turn) || turn <= this.#turn) return;
    this.#turn = turn;
    this.#listening = false;
    this.#begin(now);
  }

  voice(now: number) {
    if (!this.#listening) return;
    if (now - this.#last > 2000) this.#begin(now);
    this.#last = now;
  }

  update(screen: Screen, now: number) {
    this.#live = screen.state === 'live';
    if (screen.state !== 'live') {
      this.#listening = false;
      this.#reset();
      return;
    }
    if (screen.localSpeech === 'active') this.#listening = true;
    else this.stopVoice();
    // Do not dance twice for a pushed cue and its polled caption, or
    // animate again when a delayed Whisper transcript is delivered.
    if (screen.avatarTurn) {
      this.cue(screen.avatarTurn, now);
      if (screen.avatarTurn === this.#turn) this.#last = now;
    }
  }

  pose(animation: Pick<Animation, 'poses' | 'reaction'>, now: number): Pose {
    const idle = animation.poses[Math.floor(now * 30 / 1000) % animation.poses.length]!;
    const elapsed = now - this.#start;
    const remaining = Math.max(2000 - elapsed, this.#last + 1500 - now);
    if (remaining <= 0) {
      this.#previous = undefined;
      return idle;
    }
    const tick = Math.floor(elapsed * 30 / 1000);
    const gesture = animation.reaction[Math.min(tick, animation.reaction.length - 1)]!;
    // Ease from the actual previous position on quick speaker changes.
    // After a short dance, resume floating but keep looking toward the speaker.
    const ease = (ms: number) => (1 - Math.cos(Math.PI * Math.max(0, Math.min(1, ms / 200)))) / 2;
    const start = this.#from ?? idle;
    const mix = (a: number, b: number, t: number) => Math.round(a + (b - a) * t);
    const body = ease(2000 - elapsed);
    const gaze = ease(remaining);
    const enter = ease(elapsed * 2);
    this.#previous = {
      x: mix(start.x, mix(idle.x, 420 + this.#side * (gesture.x - 420), body), enter),
      y: mix(start.y, mix(idle.y, gesture.y, body), enter),
      gazeX: mix(start.gazeX, mix(idle.gazeX, this.#side * gesture.gazeX, gaze), enter),
      gazeY: mix(start.gazeY, mix(idle.gazeY, gesture.gazeY, gaze), enter),
      eyeRows: idle.eyeRows,
    };
    return this.#previous;
  }
}

// Chromium re-reads a single Y4M frame at its advertised rate. Only the
// daemon can refresh it. Use tmpfs so a long call never streams HD to disk.
function liveCamera(input: Animation, logger?: Logger) {
  const base = unpack(input.background, hdBytes);
  const body = prepareLayer(unpack(input.body, 440 * 440 * 3), 440, 440);
  const eyes = input.eyes && prepareLayer(unpack(input.eyes.pixels, 288 * 120 * 3), 288, 120);
  const motion = new AvatarMotion();
  const out = Buffer.alloc(hdBytes);
  if (statfsSync('/dev/shm').type !== 0x01021994) throw new Error('Avatar animation requires shared memory');
  const file = join('/dev/shm', 'skydocked-' + randomUUID() + '.y4m');
  const fd = openSync(file, 'wx', 0o600);
  let linked = true;
  let closed = false;
  let timer: NodeJS.Timeout;
  const unlink = () => {
    if (!linked) return;
    try {
      unlinkSync(file);
      linked = false;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') linked = false;
      else logger?.error('Could not remove the temporary Meet avatar');
    }
  };
  const close = () => {
    if (closed) return;
    closed = true;
    clearTimeout(timer);
    closeSync(fd);
    unlink();
  };
  const start = performance.now();
  const draw = () => {
    const now = performance.now() - start;
    const pose = motion.pose(input, now);
    base.copy(out);
    body(out, pose.x, pose.y);
    if (eyes && input.eyes) {
      const x = pose.x + input.eyes.x + pose.gazeX;
      const y = pose.y + input.eyes.y + pose.gazeY + Math.round((120 - pose.eyeRows) / 2);
      eyes(out, x, y, pose.eyeRows);
    }
    if (writeSync(fd, out, 0, out.length, hdHeader.length) !== out.length) throw new Error('Incomplete avatar frame');
    const next = (Math.floor(now * 30 / 1000) + 1) * 1000 / 30;
    timer = setTimeout(() => {
      try { draw(); } catch {
        logger?.error('Meet avatar animation stopped while updating the video frame');
        close();
      }
    }, Math.max(1, Math.ceil(start + next - performance.now()))).unref();
  };
  try {
    writeSync(fd, hdHeader);
    draw();
  } catch (error) {
    close();
    throw error;
  }
  return {
    file, close,
    cue(turn: number) { motion.cue(turn, performance.now() - start); },
    voice() { motion.voice(performance.now() - start); },
    stopVoice() { motion.stopVoice(); },
    update(screen: Screen) {
      // The first page response proves the browser holds its read-only mount.
      unlink();
      motion.update(screen, performance.now() - start);
    },
  };
}

export type AvatarCamera = ReturnType<typeof liveCamera>;
