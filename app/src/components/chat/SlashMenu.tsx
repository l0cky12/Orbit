import { useEffect, useState, type FocusEvent, type KeyboardEvent, type SyntheticEvent } from "react";
import { findSkills } from "../../core/skills/pick";
import type { SkillList } from "../../core/skills/types";
import { focusComposer, writeWithSkill } from "../../ui/actions";
import { skills, useBotSkills } from "../../ui/skills";
import { Icon } from "../Icon";
import { slashAt, withPicked, type Slash } from "./slash";

const LIST_ID = "slash-options";
const rowId = (slug: string) => `slash-option-${slug}`;

interface Typed extends Slash {
  readonly botId: string;
  readonly dismissed: boolean;
}

function whyEmpty({ skills: usable, broken }: SkillList, query: string) {
  if (usable.length > 0) return `No skills match “${query}”.`;
  if (broken.length > 0) return "None of your skills can be used. Open Skills in Connect apps to check your files.";
  return "There are no skills yet. Open Skills in Connect apps to add one for this bot.";
}

export function useSlashMenu(botId: string, draft: string) {
  const { list, loading, trouble } = useBotSkills(botId);
  const [last, setLast] = useState<Typed | null>(null);
  const [marked, setMarked] = useState<string | null>(null);
  if (last && (last.botId !== botId || last.text !== draft)) setLast(null);
  const slash = last?.dismissed ? null : last;

  const found = slash ? findSkills(list?.skills ?? [], slash.query) : [];
  const at = Math.max(0, found.findIndex(({ slug }) => slug === marked));
  const chosen = found[at];
  const isWaiting = !list && (loading || !trouble);

  const track = ({ value, selectionStart, selectionEnd }: HTMLTextAreaElement) => {
    const next = selectionStart === selectionEnd ? slashAt(value, selectionStart, last) : null;
    if (next && next.text === last?.text && next.start === last.start) return;
    setLast(next && { ...next, botId, dismissed: next.start === last?.start && last.dismissed });
    setMarked(null);
  };
  const dismiss = () => setLast(last && { ...last, dismissed: true });
  const pick = (slug: string) => {
    if (slash) writeWithSkill(botId, withPicked(slash, slug), slug);
    focusComposer();
  };

  const onKeyDown = (event: KeyboardEvent) => {
    if (!slash || event.nativeEvent.isComposing || event.shiftKey || event.ctrlKey || event.altKey || event.metaKey) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    const next = step && found.at((at + step) % found.length);
    const isEnter = event.key === "Enter";
    if (next) {
      setMarked(next.slug);
      document.getElementById(rowId(next.slug))?.scrollIntoView({ block: "nearest" });
    } else if (event.key === "Escape") dismiss();
    else if (chosen && (isEnter || event.key === "Tab")) pick(chosen.slug);
    else if (!(isWaiting && isEnter)) return;
    event.preventDefault();
  };
  const onBlur = ({ relatedTarget }: FocusEvent) => {
    if (!relatedTarget?.closest(".slash-menu, #composer-input")) setLast(null);
  };

  return {
    onKeyDown,
    track,
    field: {
      "aria-autocomplete": "list",
      "aria-haspopup": "listbox",
      "aria-controls": chosen && LIST_ID,
      "aria-activedescendant": chosen && rowId(chosen.slug),
      onBlur,
      onSelect: ({ currentTarget }: SyntheticEvent<HTMLTextAreaElement>) => {
        if (last) track(currentTarget);
      },
    } as const,
    menu: slash && { botId, found, chosen: chosen?.slug, query: slash.query, isWaiting, mark: setMarked, pick, dismiss, onBlur },
  };
}

type SlashMenuProps = NonNullable<ReturnType<typeof useSlashMenu>["menu"]>;

export function SlashMenu({ botId, found, chosen, query, isWaiting, mark, pick, dismiss, onBlur }: SlashMenuProps) {
  const { list, trouble } = useBotSkills(botId);
  useEffect(() => void skills.load(), []);
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== "Escape") return;
    event.preventDefault();
    focusComposer();
    dismiss();
  };
  const retry = () => {
    focusComposer();
    void skills.load();
  };
  return (
    <div className="menu picker-menu slash-menu" onMouseDown={(event) => event.preventDefault()} onBlur={onBlur} onKeyDown={onKeyDown}>
      {trouble && !isWaiting && (
        <div className="picker-notice">
          <p role="alert">{trouble}</p>
          {!chosen && <button type="button" className="pill is-quiet" data-action="retry-skills" onClick={retry}>Try again</button>}
        </div>
      )}
      <p className="skill-status" role="status">
        {isWaiting ? "Loading skills" : list && !chosen && whyEmpty(list, query)}
      </p>
      {found.length > 0 && (
        <div className="skill-options scrolls" id={LIST_ID} role="listbox" aria-label="Skills" key={query}>
          {found.map(({ slug, name, description }) => (
            <button
              type="button"
              className="palette-row"
              role="option"
              id={rowId(slug)}
              data-skill={slug}
              tabIndex={-1}
              aria-selected={slug === chosen}
              onPointerMove={() => mark(slug)}
              onClick={() => pick(slug)}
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
  );
}
