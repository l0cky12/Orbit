import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { writePrivateJson } from '../config.js';
import { errorMessage } from '../logger.js';
import { Placement, type Target } from './types.js';

export const isSameTarget = (one: Target | null, other: Target | null) => one?.host === other?.host && one?.box === other?.box;
const EMPTY: Placement = { defaultBox: null, assignments: [], privateBoxes: [] };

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

  assign(bot: string, target: Target | null): void {
    const others = this.#current.assignments.filter((each) => each.bot !== bot);
    this.#save({ ...this.#current, assignments: target ? [...others, { bot, target }] : others });
  }

  reserve(bot: string, target: Target): void {
    this.#save({ ...this.#current, privateBoxes: [...this.#current.privateBoxes.filter((each) => !isSameTarget(each.target, target)), { bot, target }] });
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
