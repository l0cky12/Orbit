import { Directory, File, Paths } from 'expo-file-system';
import type { Bot } from '../notifications/api';
import type { Inbox } from './inbox';

const folder = new Directory(Paths.document, 'orbit-inbox');
const botList = new File(Paths.document, 'orbit-bots.json');

export const inbox: Inbox = {
  names: () => (folder.exists ? folder.list().map(({ name }) => name).filter((name) => name.endsWith('.json')).sort() : []),
  read: (name) => new File(folder, name).text(),
  async image(name) {
    const file = new File(folder, name);
    return { data: await file.base64(), bytes: file.size };
  },
  remove(name) {
    for (const file of [new File(folder, name), new File(folder, name.replace(/\.json$/, '.jpg'))]) if (file.exists) file.delete();
  },
};

/** Shortcuts reads this list to offer the Bots while the app is closed. */
export function saveBots(bots: readonly Bot[]): void {
  botList.create({ overwrite: true });
  botList.writeSync(JSON.stringify(bots.map(({ id, name }) => ({ id, name: name || 'Untitled chat' }))));
}

export function forgetIntents(): void {
  if (botList.exists) botList.delete();
  if (folder.exists) folder.delete();
}
