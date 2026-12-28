import { hash } from 'node:crypto';
import { z } from 'zod';
import type { Db } from '../db.js';
import { ALL_SCOPES, type Scope } from '../memory.js';
import { SkillError, SkillSlug } from './skill-file.js';

export const CATEGORIES = ['work', 'personal', 'other'] as const;
const GROUPS = [...CATEGORIES, 'obsidian'] as const;
export type Category = (typeof CATEGORIES)[number];
export type Group = (typeof GROUPS)[number];

/** `bots` stays while `enabled` is false, so turning a skill on again gives it back to the same Bots. Null means every Bot. */
export type Access = { enabled: boolean; bots: string[] | null };
type Source = 'provider' | 'obsidian';
type Filed = Access & { category: Category; summary: string | null };
/** `bots` is null in a row that follows its group, and the JSON text `null` in one that is for every Bot. */
type Row = { source: Source; slug: string; category: Category | null; summary: string | null; described: string | null; enabled: number; bots: string | null };
export type Described = { slug: string; description: string };

const choice = { enabled: z.boolean().optional(), bots: z.array(z.string().min(1).max(100)).max(500).nullable().optional() };
export const AccessChange = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('group'), group: z.enum(GROUPS), ...choice }),
  z.strictObject({ kind: z.literal('skill'), slug: SkillSlug, ...choice, category: z.enum(CATEGORIES).optional() }),
  z.strictObject({ kind: z.literal('obsidian'), slug: SkillSlug, ...choice }),
]);
export type AccessChange = z.infer<typeof AccessChange>;

const digest = (text: string) => hash('sha256', text);
const lets = ({ enabled, bots }: Access, reader: Scope | typeof ALL_SCOPES) =>
  enabled && (reader === ALL_SCOPES || bots === null || (reader !== null && bots.includes(reader)));

/**
 * Which Bots may use the skills of the providers and of Obsidian. A skill without a row is on, for every Bot.
 * The rows name a slug and not a version, so a choice outlives an edit, an uninstall and a restart.
 */
export class SkillAccess {
  readonly #db: Db;

  constructor(db: Db) {
    this.#db = db;
  }

  groups(): Record<Group, Access> {
    const access = (enabled = 1, bots = 'null'): Access => ({ enabled: enabled === 1, bots: JSON.parse(bots) });
    const rows = this.#db.prepare<[], { id: Group; enabled: number; bots: string }>('SELECT id, enabled, bots FROM skill_groups').all();
    const of = (group: Group) => {
      const row = rows.find(({ id }) => id === group);
      return access(row?.enabled, row?.bots);
    };
    return { work: of('work'), personal: of('personal'), other: of('other'), obsidian: of('obsidian') };
  }

  /** What each skill of a source is set to. Its own switch can be on while its group is off. */
  settings(source: Source): (slug: string) => Filed {
    const groups = this.groups();
    const rows = new Map(this.#rows().filter((row) => row.source === source).map((row) => [row.slug, row]));
    return (slug) => {
      const row = rows.get(slug);
      const category = row?.category ?? 'other';
      const { bots } = groups[source === 'obsidian' ? 'obsidian' : category];
      return { category, summary: row?.summary ?? null, enabled: row?.enabled !== 0, bots: row?.bots ? JSON.parse(row.bots) : bots };
    };
  }

  /** Answers which skills of a source the reader may use, and the only Bots for a skill that is not for all of them. */
  allowed(source: Source, reader: Scope | typeof ALL_SCOPES): (slug: string) => { bots?: string[] } | null {
    const groups = this.groups();
    const settings = this.settings(source);
    return (slug) => {
      const { category, enabled, bots } = settings(slug);
      const isOn = enabled && groups[source === 'obsidian' ? 'obsidian' : category].enabled;
      if (!lets({ enabled: isOn, bots }, reader)) return null;
      return bots === null ? {} : { bots };
    };
  }

  /** `installed` names the skills that the user saw in Other if they were not sorted yet. */
  change(change: AccessChange, hasBot: (id: string) => boolean, installed: Iterable<string>): void {
    const { enabled, bots } = change;
    if (bots?.some((id) => !hasBot(id))) throw new SkillError('invalid', 'A selected Bot no longer exists. Check who can use the skill.');
    this.#db.transaction(() => {
      if (change.kind === 'skill') this.#changeSkill('provider', change.slug, { enabled, bots, category: change.category });
      else if (change.kind === 'obsidian') this.#changeSkill('obsidian', change.slug, { enabled, bots, category: undefined });
      else {
        this.#changeGroup(change.group, enabled, bots);
        if (change.group === 'other') for (const slug of installed) this.#addRow('provider', slug);
      }
    })();
  }

  /** After a disconnect, the next connect starts with everything on. */
  forgetObsidian(): void {
    this.#db.transaction(() => {
      this.#db.prepare("DELETE FROM skill_groups WHERE id = 'obsidian'").run();
      this.#db.prepare("DELETE FROM skill_access WHERE source = 'obsidian'").run();
    })();
  }

  /** The skills that have no category yet, or whose description changed since their summary was written. */
  unsorted<T extends Described>(skills: T[]): T[] {
    const rows = new Map(this.#rows().filter(({ source }) => source === 'provider').map((row) => [row.slug, row]));
    return skills.filter(({ slug, description }) => {
      const row = rows.get(slug);
      return !row?.category || row.described !== digest(description);
    });
  }

  /**
   * Never moves a skill that already has a category, because the user may have put it there. One that waited in Other
   * while the user turned Other off, or chose its Bots, stays there. In another category it would come back on.
   */
  file({ slug, description }: Described, { category, summary }: { category: Category; summary: string }): void {
    const { enabled, bots } = this.groups().other;
    const stays = (!enabled || bots !== null) && this.#rows().some((row) => row.source === 'provider' && row.slug === slug);
    this.#db
      .prepare(`INSERT INTO skill_access (source, slug, category, summary, described) VALUES ('provider', ?, ?, ?, ?)
        ON CONFLICT (source, slug) DO UPDATE SET category = coalesce(category, excluded.category), summary = excluded.summary, described = excluded.described`)
      .run(slug, stays ? 'other' : category, summary, digest(description));
  }

  #addRow(source: Source, slug: string): void {
    this.#db.prepare('INSERT OR IGNORE INTO skill_access (source, slug) VALUES (?, ?)').run(source, slug);
  }

  #rows(): Row[] {
    return this.#db.prepare<[], Row>('SELECT source, slug, category, summary, described, enabled, bots FROM skill_access').all();
  }

  /** Bots chosen for a group apply to each skill in it, also to one that had its own. */
  #changeGroup(group: Group, enabled: boolean | undefined, bots: string[] | null | undefined): void {
    const now = this.groups()[group];
    this.#db
      .prepare('INSERT INTO skill_groups (id, enabled, bots) VALUES (?, ?, ?) ON CONFLICT (id) DO UPDATE SET enabled = excluded.enabled, bots = excluded.bots')
      .run(group, Number(enabled ?? now.enabled), JSON.stringify(bots === undefined ? now.bots : bots));
    if (bots === undefined) return;
    if (group === 'obsidian') this.#db.prepare("UPDATE skill_access SET bots = NULL WHERE source = 'obsidian'").run();
    else this.#db.prepare("UPDATE skill_access SET bots = NULL WHERE source = 'provider' AND coalesce(category, 'other') = ?").run(group);
  }

  /** A skill that moves keeps its Bots, whatever its new category has. */
  #changeSkill(source: Source, slug: string, { enabled, bots, category }: { enabled: boolean | undefined; bots: string[] | null | undefined; category: Category | undefined }): void {
    const now = this.settings(source)(slug);
    const kept = bots === undefined && category !== undefined ? now.bots : bots;
    this.#addRow(source, slug);
    this.#db
      .prepare('UPDATE skill_access SET enabled = ?, category = coalesce(?, category), bots = coalesce(?, bots) WHERE source = ? AND slug = ?')
      .run(Number(enabled ?? now.enabled), category ?? null, kept === undefined ? null : JSON.stringify(kept), source, slug);
  }
}
