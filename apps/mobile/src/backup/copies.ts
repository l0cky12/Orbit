import { ImportedCopy, MAX_IMPORT_MB, MB, type ImportedConversation } from './import';

/** Where the copies are kept, one file for each. `write` must leave no partial file under `name`. */
export type CopyFiles = {
  names(): Promise<string[]>;
  read(name: string): Promise<string>;
  write(name: string, text: string): Promise<void>;
  remove(name: string): Promise<void>;
};

/** `unreadable` counts the saved files that this version of the app cannot read. They stay on the phone. */
export type SavedCopies = { copies: ImportedCopy[]; unreadable: number };

export class CopyError extends Error {
  override readonly name = 'CopyError';
}

type Saved = { copy: ImportedCopy; bytes: number };

const bytesOf = (text: string) => new TextEncoder().encode(text).length;
const fileOf = (id: string) => `${id}.json`;

export function createCopies({ files, newId, now = () => new Date() }: { files: CopyFiles; newId: () => string; now?: () => Date }) {
  let loading: Promise<{ saved: Saved[]; unreadable: number }> | undefined;
  let changes: Promise<unknown> = Promise.resolve();

  async function load() {
    const saved: Saved[] = [];
    let unreadable = 0;
    for (const name of await files.names()) {
      try {
        const text = await files.read(name);
        const copy = ImportedCopy.parse(JSON.parse(text));
        if (fileOf(copy.id) !== name) throw new CopyError('the file has the name of another copy');
        saved.push({ copy, bytes: bytesOf(text) });
      } catch {
        unreadable += 1;
      }
    }
    return { saved, unreadable };
  }

  function loaded() {
    loading ??= load().catch((error: unknown) => {
      loading = undefined;
      throw error;
    });
    return loading;
  }

  /** One change at a time, so that two imports cannot both take the last free space. */
  function inTurn<T>(change: () => Promise<T>): Promise<T> {
    const turn = changes.then(change);
    changes = turn.catch(() => {});
    return turn;
  }

  const newest = (a: ImportedCopy, b: ImportedCopy) => (a.importedAt === b.importedAt ? 0 : a.importedAt < b.importedAt ? 1 : -1);

  return {
    async list(): Promise<SavedCopies> {
      const { saved, unreadable } = await loaded();
      return { copies: saved.map(({ copy }) => copy).sort(newest), unreadable };
    },

    /** Saves all of the conversations or none of them. */
    add: (conversations: readonly ImportedConversation[]): Promise<void> =>
      inTurn(async () => {
        const { saved } = await loaded();
        const importedAt = now().toISOString();
        const added = conversations.map(({ bot, exportedAt, items }) => {
          const copy = { id: newId(), bot, exportedAt, importedAt, items };
          const text = JSON.stringify(copy);
          return { copy, text, bytes: bytesOf(text) };
        });
        const total = [...saved, ...added].reduce((sum, { bytes }) => sum + bytes, 0);
        if (total > MAX_IMPORT_MB * MB) throw new CopyError(`Nothing was imported. Imported copies can take up to ${MAX_IMPORT_MB} MB together. Remove a copy to make room.`);
        const written: string[] = [];
        try {
          for (const { copy, text } of added) {
            written.push(fileOf(copy.id));
            await files.write(fileOf(copy.id), text);
          }
        } catch {
          await Promise.allSettled(written.map((name) => files.remove(name)));
          throw new CopyError('Nothing was imported. The copies could not be saved on this phone.');
        }
        saved.push(...added.map(({ copy, bytes }) => ({ copy, bytes })));
      }),

    remove: (id: string): Promise<void> =>
      inTurn(async () => {
        const { saved } = await loaded();
        const index = saved.findIndex(({ copy }) => copy.id === id);
        if (index < 0) return;
        try {
          await files.remove(fileOf(id));
        } catch {
          throw new CopyError('The copy could not be removed from this phone.');
        }
        saved.splice(index, 1);
      }),
  };
}

export type Copies = ReturnType<typeof createCopies>;
