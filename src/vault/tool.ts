import { z } from 'zod';
import { renderText } from '../output.js';
import type { Secrets } from '../secrets.js';
import { defineTool, type BuiltInTool } from '../tools.js';
import { publicLoginTitle, type EntryView } from './entries.js';
import type { VaultStore } from './vault-store.js';

const placeholders = (names: string[]) => names.map((name) => `{{secret:${name}}}`);

const Hostname = z.hostname();

function loginHostname(text: string): string | undefined {
  const absolute = /^https?:\/\//i.test(text);
  if (!absolute && !/^[\w.-]+(:\d+)?([/?#]|$)/.test(text)) return undefined;
  const url = URL.parse(absolute ? text : `https://${text}`);
  if (!url || !url.hostname.includes('.') || !Hostname.safeParse(url.hostname).success) return undefined;
  return url.hostname;
}

function forBot(view: EntryView, names: string[]) {
  const use = placeholders(names);
  switch (view.category) {
    case 'api_key':
      return { kind: 'API key', name: view.title, use };
    case 'login':
      return { kind: 'website login', title: publicLoginTitle(view), hostname: loginHostname(view.url), use };
    case 'contact':
      return { kind: 'contact', fullName: view.title, email: view.email, phone: view.phone, shipping: view.shipping, billing: view.billing };
    case 'card':
      return { kind: 'payment card', title: view.title, cardholder: view.cardholder, use };
  }
}

export const vaultListTool = (vault: VaultStore, limitBytes: number, secrets: Secrets): BuiltInTool =>
  defineTool({
    name: 'vault_list',
    description:
      'List what the user saved in the Vault including API keys, website logins, contacts with addresses, and payment cards. Returns one entry per line as JSON. You never see a secret value or the user name of a login. The "use" names identify saved fields only. Tools cannot accept these references. Use browser_sign_in only for a separately authorized website login.',
    schema: z.strictObject({ query: z.string().trim().max(200).default('').describe('Words in the title, hostname or contact details. Leave it out to list everything.') }),
    access: 'safe',
    run: async ({ query }) => {
      const words = query.toLowerCase().split(/\s+/);
      const lines = (await vault.listForBots()).map(({ view, names }) => JSON.stringify(forBot(view, names))).filter((line) => words.every((word) => line.toLowerCase().includes(word)));
      return { status: 'ok', output: renderText(lines.join('\n') || 'nothing in the Vault matches', limitBytes, secrets) };
    },
  });
