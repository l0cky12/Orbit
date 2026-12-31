import { useEffect, useRef, useState, type ReactNode, type Ref } from "react";
import { CATEGORIES, commonBots, whoCan } from "../../core/skills/access";
import { matchesCatalog } from "../../core/skills/packs";
import type { AccessChange, Category, PulledSkill, PulledSkills, SkillSummary } from "../../core/skills/types";
import { troubleOf } from "../../native/bridge";
import { openDialog, openMenu, toast } from "../../ui/overlay-state";
import { useWorld } from "../../ui/session";
import { pulledSkills, usePulledSkills, useSkills } from "../../ui/skills";
import { AreaField } from "../dialogs/form";
import { Icon } from "../Icon";
import { Switch } from "../Switch";
import { AccessBar, BotPicker } from "./BotAccess";

const MARKS: Readonly<Record<Category, string>> = {
  work: "M4 8h16v11.5H4zM9 8V5h6v3M4 13h16",
  personal: "M4 11.2 12 4l8 7.2V20h-5.5v-5.5h-5V20H4z",
  other: "M4.5 4.5h6v6h-6zM13.5 4.5h6v6h-6zM4.5 13.5h6v6h-6zM16.5 13v7M13 16.5h7",
};
const SORTING_POLL_MS = 1_500;

const labelOf = (category: Category) => CATEGORIES.find(({ id }) => id === category)?.label ?? category;
const change = (request: AccessChange) => void pulledSkills.change(request);

function openSkillText({ id, name, provider, folder }: PulledSkill) {
  void pulledSkills.read(id).then(
    ({ source, files }) => openDialog({
      title: name,
      className: "dialog-skill",
      body: (
        <div className="skill-editor">
          <p>From {provider}: <code>{folder}</code></p>
          <AreaField label="SKILL.md" rows={14} readOnly value={source} />
          {files.map(({ name: file, text }) => <AreaField key={file} label={file} rows={8} readOnly value={text} />)}
        </div>
      ),
    }),
    (error: unknown) => toast(troubleOf(error)),
  );
}

/** Says which copy the Bots get when there is more than one. */
function copyNote({ slug, others }: PulledSkill, usable: readonly SkillSummary[]): string | undefined {
  const winner = usable.find((skill) => skill.slug === slug && (!skill.provider || skill.pack || skill.provider === "Obsidian"));
  if (winner) return winner.provider ? `Bots get the copy from ${winner.provider} instead.` : `Bots get your own ${slug} skill instead.`;
  return others.length > 0 ? `${new Intl.ListFormat("en").format(others)} ${others.length > 1 ? "have" : "has"} a different version, which is not used.` : undefined;
}

interface SkillRowProps {
  readonly skill: PulledSkill;
  readonly groupOn: boolean;
  readonly open: boolean;
  readonly onOpen: () => void;
  readonly described?: boolean;
}

function SkillRow({ skill, groupOn, open, onOpen, described }: SkillRowProps) {
  const bots = useWorld((world) => world.bots);
  const usable = useSkills().list?.skills ?? [];
  const { slug, name, summary, category, provider } = skill;
  const on = skill.enabled && groupOn;
  const note = copyNote(skill, usable);
  const move = (anchor: HTMLElement) => openMenu(anchor, CATEGORIES.map(({ id, label }) => ({
    label, checked: id === category, run: () => id !== category && change({ kind: "skill", slug, category: id }),
  })), { side: "end", width: 170 });
  return (
    <li className="skill-row" data-on={on}>
      <div>
        <button className="skill-open" aria-expanded={open} data-skill={slug} onClick={onOpen}>
          <span>
            <b><bdi>{name}</bdi></b>
            {(open || described) && <small><bdi>{summary}</bdi></small>}
          </span>
          {!open && skill.bots && <em>{whoCan(skill.bots, bots)}</em>}
        </button>
        <Switch large on={on} disabled={!groupOn} label={name} onToggle={() => change({ kind: "skill", slug, enabled: !skill.enabled })} />
      </div>
      {open && (
        <dl>
          <dt>Who can use it</dt>
          <dd><BotPicker title={`Who can use ${name}`} bots={skill.bots} onPick={(next) => change({ kind: "skill", slug, bots: next })} /></dd>
          <dt>Category</dt>
          <dd>
            <button className="access-pill" aria-haspopup="menu" aria-label={`Category: ${labelOf(category)}`} onClick={({ currentTarget }) => move(currentTarget)}>
              <span>{labelOf(category)}</span>
              <Icon name="chevronDown" size={14} />
            </button>
          </dd>
          <dt>From {provider}{note && <small>{note}</small>}</dt>
          <dd><button className="access-pill" aria-label={`Read ${name}`} onClick={() => openSkillText(skill)}>Read</button></dd>
        </dl>
      )}
    </li>
  );
}

function SkillRows({ skills, groups, described }: { skills: readonly PulledSkill[]; groups: NonNullable<PulledSkills["groups"]>; described?: boolean }) {
  const [opened, setOpened] = useState<string | null>(null);
  return (
    <ul className="skill-rows">
      {skills.map((skill) => (
        <SkillRow key={skill.slug} skill={skill} groupOn={groups[skill.category].enabled} open={opened === skill.slug} described={!!described}
          onOpen={() => setOpened(opened === skill.slug ? null : skill.slug)} />
      ))}
    </ul>
  );
}

function Tiles({ list, groups, onOpen }: { list: PulledSkills; groups: NonNullable<PulledSkills["groups"]>; onOpen: (category: Category) => void }) {
  const bots = useWorld((world) => world.bots);
  return (
    <ul className="skill-tiles">
      {CATEGORIES.map(({ id, label }) => {
        const skills = list.skills.filter(({ category }) => category === id);
        if (skills.length === 0) return null;
        const { enabled } = groups[id];
        const who = whoCan(commonBots(skills, bots), bots);
        return (
          <li key={id} data-on={enabled}>
            <button className="skill-open" data-category={id} onClick={() => onOpen(id)}>
              <i className="skill-mark" data-category-mark={id} aria-hidden="true"><svg viewBox="0 0 24 24"><path d={MARKS[id]} /></svg></i>
              <span>
                <b>{label}</b>
                <small>{skills.length} {skills.length === 1 ? "skill" : "skills"}</small>
              </span>
              {who !== "All Bots" && <em>{who}</em>}
            </button>
            <Switch large on={enabled} label={`${label} skills`} onToggle={() => change({ kind: "group", group: id, enabled: !enabled })} />
          </li>
        );
      })}
    </ul>
  );
}

function Problems({ broken }: Pick<PulledSkills, "broken">) {
  if (broken.length === 0) return null;
  return (
    <details className="skill-problems">
      <summary>{broken.length} {broken.length === 1 ? "skill" : "skills"} cannot be used</summary>
      {broken.map(({ folder, problem }) => <p key={folder}><code>{folder}</code>{problem}</p>)}
    </details>
  );
}

const Page = ({ title, back, heading, children }: { title: string; back?: () => void; heading: Ref<HTMLHeadingElement>; children: ReactNode }) => (
  <div className="skills-page">
    {back && <button className="settings-back" onClick={back}><Icon name="chevronRight" size={15} />Skills</button>}
    <h2 ref={heading} tabIndex={-1}>{title}</h2>
    {children}
  </div>
);

export function SkillsPage({ find = "" }: { find?: string | undefined }) {
  const { list, trouble } = usePulledSkills();
  const bots = useWorld((world) => world.bots);
  const [shown, setShown] = useState<Category | null>(null);
  const [query, setQuery] = useState(find);
  const heading = useRef<HTMLHeadingElement>(null);
  const left = useRef<Category | null>(null);
  const isSorting = !!list?.isSorting;
  const inCategory = list?.skills.filter((skill) => skill.category === shown) ?? [];
  useEffect(() => {
    void pulledSkills.load();
    void pulledSkills.refresh();
  }, []);
  useEffect(() => {
    if (!isSorting) return;
    const timer = setInterval(() => void pulledSkills.load(), SORTING_POLL_MS);
    return () => clearInterval(timer);
  }, [isSorting]);
  useEffect(() => {
    if (shown) heading.current?.focus();
    else if (left.current) heading.current?.parentElement?.querySelector<HTMLElement>(`[data-category="${left.current}"]`)?.focus();
    left.current = shown;
  }, [shown]);
  useEffect(() => {
    // The row that had the focus is gone when its skill moves to another category.
    if (shown && document.activeElement === document.body) heading.current?.focus();
  }, [shown, inCategory.length]);

  const problem = trouble && <p className="skill-trouble" role="alert">{trouble}</p>;
  const groups = list?.groups;
  const category = CATEGORIES.find(({ id }) => id === shown);
  if (category && groups && inCategory.length > 0) {
    const { id, label, note } = category;
    return (
      <Page title={label} heading={heading} back={() => setShown(null)}>
        <p>{note}</p>
        {problem}
        <AccessBar name={`${label} skills`} bots={commonBots(inCategory, bots)} on={groups[id].enabled} onChange={(access) => change({ kind: "group", group: id, ...access })} />
        <SkillRows key={id} skills={inCategory} groups={groups} />
      </Page>
    );
  }

  const isEmpty = !!groups && list.skills.length === 0;
  const found = query.trim() && groups
    ? list.skills.filter(({ name, slug, summary, description, category: filed }) => matchesCatalog(query, name, slug, summary, description, labelOf(filed)))
    : null;
  const intro = !list ? "Loading your skills."
    : !groups ? "This workspace runs an older Skydocked. Update it to sort your skills and choose which Bots can use them."
    : isEmpty ? "No skills yet. Skills you add to Claude Code, Codex, Grok or OpenCode show up here."
    : isSorting ? "Sorting your new skills. Every Bot can use them until you change it."
    : "Sorted for you. Every Bot can use them until you change it.";
  return (
    <Page title="Skills" heading={heading}>
      <p role="status">{intro}</p>
      {problem}
      {groups && !isEmpty && (
        <label className="library-search">
          <Icon name="search" size={16} />
          <input type="search" placeholder="Search" aria-label="Search skills" value={query} onChange={({ target }) => setQuery(target.value)} />
        </label>
      )}
      {groups && !found && <Tiles list={list} groups={groups} onOpen={setShown} />}
      {groups && found && (found.length > 0 ? <SkillRows skills={found} groups={groups} described /> : <p role="status">No matching skills</p>)}
      {list && !found && <Problems broken={list.broken} />}
    </Page>
  );
}
