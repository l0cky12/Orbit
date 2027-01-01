import type { Vault } from './connection';

/**
 * The names were `orbit.` followed by the same word. A value moves to its new name when it is next written.
 * The old one goes only after that, so a phone that stops between the two steps still has the value.
 */
export function withOldNames(vault: Vault): Vault {
  const oldName = (key: string) => key.replace(/^skydocked\./, 'orbit.');
  return {
    // A write can move the value between the first two reads, so the new name gets the last word.
    read: async (key) => (await vault.read(key)) ?? (await vault.read(oldName(key))) ?? (await vault.read(key)),
    async write(key, value) {
      await vault.write(key, value);
      // The new value already wins, and `remove` deletes both names.
      await vault.remove(oldName(key)).catch(() => undefined);
    },
    async remove(key) {
      await vault.remove(oldName(key));
      await vault.remove(key);
    },
  };
}
