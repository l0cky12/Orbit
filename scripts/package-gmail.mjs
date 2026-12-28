import { rmSync, writeFileSync } from 'node:fs';

const file = new URL('../dist/google/desktop-client.json', import.meta.url);
const id = process.env.ORBIT_GOOGLE_DESKTOP_CLIENT_ID?.trim();
const secret = process.env.ORBIT_GOOGLE_DESKTOP_CLIENT_SECRET?.trim();
rmSync(file, { force: true });
if (id || secret) {
  if (!id || !/^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(id) || !secret || !/^[a-zA-Z0-9_-]{8,128}$/.test(secret)) {
    throw new Error('Set both ORBIT_GOOGLE_DESKTOP_CLIENT_ID and ORBIT_GOOGLE_DESKTOP_CLIENT_SECRET for the same Google Desktop app.');
  }
  writeFileSync(file, JSON.stringify({ id, secret }), { flag: 'wx' });
} else if (process.env.ORBIT_REQUIRE_GOOGLE_CLIENT) {
  throw new Error('A release build needs a Google client. Set ORBIT_GOOGLE_DESKTOP_CLIENT_ID and ORBIT_GOOGLE_DESKTOP_CLIENT_SECRET.');
}
