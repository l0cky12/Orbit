import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivateJson } from '../config.js';
import { errorMessage } from '../logger.js';
import { Placement, type Box, type Target } from './types.js';

export const isSameTarget = (one: Target | null, other: Target | null) => one?.host === other?.host && one?.box === other?.box;
const EMPTY: Placement = { defaultBox: null, assignments: [], privateBoxes: [] };

/** A restart between setup or deletion and saving placement leaves a reservation to release explicitly. */
export function withMissingBoxes(boxes: Box[], placements: ReadonlyMap<string, string | undefined>, detail: string): Box[] {
  const seen = new Set(boxes.map(({ name }) => name));
  for (const [name, privateBot] of placements) {
    if (!seen.has(name)) boxes.push({ name, instanceId: 'missing', state: 'unhealthy', lost: true, ...(privateBot && { privateBot }), detail });
  }
  return boxes.sort((a, b) => a.name.localeCompare(b.name));
}

/** Which computer each Bot uses. A Bot without an assignment follows the default, and without a default it works on this computer. */
export class PlacementFile {
  readonly #path: string;
  #current: Placement;

  constructor(home: string) {
    this.#path = join(home, 'box-placement.json');
    this.#current = this.#read();
  }

  get current(): Placement {
    return this.#current;
  }

  targetOf(bot: string): Target | null {
    return this.#current.assignments.find((each) => each.bot === bot)?.target ?? this.#current.defaultBox;
  }

  setDefault(defaultBox: Target | null): void {
    this.#save({ ...this.#current, defaultBox });
  }

  assign(bot: string, target: Target | null, reserve = false): void {
    const others = this.#current.assignments.filter((each) => each.bot !== bot);
    const privateBoxes = this.#current.privateBoxes;
    this.#save({
      ...this.#current,
      assignments: target ? [...others, { bot, target }] : others,
      privateBoxes: reserve && target ? [...privateBoxes.filter((each) => !isSameTarget(each.target, target)), { bot, target }] : privateBoxes,
    });
  }

  /** A private reservation survives moving its Bot to another computer. */
  on(host: string): Map<string, string | undefined> {
    const { defaultBox, assignments, privateBoxes } = this.#current;
    const owners = new Map<string, string | undefined>();
    if (defaultBox?.host === host) owners.set(defaultBox.box, undefined);
    for (const { target } of assignments) if (target.host === host) owners.set(target.box, undefined);
    for (const { target, bot } of privateBoxes) if (target.host === host) owners.set(target.box, bot);
    return owners;
  }

  /** Forgets what pointed at computers that are gone. */
  forget(isGone: (target: Target) => boolean): void {
    const { defaultBox, assignments, privateBoxes } = this.#current;
    this.#save({
      defaultBox: defaultBox && isGone(defaultBox) ? null : defaultBox,
      assignments: assignments.filter(({ target }) => !isGone(target)),
      privateBoxes: privateBoxes.filter(({ target }) => !isGone(target)),
    });
  }

  #read(): Placement {
    if (!existsSync(this.#path)) return EMPTY;
    try {
      return Placement.parse(JSON.parse(readFileSync(this.#path, 'utf8')));
    } catch (error) {
      throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again: ${errorMessage(error)}`);
    }
  }

  #save(next: Placement): void {
    writePrivateJson(this.#path, next);
    this.#current = next;
  }
}
