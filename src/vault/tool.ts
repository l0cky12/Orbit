import { z } from 'zod';
import { renderText } from '../output.js';
import type { Secrets } from '../secrets.js';
import { defineTool, type BuiltInTool } from '../tools.js';
import type { BotEntryView } from './entries.js';
import type { VaultStore } from './vault-store.js';

const placeholders = (names: string[]) => names.map((name) => `{{secret:${name}}}`);

function forBot(view: BotEntryView, names: string[]) {
  const use = placeholders(names);
  switch (view.category) {
    case 'api_key':
      return { kind: 'API key', name: view.title, use };
    case 'login':
      return { kind: 'website login', hostname: view.hostname };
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
      'List what the user saved in the Vault including API keys, website logins, contacts with addresses, and payment cards. Returns one entry per line as JSON. Website logins reveal only a hostname when available. You never see a secret value. The "use" names identify saved fields only. Tools cannot accept these references. Use browser_sign_in only for a separately authorized website login.',
    schema: z.strictObject({ query: z.string().trim().max(200).default('').describe('Words in the title, hostname or contact details. Leave it out to list everything.') }),
    access: 'safe',
    run: async ({ query }) => {
      const words = query.toLowerCase().split(/\s+/);
      const lines = (await vault.listForBots()).map(({ view, names }) => JSON.stringify(forBot(view, names))).filter((line) => words.every((word) => line.toLowerCase().includes(word)));
      return { status: 'ok', output: renderText(lines.join('\n') || 'nothing in the Vault matches', limitBytes, secrets) };
    },
  });
