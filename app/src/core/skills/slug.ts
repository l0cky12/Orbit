const MAX_SLUG = 64;

/** The folder name that agentd accepts, or nothing when the name has no letter or digit it can use. */
export const slugOf = (name: string) =>
  name
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-/, "")
    .slice(0, MAX_SLUG)
    .replace(/-$/, "");

/** Where agentd keeps the skill, seen from its home. */
export const sourceOf = (slug: string) => `skills/${slug}/SKILL.md`;
