import { createHmac, randomBytes } from 'node:crypto';
import { networkInterfaces } from 'node:os';

const RELAY_PORT = 7718;
const RELAY_TIMEOUT_MS = 1_500;

const tailscaleAddress = () =>
  Object.entries(networkInterfaces())
    .flatMap(([name, addresses]) => (/^(tailscale|utun)/i.test(name) ? (addresses ?? []) : []))
    .find(({ family, address }) => family === 'IPv4' && /^100\.(6[4-9]|[7-9]\d|1[01]\d|12[0-7])\./.test(address))?.address;

/** The address of the relay on this computer when it runs and can prove that it belongs to this agentd. */
export async function relayUrl(token: string, address = tailscaleAddress(), port = RELAY_PORT): Promise<string | null> {
  if (address === undefined) return null;
  const nonce = randomBytes(32).toString('hex');
  const url = `http://${address}:${port}`;
  try {
    const answer = await fetch(`${url}/identity?nonce=${nonce}`, { signal: AbortSignal.timeout(RELAY_TIMEOUT_MS), redirect: 'error' });
    return (await answer.text()) === createHmac('sha256', token).update(`${nonce}:${port}`).digest('hex') ? url : null;
  } catch {
    return null;
  }
}
