import type { Message } from './alerts.js';

const TIMEOUT_MS = 10_000;
const URGENT = 4;
const NORMAL = 3;

/** Publishes as JSON to the root of the server, because ntfy headers cannot carry every character. */
export async function sendToWebhook(webhook: string, { kind, title, body, link }: Message, signal: AbortSignal): Promise<void> {
  const slash = webhook.lastIndexOf('/');
  const reply = await fetch(webhook.slice(0, slash + 1), {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ topic: webhook.slice(slash + 1), title, message: body, click: link, priority: kind === 'approval' ? URGENT : NORMAL }),
    redirect: 'error',
    signal: AbortSignal.any([signal, AbortSignal.timeout(TIMEOUT_MS)]),
  });
  await reply.body?.cancel();
  if (!reply.ok) throw new Error(`the push server answered with status ${reply.status}`);
}
