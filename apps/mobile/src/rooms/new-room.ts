const MIN_MEMBERS = 2;
/** Skydocked takes at most 20 Bots in a room. */
const MAX_MEMBERS = 20;

/** The first Bot in the list is the lead. */
export function toggled(picked: readonly string[], id: string): readonly string[] {
  if (picked.includes(id)) return picked.filter((other) => other !== id);
  return picked.length < MAX_MEMBERS ? [...picked, id] : picked;
}

export const canCreate = (title: string, picked: readonly string[]): boolean => title.trim() !== '' && picked.length >= MIN_MEMBERS;
