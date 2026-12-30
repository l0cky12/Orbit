import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';

// Exactly one 640×360 planar I420 frame. The desktop never chooses a file,
// a codec or browser flags. Only the fixed Y4M header comes from the daemon.
export const bubblewrap = '/usr/bin/bwrap';
const frameBytes = 640 * 360 * 3 / 2;
export const AvatarFrame = z.string().length(frameBytes * 4 / 3).regex(/^[A-Za-z0-9+/]+$/);

export function avatarBrowser(profile: string, program: string, args: string[], frame: string) {
  const file = join(profile, 'avatar.y4m');
  const pixels = Buffer.from(AvatarFrame.parse(frame), 'base64');
  writeFileSync(file, Buffer.concat([Buffer.from('YUV4MPEG2 W640 H360 F5:1 Ip A1:1 C420jpeg\nFRAME\n'), pixels]), { mode: 0o600 });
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
