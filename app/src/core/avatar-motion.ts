// The preview and virtual camera use the same six-second sequence of poses.
// Eye movement follows Skydocked's eye-wander and eye-blink keyframes.
export const videoWidth = 640;
export const videoHeight = 360;
export const bodySize = 220;
export const eyeWidth = 144;
export const eyeHeight = 60;
export const fps = 20;
export const frames = fps * 6;

export type AvatarSource = string | {
  background: string;
  body: string;
  poses: ReturnType<typeof avatarPose>[];
  eyes?: { pixels: string; x: number; y: number } | undefined;
};

function ease(t: number) {
  return (1 - Math.cos(Math.PI * Math.min(1, Math.max(0, t)))) / 2;
}

function avatarPose(frame: number) {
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
    x: 210 + Math.round(4 * (right - left)),
    y: 38 + Math.round(4 * Math.sin(phase * Math.PI * 6) - lift),
    gazeX: Math.round(11 * (right - left)),
    gazeY: Math.round(-4 * right + 2 * left),
    eyeRows: Math.round(eyeHeight * (1 - .92 * blink)),
  };
}

export const poses = Array.from({ length: frames }, (_, i) => avatarPose(i));
