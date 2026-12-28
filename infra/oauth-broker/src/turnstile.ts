import type { Turnstile } from './config';
import { BrokerError } from './errors';
import type { FlowRequest } from './flow';

export const TURNSTILE_FIELD = 'cf-turnstile-response';
const TURNSTILE_ORIGIN = 'https://challenges.cloudflare.com';
const MAX_TOKEN_LENGTH = 2048;

const escapeHtml = (value: string) => value.replace(/[&<>"']/g, (character) => `&#${character.charCodeAt(0)};`);

/** The Turnstile script adds its token to this form, and the form repeats /start with it. */
export function challengePage({ siteKey }: Turnstile, { returnTo, appKey, appState }: FlowRequest): Response {
  const fields = Object.entries({ return_to: returnTo, app_key: appKey, app_state: appState })
    .map(([name, value]) => `<input type="hidden" name="${name}" value="${escapeHtml(value)}">`)
    .join('\n');
  const html = `<!doctype html>
<html lang="en">
<meta charset="utf-8">
<meta name="viewport" content="width=device-width">
<title>Connect to Skydocked</title>
<script src="${TURNSTILE_ORIGIN}/turnstile/v0/api.js" async defer></script>
<h1>Connect to Skydocked</h1>
<form method="get">
${fields}
<div class="cf-turnstile" data-sitekey="${escapeHtml(siteKey)}"></div>
<button>Continue</button>
</form>
`;
  return new Response(html, {
    headers: {
      'content-type': 'text/html; charset=utf-8',
      // There is no form-action here because Chromium also applies it to the redirects after the form, which lead to the provider and to orbit://.
      'content-security-policy': `default-src 'none'; script-src ${TURNSTILE_ORIGIN}; frame-src ${TURNSTILE_ORIGIN}; base-uri 'none'; frame-ancestors 'none'`,
    },
  });
}

export async function requireHuman({ secretKey }: Turnstile, token: string, ip: string): Promise<void> {
  const failed = new BrokerError(403, 'turnstile_failed', 'The check did not pass. Start again in Skydocked.');
  if (token.length > MAX_TOKEN_LENGTH) throw failed;
  let verdict: { success?: unknown };
  try {
    const response = await fetch(`${TURNSTILE_ORIGIN}/turnstile/v0/siteverify`, {
      method: 'POST',
      body: new URLSearchParams({ secret: secretKey, response: token, remoteip: ip }),
      signal: AbortSignal.timeout(5_000),
    });
    verdict = await response.json();
  } catch {
    throw new BrokerError(503, 'turnstile_unavailable', 'The check is not available. Try again in a minute.');
  }
  if (verdict.success !== true) throw failed;
}
