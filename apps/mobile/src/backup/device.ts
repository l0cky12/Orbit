import { randomUUID } from 'expo-crypto';
import { Directory, File, Paths } from 'expo-file-system';
import { createCopies, type CopyFiles } from './copies';
import { readImport, type ImportResult } from './import';

const folder = new Directory(Paths.document, 'imported-copies');
const PARTIAL = '.partial';

const files: CopyFiles = {
  async names() {
    folder.create({ intermediates: true, idempotent: true });
    const names: string[] = [];
    for (const entry of folder.list()) {
      if (entry.name.endsWith(PARTIAL)) entry.delete();
      else names.push(entry.name);
    }
    return names;
  },
  read: (name) => new File(folder, name).text(),
  async write(name, text) {
    const partial = new File(folder, `${name}${PARTIAL}`);
    partial.create({ overwrite: true });
    await partial.write(text);
    await partial.move(new File(folder, name));
  },
  async remove(name) {
    for (const file of [new File(folder, name), new File(folder, `${name}${PARTIAL}`)]) if (file.exists) file.delete();
  },
};

/** The read-only copies on this phone. They are never sent to agentd. */
export const copies = createCopies({ files, newId: randomUUID });

export type ChosenFile = { name: string; result: ImportResult };

/** Opens the iOS document picker. iOS gives the app a copy of the file, which is deleted after it is read. */
export async function chooseImport(): Promise<ChosenFile | null> {
  const { result: file } = await File.pickFileAsync({ mimeTypes: ['application/json'] });
  if (!file) return null;
  try {
    return { name: file.name, result: await readImport(file) };
  } finally {
    file.delete();
  }
}
