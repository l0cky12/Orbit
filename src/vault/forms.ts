import { randomUUID } from 'node:crypto';
import { type Saved, VaultEntry } from '../cards/vault-form/form.js';
import type { Keychain } from '../keychain.js';
import { Entry, hiddenValues } from './entries.js';

export type Unfinished = (savedBy: Saved['savedBy']) => boolean;
type Redactions = Map<string, string>;

export function formIn(entries: ReadonlyMap<string, Entry>, name: string) {
  return [...entries.values()].find(({ fields }) => fields.category === 'form' && fields.name === name);
}

export function formEntry(name: string, saved: VaultEntry, before?: Entry): Entry {
  const previous = before?.fields;
  const replaced = previous?.category === 'form' ? { savedBy: previous.savedBy, fields: previous.fields, updatedAt: before?.updatedAt } : saved.replaced;
  return {
    id: before?.id ?? randomUUID(),
    handle: name,
    updatedAt: new Date().toISOString(),
    lastUsed: before?.lastUsed ?? null,
    fields: { category: 'form', name, ...saved, ...(replaced && { replaced }) },
  };
}

export function recoverForms(entries: Map<string, Entry>, unfinished: Unfinished, retired: Redactions): boolean {
  let changed = false;
  for (const [id, entry] of entries) {
    const { fields } = entry;
    if (fields.category !== 'form' || !unfinished(fields.savedBy)) continue;
    changed = true;
    for (const [name, value] of hiddenValues(entry)) retired.set(value, name);
    const prior = fields.replaced;
    if (!prior) {
      entries.delete(id);
      continue;
    }
    entries.set(id, {
      ...entry,
      updatedAt: prior.updatedAt ?? entry.updatedAt,
      fields: { category: 'form', name: fields.name, fields: prior.fields, savedBy: prior.savedBy },
    });
  }
  return changed;
}

export async function legacyForms(keychain: Keychain, retired: Redactions) {
  const items = (await keychain.list()).filter((item) => item.startsWith('vault:') || item.startsWith('vault-old:'));
  const forms = new Map<string, Entry>();
  for (const item of items) {
    const text = await keychain.get(item);
    if (text === null) throw new Error('A Vault entry could not be read.');
    const saved = VaultEntry.parse(JSON.parse(text));
    if (item.startsWith('vault:')) {
      const entry = Entry.parse(formEntry(item.slice('vault:'.length), saved));
      forms.set(entry.id, entry);
    } else {
      for (const { name, value, secret } of saved.fields) if (secret) retired.set(value, name);
    }
  }
  return { forms, items };
}
