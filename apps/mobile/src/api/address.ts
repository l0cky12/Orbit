export const RELAY_PORT = 7718;

export type Address = { ok: true; url: string } | { ok: false; problem: string };

const no = (problem: string): Address => ({ ok: false, problem });

function isTailscaleIPv4(host: string): boolean {
  const [, first, second] = /^(\d{1,3})\.(\d{1,3})\.\d{1,3}\.\d{1,3}$/.exec(host) ?? [];
  return first === '100' && Number(second) >= 64 && Number(second) <= 127;
}

/** Hosts where plain http is fine, because WireGuard or the loopback interface already protects the token. Keep it in step with the ATS exceptions in app.json. */
function isPrivateLink(host: string): boolean {
  if (host === 'localhost' || host === '127.0.0.1' || host === '[::1]') return true;
  if (isTailscaleIPv4(host) || host.startsWith('[fd7a:115c:a1e0:')) return true;
  return host.endsWith('.ts.net') || /^[a-z][a-z0-9-]*$/.test(host);
}

function withScheme(typed: string): string {
  if (/^[a-z][a-z0-9+.-]*:\/\//i.test(typed)) return typed;
  const hasPort = /:\d+\/?$/.test(typed) && !/^[0-9a-f:]+$/i.test(typed);
  const host = typed.replace(/\/+$/, '');
  if (hasPort) return `http://${host}`;
  return host.toLowerCase().endsWith('.ts.net') ? `https://${host}` : `http://${host}:${RELAY_PORT}`;
}

export function parseAddress(input: string): Address {
  const typed = input.trim();
  if (!typed) return no('Type the address of the computer that runs Skydocked.');
  let url: URL;
  try {
    url = new URL(withScheme(typed));
  } catch {
    return no('That is not a web address. It looks like 100.101.102.103:7718 or my-computer.my-tailnet.ts.net.');
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return no('The address must start with http:// or https://.');
  if (url.username || url.password) return no('Leave the user name and password out of the address. The token goes in its own field.');
  if (url.pathname !== '/' || url.search || url.hash) return no('Leave out everything after the port.');
  if (url.protocol === 'http:' && !isPrivateLink(url.hostname)) {
    return no('This address would send your token unencrypted. Use the Tailscale address of the computer, or an https:// address.');
  }
  return { ok: true, url: `${url.protocol}//${url.host}` };
}

export function parseHomeAddress(input: string): Address {
  const typed = input.trim();
  const invalid = no('Enter the HTTPS address of Skydocked Cloud, such as https://cloud.example.com.');
  if (!/^https:\/\/[^\s/?#@\\]+\/?$/i.test(typed) && !/^http:\/\/127\.0\.0\.1:\d+\/?$/.test(typed)) return invalid;
  try {
    const url = new URL(typed);
    if (url.protocol === 'http:') return { ok: true, url: `http://127.0.0.1:${url.port || '80'}` };
    return { ok: true, url: `${url.protocol}//${url.host}` };
  } catch {
    return invalid;
  }
}

/**
 * The address that the build supplies for Skydocked Cloud, or null when there is none or it is not usable. A build is trusted, so
 * this address is used as it is and the person who signs in is not asked for one.
 */
export function buildCloudAddress(supplied: string | undefined): string | null {
  const address = parseHomeAddress(supplied ?? '');
  return address.ok ? address.url : null;
}
