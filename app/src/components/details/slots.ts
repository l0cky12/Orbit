/** Which DOM node shows each row on screen. React keys a row by its slot, so a slot is one node. */
export interface Slots {
  readonly keys: readonly string[];
  readonly slots: readonly number[];
  readonly next: number;
}

export const NO_SLOTS: Slots = { keys: [], slots: [], next: 0 };

/**
 * Rows that stay on screen keep their node. A row that comes into view takes the node of a row that
 * left only where React can reuse that node in place: a moved node is built again by the browser,
 * while a reused one only gets new text. A jump to a distant part of the list replaces every row, so
 * it reuses every node. `keys` and `previous.keys` are in list order.
 */
export function slotsFor(previous: Slots, keys: readonly string[]): Slots {
  const position = new Map(previous.keys.map((key, i) => [key, i]));
  const staying = new Set(keys);
  const before = new Array<number>(keys.length);
  let bound = previous.keys.length;
  for (let i = keys.length - 1; i >= 0; i--) {
    before[i] = bound;
    bound = position.get(keys[i]!) ?? bound;
  }
  const taken = new Set<number>();
  const slots = new Array<number>(keys.length);
  let next = previous.next;
  let last = -1;
  for (let i = 0; i < keys.length; i++) {
    const at = position.get(keys[i]!);
    if (at !== undefined) {
      slots[i] = previous.slots[at]!;
      last = at;
      continue;
    }
    let free = last + 1;
    while (free < before[i]! && (staying.has(previous.keys[free]!) || taken.has(free))) free++;
    if (free < before[i]!) {
      slots[i] = previous.slots[free]!;
      taken.add(free);
      last = free;
    } else {
      slots[i] = next++;
    }
  }
  return { keys, slots, next };
}
