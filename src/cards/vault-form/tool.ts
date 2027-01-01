import { defineTool, type BuiltInTool } from '../../tools.js';
import { VAULT_FORM_TOOL, VaultForm } from './form.js';
import type { Vault } from './vault.js';

export const vaultFormTool = (vault: Vault): BuiltInTool =>
  defineTool({
    name: VAULT_FORM_TOOL,
    description:
      'Show the user a form for an API key, a token, a password or a sign-in. Their answer goes to the Vault on their computer, and you get only the names. Use this only if they want to save a secret. Never ask the user to write one in the chat.',
    schema: VaultForm,
    access: 'needs_approval',
    approvalReason: 'asks you for a secret and saves it in the Vault',
    check: (form) => {
      const conflict = vault.conflictOf(form);
      if (conflict !== null) throw new Error(conflict);
    },
    run: async ({ name }) => {
      await vault.ready();
      if (!vault.has(name)) return { status: 'error', output: `The Vault does not have ${name}.` };
      return { status: 'ok', output: `The user saved ${name} in the Vault. You never see its values. Saved references: ${vault.placeholdersOf(name)}. Tools cannot insert these values.` };
    },
  });
