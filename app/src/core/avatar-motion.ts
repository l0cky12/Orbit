// The preview and virtual camera use the same six-second sequence of poses.
// Eye movement follows Skydocked's eye-wander and eye-blink keyframes.
export const videoWidth = 640;
export const videoHeight = 360;
export const bodySize = 220;
export const eyeWidth = 144;
export const eyeHeight = 60;
export const fps = 20;
export const frames = fps * 6;

type LegacySource = string | {
  background: string;
  body: string;
  poses: ReturnType<typeof avatarPose>[];
  eyes?: { pixels: string; x: number; y: number } | undefined;
};

function ease(t: number) {
  return (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, t)))) / 2;
}

function avatarPose(frame: number, scale = 1) {
  const phase = (frame % frames) / frames;
  const right = ease((phase - .22) / .04) - ease((phase - .38) / .04);
  const left = ease((phase - .38) / .04) - ease((phase - .58) / .04);
  const blink = Math.max(0, 1 - Math.abs(phase - .44) / .02, 1 - Math.abs(phase - .94) / .03);
  // A small float between two hops. A parabolic arc lands with a softer rebound.
  const arc = (start: number, duration: number) => {
    const t = (phase * frames - start) / duration;
    return Math.max(0, 4 * t * (1 - t));
  };
  const lift = 18 * arc(7, 12) + 4 * arc(19, 6) + 12 * arc(78, 10) + 3 * arc(88, 5);
  return {
    x: 210 * scale + Math.round(4 * scale * (right - left)),
    y: 38 * scale + Math.round(scale * (4 * Math.sin(phase * Math.PI * 6) - lift)),
    gazeX: Math.round(11 * scale * (right - left)),
    gazeY: Math.round(scale * (-4 * right + 2 * left)),
    eyeRows: Math.round(scale * eyeHeight * (1 - .92 * blink)),
  };
}

export const poses = Array.from({ length: frames }, (_, i) => avatarPose(i));

export const hdFps = 30;
type Pose = ReturnType<typeof avatarPose>;
type Layers = Exclude<LegacySource, string>;
export type AvatarSource = LegacySource | { hd: true; still: string } | (Layers & { hd: true; reaction: Pose[] });

// A little lateral drift keeps the body moving between hops. At the old
// resolution, rounding the small vertical float repeated 37 of 120 frames.
const turn = 2 * Math.PI;
export const idle = Array.from({ length: 6 * hdFps }, (_, i) => {
  const phase = i / (6 * hdFps);
  const pose = avatarPose(phase * frames, 2);
  return { ...pose, x: pose.x + Math.round(12 * Math.cos(turn * phase * 3)) };
});

// One two-second phrase per turn. The camera mirrors the gesture on a
// speaker change. It never mirrors the label or the Bot's artwork.
export function reactionPoses(dance: boolean, speed = 1): Pose[] {
  return Array.from({ length: 2 * hdFps }, (_, i) => {
    const beat = i / hdFps * turn * (dance ? speed : 1);
    const sway = Math.sin(beat);
    const hop = Math.sin(beat * 2);
    return {
      x: 420 + Math.round(12 + (dance ? 46 : 5) * sway),
      y: 76 - Math.round((dance ? 38 : 10) * sway ** 2 + (dance ? 7 : 3) * hop),
      gazeX: 22 + Math.round(5 * Math.cos(beat)),
      gazeY: -9 + Math.round(7 * hop),
      eyeRows: 120,
    };
  });
}

// Show a sample turn in the pre-join preview, with the camera’s 100 ms entry and 200 ms exit.
export function previewPose(index: number, reaction: Pose[]) {
  const a = idle[index]!;
  const tick = index - 2 * hdFps;
  const b = reaction[tick];
  if (!b) return a;
  const weight = ease(Math.min(tick / 3, (reaction.length - tick) / 6));
  const mix = (start: number, end: number) => Math.round(start + (end - start) * weight);
  return {
    x: mix(a.x, b.x), y: mix(a.y, b.y), gazeX: mix(a.gazeX, b.gazeX),
    gazeY: mix(a.gazeY, b.gazeY), eyeRows: a.eyeRows,
  };
}
