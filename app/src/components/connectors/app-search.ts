// The marketplace already filtered by category, account, description and skill.
// Prefer names over those secondary matches, retaining catalog order for ties.
export function rankSuggestions<T extends { label: string }>(query: string, items: T[]) {
  const needle = query.trim().toLowerCase();
  if (!needle) return [];
  const groups: T[][] = [[], [], [], []];
  for (const item of items) {
    const name = item.label.toLowerCase();
    const rank = name === needle ? 0 : name.startsWith(needle) ? 1 : name.includes(needle) ? 2 : 3;
    groups[rank]!.push(item);
  }
  return groups.flat().slice(0, 8);
}
