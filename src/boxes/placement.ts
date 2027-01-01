import { randomUUID } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { z } from 'zod';
import { writePrivateJson } from '../config.js';
import { errorMessage } from '../logger.js';
import { Placement, ReviewedTarget, type Box, type Target } from './types.js';

export const isSameTarget = (one: Target | null, other: Target | null) => one?.host === other?.host && one?.box === other?.box;
export type Reservations = ReadonlyMap<string, { owner: string | undefined; instanceId: string | undefined; missingId: string }>;
const Saved = Placement.extend({ instances: z.array(ReviewedTarget).optional() });
const EMPTY: Placement = { defaultBox: null, assignments: [], privateBoxes: [] };

/** A restart between setup or deletion and saving placement leaves a reservation to release explicitly. */
export function withMissingBoxes(boxes: Box[], placements: Reservations, detail: string): Box[] {
  const seen = new Set(boxes.map(({ name }) => name));
  for (const [name, { owner: privateBot, missingId }] of placements) {
    if (!seen.has(name)) boxes.push({ name, instanceId: missingId, state: 'unhealthy', lost: true, ...(privateBot && { privateBot }), detail });
  }
  return boxes.sort((a, b) => a.name.localeCompare(b.name));
}

/** Which computer each Bot uses. A Bot without an assignment follows the default, and without a default it works on this computer. */
export class PlacementFile {
  readonly #path: string;
  #current: Placement;
  #instances: ReviewedTarget[] = [];
  // Older files have no instance pin. Their release confirmations expire on restart.
  readonly #legacy = randomUUID();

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

  setDefault(defaultBox: Target | null, instanceId?: string): void {
    this.#save({ ...this.#current, defaultBox }, defaultBox, instanceId);
  }

  assign(bot: string, target: Target | null, reserve = false, instanceId?: string): void {
    const others = this.#current.assignments.filter((each) => each.bot !== bot);
    const privateBoxes = this.#current.privateBoxes;
    this.#save({
      ...this.#current,
      assignments: target ? [...others, { bot, target }] : others,
      privateBoxes: reserve && target ? [...privateBoxes.filter((each) => !isSameTarget(each.target, target)), { bot, target }] : privateBoxes,
    }, target, instanceId);
  }

  /** A private reservation survives moving its Bot to another computer. */
  on(host: string): Reservations {
    const { defaultBox, assignments, privateBoxes } = this.#current;
    const owners = new Map<string, string | undefined>();
    if (defaultBox?.host === host) owners.set(defaultBox.box, undefined);
    for (const { target } of assignments) if (target.host === host) owners.set(target.box, undefined);
    for (const { target, bot } of privateBoxes) if (target.host === host) owners.set(target.box, bot);
    const pins = new Map(this.#instances.filter((entry) => entry.host === host).map(({ box, instanceId }) => [box, instanceId]));
    return new Map([...owners].map(([box, owner]) => {
      const instanceId = pins.get(box);
      return [box, { owner, instanceId, missingId: `missing-${instanceId ?? this.#legacy}` }];
    }));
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
      const { instances, ...placement } = Saved.parse(JSON.parse(readFileSync(this.#path, 'utf8')));
      this.#instances = instances ?? [];
      return placement;
    } catch (error) {
      throw new Error(`${this.#path} is not valid. Fix or delete it, then start agentd again: ${errorMessage(error)}`);
    }
  }

  #save(next: Placement, selected?: Target | null, instanceId?: string): void {
    // Pins are local to this profile and follow private reservations, even after a Bot moves.
    const active = [next.defaultBox, ...next.assignments.map(({ target }) => target), ...next.privateBoxes.map(({ target }) => target)];
    const instances = this.#instances.filter((pin) => active.some((target) => isSameTarget(pin, target)) && !(selected && isSameTarget(pin, selected)));
    if (selected && instanceId) instances.push({ ...selected, instanceId });
    writePrivateJson(this.#path, instances.length ? { ...next, instances } : next);
    this.#instances = instances;
    this.#current = next;
  }
}
