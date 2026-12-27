import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { flushSync } from "react-dom";
import { findSkills, skillIn, withSkill } from "../../core/skills/pick";
import type { SkillList } from "../../core/skills/types";
import { focusComposer, writeWithSkill } from "../../ui/actions";
import { closeMenus, openMenu } from "../../ui/overlay-state";
import { view } from "../../ui/session";
import { skills, useBotSkills } from "../../ui/skills";
import { openSkills } from "../dialogs/apps";
import { Icon } from "../Icon";
import { keepTabInside } from "../overlays/keep-tab-inside";

const LIST_ID = "skill-options";
const rowId = (slug: string) => `skill-option-${slug}`;
const showRow = (slug: string) => document.getElementById(rowId(slug))?.scrollIntoView({ block: "nearest" });

const draftOf = (botId: string) => view.get().drafts[botId] ?? "";

function pick(botId: string, slug: string) {
  closeMenus();
  flushSync(() => writeWithSkill(botId, withSkill(draftOf(botId), slug), slug));
  focusComposer();
}

function whyEmpty({ skills: usable, broken }: SkillList, query: string) {
  if (usable.length > 0) return `No skills match “${query.trim()}”.`;
  if (broken.length > 0) return "None of your skills can be used. Manage skills shows what is wrong.";
  return "There are no skills yet. Manage skills lets you write one.";
}

function SkillPicker({ botId }: { botId: string }) {
  const { list, loading, trouble } = useBotSkills(botId);
  const [query, setQuery] = useState("");
  const [marked, setMarked] = useState(() => skillIn(draftOf(botId)));
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => void skills.load(), []);

  const found = findSkills(list?.skills ?? [], query);
  const at = Math.max(0, found.findIndex(({ slug }) => slug === marked));
  const chosen = found[at];
  const isListed = list !== null;
  useEffect(() => {
    if (chosen) showRow(chosen.slug);
  }, [isListed]);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.nativeEvent.isComposing) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step) {
      const next = found.at((at + step) % found.length);
      if (next) {
        setMarked(next.slug);
        showRow(next.slug);
      }
    } else if (event.key === "Enter") {
      if (chosen) pick(botId, chosen.slug);
    } else return;
    event.preventDefault();
  };
  const retry = () => {
    /* The button leaves with the error, and Escape only works while the focus is in the menu. */
    input.current?.focus();
    void skills.load();
  };

  return (
    <div className="skill-picker" aria-busy={loading} onKeyDown={(event) => keepTabInside(event) && event.preventDefault()}>
      <label className="picker-search">
        <Icon name="search" size={18} />
        <input
          ref={input}
          aria-label="Search skills"
          placeholder="Search skills..."
          role="combobox"
          aria-autocomplete="list"
          aria-expanded={found.length > 0}
          aria-controls={found.length > 0 ? LIST_ID : undefined}
          aria-activedescendant={chosen && rowId(chosen.slug)}
          autoComplete="off"
          spellCheck={false}
          value={query}
          onChange={({ target }) => {
            setQuery(target.value);
            setMarked(null);
          }}
          onKeyDown={onKeyDown}
        />
      </label>
      <div className="skill-options scrolls">
        {trouble && (
          <div className="picker-notice">
            <p role="alert">{trouble}</p>
            <button className="pill is-quiet" data-action="retry-skills" onClick={retry}>Try again</button>
          </div>
        )}
        <p className="skill-status" role="status">
          {list ? found.length === 0 && whyEmpty(list, query) : !trouble && "Loading skills"}
        </p>
        {found.length > 0 && (
          <div id={LIST_ID} role="listbox" aria-label="Skills">
            {found.map(({ slug, name, description }) => (
              <button
                className="palette-row"
                role="option"
                id={rowId(slug)}
                data-skill={slug}
                tabIndex={-1}
                aria-selected={slug === chosen?.slug}
                onPointerMove={() => setMarked(slug)}
                onClick={() => pick(botId, slug)}
                key={slug}
              >
                <i>
                  <Icon name="page" size={18} />
                </i>
                <span>
                  <b>{name}</b>
                  <small>{description}</small>
                </span>
                <small className="skill-slug">{slug}</small>
              </button>
            ))}
          </div>
        )}
      </div>
      <footer>
        <button className="pill is-quiet" data-action="manage-skills" onClick={() => openSkills()}>Manage skills</button>
      </footer>
    </div>
  );
}

export const openSkillPicker = (anchor: HTMLElement, botId: string) =>
  openMenu(anchor, [{ body: <SkillPicker botId={botId} /> }], {
    side: "above",
    frame: anchor.closest(".composer"),
    lift: 13,
    className: "picker-menu skill-menu",
    dialogLabel: "Choose a skill",
  });
