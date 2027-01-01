export const DEFAULT_SERVER = 'https://ntfy.sh';

/** Null when agentd would refuse the server. The topic works like a password, so it is long and random. */
export function newWebhook(server: string, randomBytes: (count: number) => Uint8Array): string | null {
  const root = server.trim().replace(/\/+$/, '');
  if (!/^https:\/\/[^\s/?#@]+(?:\/[^\s?#@]*)?$/i.test(root) || !URL.canParse(root)) return null;
  return `${root}/skydocked-${[...randomBytes(16)].map((byte) => byte.toString(16).padStart(2, '0')).join('')}`;
}

export const topicOf = (webhook: string): string => webhook.slice(webhook.lastIndexOf('/') + 1);

export const isTime = (text: string): boolean => /^(?:[01]\d|2[0-3]):[0-5]\d$/.test(text);
