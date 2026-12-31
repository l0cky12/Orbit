import { rmSync, writeFileSync } from 'node:fs';

const file = new URL('../dist/google/desktop-client.json', import.meta.url);
const SERVED = 'https://orbit-oauth-broker.deorbital.workers.dev/oauth/google/desktop-client';
const id = process.env.ORBIT_GOOGLE_DESKTOP_CLIENT_ID?.trim();
const secret = process.env.ORBIT_GOOGLE_DESKTOP_CLIENT_SECRET?.trim();

const isDesktopClient = (id, secret) => Boolean(id && secret) && /^\d+-[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/.test(id) && /^[a-zA-Z0-9_-]{8,128}$/.test(secret);

/** Google refuses a sign-in without the secret, so a build that has no credentials gets the client that the packages have. */
async function download() {
  const url = process.env.ORBIT_GOOGLE_CLIENT_URL ?? SERVED;
  if (!url) throw new Error('ORBIT_GOOGLE_CLIENT_URL is empty');
  const response = await fetch(url, { redirect: 'error', signal: AbortSignal.timeout(15_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}`);
  const client = await response.json();
  if (!isDesktopClient(client?.id, client?.secret)) throw new Error(`${url} did not answer with a Google Desktop client`);
  return { id: client.id, secret: client.secret };
}

rmSync(file, { force: true });
let client = null;
if (id || secret) {
  if (!isDesktopClient(id, secret)) throw new Error('Set both ORBIT_GOOGLE_DESKTOP_CLIENT_ID and ORBIT_GOOGLE_DESKTOP_CLIENT_SECRET for the same Google Desktop app.');
  client = { id, secret };
} else {
  try {
    client = await download();
  } catch (error) {
    const reason = [error.message, error.cause?.message].filter(Boolean).join(': ');
    const message = `This build cannot sign in to Google, because it has no Google client (${reason}). Build again with a network connection, or set ORBIT_GOOGLE_DESKTOP_CLIENT_ID and ORBIT_GOOGLE_DESKTOP_CLIENT_SECRET.`;
    if (process.env.ORBIT_REQUIRE_GOOGLE_CLIENT) throw new Error(message);
    console.warn(`Warning: ${message}`);
  }
}
if (client) writeFileSync(file, JSON.stringify(client), { flag: 'wx' });
