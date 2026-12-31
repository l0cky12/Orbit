import { hash } from 'node:crypto';
import { existsSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { meetFolder } from '../config.js';

const ID = /^[0-9a-f]{64}$/;
const folderOf = (bot: string) => hash('sha256', bot);

/** Chrome profiles with a Google sign-in, from when a Bot could join a call. Nothing uses them, and the user can remove them. */
export class SavedProfiles {
  readonly #folder: string;

  constructor(home: string) {
    this.#folder = join(meetFolder(home), 'profiles');
    // A guest profile was for one call. A crash could leave one behind.
    rmSync(join(meetFolder(home), 'guests'), { recursive: true, force: true, maxRetries: 3 });
  }

  list(bots: { list(): readonly { id: string }[] }): { id: string; bot: string | null }[] {
    if (!existsSync(this.#folder)) return [];
    const owners = new Map(bots.list().map(({ id }) => [folderOf(id), id]));
    return readdirSync(this.#folder).filter((name) => ID.test(name)).map((id) => ({ id, bot: owners.get(id) ?? null }));
  }

  remove(id: string): void {
    // The id is a part of a path, so only the form of a profile passes.
    if (ID.test(id)) rmSync(join(this.#folder, id), { recursive: true, force: true, maxRetries: 3 });
  }

  forget(bot: string): void {
    this.remove(folderOf(bot));
  }
}
