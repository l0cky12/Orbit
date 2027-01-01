import type { Secrets } from '../../secrets.js';
import type { VaultStore } from '../../vault/vault-store.js';
import { secretName, VaultFormProblem, type VaultForm } from './form.js';

const placeholders = (names: string[]) => names.map((name) => `{{secret:${name}}}`).join(', ');

export class Vault {
  readonly #store: VaultStore;
  readonly #secrets: Secrets;
  readonly put: VaultStore['saveForm'];

  constructor(store: VaultStore, secrets: Secrets) {
    this.#store = store;
    this.put = store.saveForm.bind(store);
    this.#secrets = secrets;
  }

  async ready(): Promise<void> {
    try {
      await this.#store.ready();
      this.#store.requireUnlocked();
    } catch (cause) {
      throw new VaultFormProblem('unavailable', 'The Vault is locked. Unlock it and try again.', { cause });
    }
  }

  has(name: string): boolean {
    return this.#store.formNames(name).length > 0;
  }

  placeholdersOf(name: string): string {
    return placeholders(this.#store.formNames(name));
  }

  conflictOf(form: VaultForm): string | null {
    const own = this.#store.formNames(form.name);
    if (own.length > 0 && !form.replace) return `the Vault already has ${form.name}. Its references are ${placeholders(own)}. If the user wants to change it, ask again with replace set to true.`;
    const taken = form.fields.map(({ name }) => secretName(form, name)).filter((name) => this.#secrets.names.includes(name) && !own.includes(name));
    return taken.length > 0 ? `another secret already has the name ${taken.join(', ')}. Choose another name for the entry.` : null;
  }
}
